use std::collections::HashMap;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::contracts::DockerContainerInfo;
use crate::services::env_probe::find_executable_in_path;

pub fn list_running_containers<S: std::hash::BuildHasher>(
    env_map: &HashMap<String, String, S>,
) -> Vec<DockerContainerInfo> {
    let path_env = env_map.get("PATH").map(String::as_str);
    let docker_bin = path_env
        .and_then(|env| find_executable_in_path("docker", env))
        .map_or_else(
            || "docker".to_string(),
            |resolved| resolved.to_string_lossy().to_string(),
        );

    let mut cmd = Command::new(&docker_bin);
    cmd.args([
        "ps",
        "--format",
        "{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.State}}",
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::null());
    if let Some(path) = path_env {
        cmd.env("PATH", path);
    }

    let Ok(mut child) = cmd.spawn() else {
        return Vec::new();
    };
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if let Ok(Some(_)) = child.try_wait() {
            break;
        }
        std::thread::sleep(Duration::from_millis(35));
    }
    if let Ok(None) = child.try_wait() {
        let _ = child.kill();
        let _ = child.wait();
        return Vec::new();
    }
    let Ok(output) = child.wait_with_output() else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_docker_ps_output(&stdout)
}

#[must_use]
pub fn parse_docker_ps_output(stdout: &str) -> Vec<DockerContainerInfo> {
    let mut containers = Vec::new();
    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let parts: Vec<&str> = trimmed.split('\t').collect();
        if parts.len() < 5 {
            continue;
        }
        let id = parts[0].trim().to_string();
        let short_id: String = id.chars().take(12).collect();
        containers.push(DockerContainerInfo {
            id,
            short_id,
            name: parts[1].trim().to_string(),
            image: parts[2].trim().to_string(),
            status: parts[3].trim().to_string(),
            state: parts[4].trim().to_string(),
        });
    }
    containers
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_docker_ps_tab_delimited_lines() {
        let raw = "f3a1b2c3d4e567890\tapi-dev\tnode:22-alpine\tUp 2 hours\trunning\n\
                   001122334455\tpostgres-local\tpostgres:16\tUp 5 days (healthy)\trunning\n\
                   malformed_line\n";
        let list = parse_docker_ps_output(raw);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].short_id, "f3a1b2c3d4e5");
        assert_eq!(list[0].name, "api-dev");
        assert_eq!(list[1].image, "postgres:16");
        assert_eq!(list[1].state, "running");
    }
}
