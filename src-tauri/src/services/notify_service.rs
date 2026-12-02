use crate::error::AppError;
#[cfg(target_os = "macos")]
use crate::error::ErrorCode;

pub(crate) fn sanitize_notification_text(title: &str, body: &str) -> (String, String) {
    let clean_title: String = title.trim().chars().take(120).collect();
    let clean_body: String = body.trim().chars().take(240).collect();
    (
        clean_title.trim_end().to_string(),
        clean_body.trim_end().to_string(),
    )
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn escape_toast_xml(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

pub fn send_native_notification(title: &str, body: &str) -> Result<(), AppError> {
    let (clean_title, clean_body) = sanitize_notification_text(title, body);
    #[cfg(target_os = "macos")]
    {
        use std::process::{Command, Stdio};

        let status = Command::new("osascript")
            .args([
                "-e",
                "on run argv",
                "-e",
                "display notification (item 2 of argv) with title (item 1 of argv)",
                "-e",
                "end run",
                "--",
                clean_title.as_str(),
                clean_body.as_str(),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|err| AppError::new(ErrorCode::InternalError, err.to_string()))?;
        if !status.success() {
            return Err(AppError::new(
                ErrorCode::InternalError,
                format!("osascript notification failed with status {status}"),
            ));
        }
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        use std::process::{Command, Stdio};

        let _ = Command::new("notify-send")
            .args([
                "--app-name=Aiter",
                clean_title.as_str(),
                clean_body.as_str(),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        Ok(())
    }
    #[cfg(target_os = "windows")]
    {
        let script = concat!(
            "$t=[System.Security.SecurityElement]::Escape($env:AITER_NOTIFY_TITLE);",
            "$b=[System.Security.SecurityElement]::Escape($env:AITER_NOTIFY_BODY);",
            "[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]|Out-Null;",
            "[Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom.XmlDocument,ContentType=WindowsRuntime]|Out-Null;",
            "$xml=New-Object Windows.Data.Xml.Dom.XmlDocument;",
            "$xml.LoadXml('<toast><visual><binding template=\"ToastGeneric\"><text>'+$t+'</text><text>'+$b+'</text></binding></visual></toast>');",
            "$toast=[Windows.UI.Notifications.ToastNotification]::new($xml);",
            "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('com.sliver.aiter.desktop').Show($toast)"
        );
        let _ = crate::services::platform::background_command("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                script,
            ])
            .env("AITER_NOTIFY_TITLE", &clean_title)
            .env("AITER_NOTIFY_BODY", &clean_body)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
        let _ = escape_toast_xml;
        Ok(())
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        let _ = (clean_title, clean_body);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::{escape_toast_xml, sanitize_notification_text};

    #[test]
    fn sanitize_notification_text_bounds_multibyte_chars_and_trims() {
        let long_title = format!("  {}  ", "中".repeat(150));
        let long_body = format!("\n{}\t", "测".repeat(260));
        let (title, body) = sanitize_notification_text(&long_title, &long_body);
        assert_eq!(title.chars().count(), 120);
        assert_eq!(body.chars().count(), 240);
        assert!(!title.starts_with(' '));
        assert!(!body.ends_with('\t'));
        assert_eq!(escape_toast_xml("<a&b>\"'"), "&lt;a&amp;b&gt;&quot;&apos;");
    }
}
