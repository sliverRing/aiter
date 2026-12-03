use std::fs;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::thread;
use std::time::Duration;

use serde_json::json;
use uuid::Uuid;

use super::client::{
    resolve_endpoint, send_omni_request_with_endpoint, send_raw_ctl_json, OmniCallContext,
    ResolvedOmniEndpoint,
};
use super::endpoint::{
    endpoint_file_path, read_endpoint_record, remove_endpoint_record_if_pid, write_endpoint_record,
    OmniEndpointRecord,
};

#[test]
fn endpoint_record_writes_atomically_with_owner_only_perms_and_pid_guard() -> Result<(), String> {
    let dir = std::env::temp_dir().join(format!("aiter-omni-ep-{}", Uuid::new_v4()));
    let rec = OmniEndpointRecord {
        pid: 4242,
        socket_path: Some("/tmp/aiter-test.sock".to_string()),
        http_url: Some("http://127.0.0.1:49999/omni".to_string()),
        token: "tok-secret".to_string(),
        version: "0.0.2".to_string(),
    };

    let path = write_endpoint_record(&dir, &rec).map_err(|e| e.message)?;
    assert_eq!(path, endpoint_file_path(&dir));

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(&path)
            .map_err(|e| e.to_string())?
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600);
    }

    let loaded = read_endpoint_record(&dir).ok_or("should read endpoint record")?;
    assert_eq!(loaded, rec);

    remove_endpoint_record_if_pid(&dir, 9999);
    assert!(read_endpoint_record(&dir).is_some());

    remove_endpoint_record_if_pid(&dir, 4242);
    assert!(read_endpoint_record(&dir).is_none());

    let _ = fs::remove_dir_all(&dir);
    Ok(())
}

#[test]
fn resolve_endpoint_discovers_record_from_data_dir_and_dispatches_via_loopback_http(
) -> Result<(), String> {
    let dir = std::env::temp_dir().join(format!("aiter-omni-http-{}", Uuid::new_v4()));
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let addr = listener.local_addr().map_err(|e| e.to_string())?;
    let http_url = format!("http://{addr}/omni");

    let server = thread::spawn(move || {
        let Ok((mut stream, _)) = listener.accept() else {
            return;
        };
        let mut buf = [0u8; 4096];
        let n = stream.read(&mut buf).unwrap_or(0);
        let req_text = String::from_utf8_lossy(&buf[..n]);
        assert!(req_text.contains("POST /omni HTTP/1.1"));
        assert!(req_text.contains("Authorization: Bearer loop-tok"));
        let body = r#"{"ok":true,"data":{"windowLabel":"main","paneId":"p-1"}}"#;
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let _ = stream.write_all(resp.as_bytes());
    });

    if std::env::var_os("AITER_CTL_TOKEN").is_none() {
        let rec = OmniEndpointRecord {
            pid: std::process::id(),
            socket_path: None,
            http_url: Some(http_url.clone()),
            token: "loop-tok".to_string(),
            version: "0.0.2".to_string(),
        };
        write_endpoint_record(&dir, &rec).map_err(|e| e.message)?;
        let resolved = resolve_endpoint(&dir)?;
        assert_eq!(resolved.token, "loop-tok");
        assert_eq!(resolved.http_url.as_deref(), Some(http_url.as_str()));
    }

    let endpoint = ResolvedOmniEndpoint {
        socket_path: Some("/tmp/nonexistent-aiter-test-sock-99999.sock".to_string()),
        http_url: Some(http_url),
        token: "loop-tok".to_string(),
    };
    let ctx = OmniCallContext {
        caller_window: Some("main".to_string()),
        caller_pane_id: Some("p-1".to_string()),
        caller_cwd: Some("/tmp/repo".to_string()),
        ..Default::default()
    };
    let out = send_omni_request_with_endpoint(
        &endpoint,
        "omni_whoami",
        json!({}),
        &ctx,
        Duration::from_secs(3),
    )?;
    assert_eq!(out["paneId"], "p-1");

    let err_endpoint = ResolvedOmniEndpoint {
        socket_path: None,
        http_url: Some("http://192.0.2.1:9999/omni".to_string()),
        token: "tok".to_string(),
    };
    let non_loopback = send_raw_ctl_json(
        &err_endpoint,
        &json!({ "action": "status", "token": "tok" }),
        Duration::from_secs(1),
    );
    assert!(non_loopback.is_err());

    let _ = server.join();
    let _ = fs::remove_dir_all(&dir);
    Ok(())
}

#[test]
fn resolve_endpoint_skips_dead_pid_record() -> Result<(), String> {
    let dir = std::env::temp_dir().join(format!("aiter-omni-dead-pid-{}", Uuid::new_v4()));
    let rec = OmniEndpointRecord {
        socket_path: Some(dir.join("dead.sock").to_string_lossy().into_owned()),
        http_url: Some("http://127.0.0.1:49999".to_string()),
        token: "dead-tok".to_string(),
        pid: 999_999_999,
        version: "0.0.2".to_string(),
    };
    write_endpoint_record(&dir, &rec).map_err(|e| e.to_string())?;
    assert!(read_endpoint_record(&dir).is_some());
    let resolved = resolve_endpoint(&dir);
    let _ = fs::remove_dir_all(&dir);
    assert!(resolved.is_err());
    Ok(())
}
