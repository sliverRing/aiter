use crate::error::AppError;
#[cfg(target_os = "macos")]
use crate::error::ErrorCode;

pub fn send_native_notification(title: &str, body: &str) -> Result<(), AppError> {
    #[cfg(target_os = "macos")]
    {
        use std::process::{Command, Stdio};

        let clean_title: String = title.chars().take(120).collect();
        let clean_body: String = body.chars().take(240).collect();
        Command::new("osascript")
            .args([
                "-e",
                "on run argv",
                "-e",
                "display notification (item 2 of argv) with title (item 1 of argv)",
                "-e",
                "end run",
                "--",
                clean_title.trim(),
                clean_body.trim(),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map(|_| ())
            .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (title, body);
        Ok(())
    }
}
