use std::collections::HashMap;
use std::sync::OnceLock;

const MAX_ANCESTOR_HOPS: usize = 16;

#[must_use]
pub fn parse_ps_ppid_table(raw: &str) -> HashMap<u32, u32> {
    let mut table = HashMap::new();
    for line in raw.lines() {
        let mut parts = line.split_whitespace();
        let Some(pid) = parts.next().and_then(|s| s.parse::<u32>().ok()) else {
            continue;
        };
        let Some(parent_pid) = parts.next().and_then(|s| s.parse::<u32>().ok()) else {
            continue;
        };
        table.insert(pid, parent_pid);
    }
    table
}

#[must_use]
pub fn walk_ancestor_pids_from_table<S: std::hash::BuildHasher>(
    start_pid: u32,
    table: &HashMap<u32, u32, S>,
) -> Vec<u32> {
    let mut chain = Vec::new();
    let mut cur = start_pid;
    for _ in 0..MAX_ANCESTOR_HOPS {
        if cur <= 1 || chain.contains(&cur) {
            break;
        }
        chain.push(cur);
        match table.get(&cur).copied() {
            Some(ppid) if ppid > 1 && ppid != cur => cur = ppid,
            _ => break,
        }
    }
    chain
}

#[cfg(target_os = "linux")]
fn collect_ancestor_pids_platform(start_pid: u32) -> Vec<u32> {
    let mut chain = Vec::new();
    let mut cur = start_pid;
    for _ in 0..MAX_ANCESTOR_HOPS {
        if cur <= 1 || chain.contains(&cur) {
            break;
        }
        chain.push(cur);
        let Ok(raw) = std::fs::read_to_string(format!("/proc/{cur}/stat")) else {
            break;
        };
        let Some(close_idx) = raw.rfind(')') else {
            break;
        };
        let after = raw[close_idx + 1..].trim();
        let mut fields = after.split_whitespace();
        let _state = fields.next();
        match fields.next().and_then(|s| s.parse::<u32>().ok()) {
            Some(ppid) if ppid > 1 && ppid != cur => cur = ppid,
            _ => break,
        }
    }
    chain
}

#[cfg(all(unix, not(target_os = "linux")))]
fn collect_ancestor_pids_platform(start_pid: u32) -> Vec<u32> {
    let Ok(out) = std::process::Command::new("ps")
        .args(["-ax", "-o", "pid=,ppid="])
        .output()
    else {
        return vec![start_pid];
    };
    if !out.status.success() {
        return vec![start_pid];
    }
    let table = parse_ps_ppid_table(&String::from_utf8_lossy(&out.stdout));
    let chain = walk_ancestor_pids_from_table(start_pid, &table);
    if chain.is_empty() {
        vec![start_pid]
    } else {
        chain
    }
}

#[cfg(windows)]
fn collect_ancestor_pids_platform(start_pid: u32) -> Vec<u32> {
    let table = crate::services::windows_job::collect_windows_ppid_table();
    let chain = walk_ancestor_pids_from_table(start_pid, &table);
    if chain.is_empty() {
        vec![start_pid]
    } else {
        chain
    }
}

#[cfg(not(any(unix, windows)))]
fn collect_ancestor_pids_platform(start_pid: u32) -> Vec<u32> {
    vec![start_pid]
}

#[must_use]
pub fn cached_ancestor_pids() -> Vec<u32> {
    static ANCESTORS: OnceLock<Vec<u32>> = OnceLock::new();
    ANCESTORS
        .get_or_init(|| collect_ancestor_pids_platform(std::process::id()))
        .clone()
}

#[cfg(test)]
mod tests {
    use super::{parse_ps_ppid_table, walk_ancestor_pids_from_table};

    #[test]
    fn parses_ps_ppid_table_and_walks_ancestors_without_cycles() {
        let sample = " 4001 3000\n 3000 2000\n 2000 1\n 500 501\n 501 500\n";
        let table = parse_ps_ppid_table(sample);
        assert_eq!(
            walk_ancestor_pids_from_table(4001, &table),
            vec![4001, 3000, 2000]
        );
        assert_eq!(walk_ancestor_pids_from_table(500, &table), vec![500, 501]);
    }
}
