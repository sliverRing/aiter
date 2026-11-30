use super::{LoginStartupStatus, LOGIN_ARG};
use std::{env, io};
use winreg::{
    enums::{HKEY_CURRENT_USER, KEY_SET_VALUE},
    RegKey,
};

const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const APPROVED: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
const NAME: &str = "Aiter";

fn command_line() -> io::Result<String> {
    Ok(format!("\"{}\" {LOGIN_ARG}", env::current_exe()?.display()))
}

fn optional<T>(value: io::Result<T>) -> io::Result<Option<T>> {
    match value {
        Ok(v) => Ok(Some(v)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

pub(super) fn status() -> io::Result<LoginStartupStatus> {
    let user = RegKey::predef(HKEY_CURRENT_USER);
    let run: Option<String> = optional(user.open_subkey(RUN).and_then(|key| key.get_value(NAME)))?;
    let command = command_line()?;
    if !run.is_some_and(|value| value.eq_ignore_ascii_case(&command)) {
        return Ok(LoginStartupStatus::Disabled);
    }
    let approved = optional(
        user.open_subkey(APPROVED)
            .and_then(|key| key.get_raw_value(NAME)),
    )?;
    match approved {
        Some(value) if value.vtype != winreg::enums::REG_BINARY => {
            Err(io::Error::other("Invalid startup approval type"))
        }
        value => approval_status(value.as_ref().map(|v| v.bytes.as_ref())),
    }
}

fn approval_status(bytes: Option<&[u8]>) -> io::Result<LoginStartupStatus> {
    match bytes {
        None => Ok(LoginStartupStatus::Enabled),
        Some(value) if value.len() == 12 && value.iter().all(|byte| *byte == 0) => {
            Ok(LoginStartupStatus::Enabled)
        }
        Some([2 | 6, 0, 0, 0, ..]) => Ok(LoginStartupStatus::Enabled),
        Some([3 | 7, 0, 0, 0, ..]) => Ok(LoginStartupStatus::RequiresApproval),
        _ => Err(io::Error::other("Unknown Windows startup approval state")),
    }
}

pub(super) fn set_enabled(enabled: bool) -> io::Result<()> {
    let user = RegKey::predef(HKEY_CURRENT_USER);
    if enabled {
        let command = command_line()?;
        if command.encode_utf16().count() > 260 {
            return Err(io::Error::other(
                "Startup command path exceeds the Windows Run limit",
            ));
        }
        user.create_subkey(RUN)?.0.set_value(NAME, &command)
    } else {
        optional(
            user.open_subkey_with_flags(RUN, KEY_SET_VALUE)
                .and_then(|key| key.delete_value(NAME)),
        )?;
        Ok(())
    }
}

pub(super) fn open_settings() -> io::Result<()> {
    crate::services::platform::background_command("explorer.exe")
        .arg("ms-settings:startupapps")
        .spawn()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn task_manager_overrides_the_registered_command() -> io::Result<()> {
        assert_eq!(approval_status(None)?, LoginStartupStatus::Enabled);
        assert_eq!(
            approval_status(Some(&[0; 12]))?,
            LoginStartupStatus::Enabled
        );
        for (first, expected) in [
            (2, LoginStartupStatus::Enabled),
            (6, LoginStartupStatus::Enabled),
            (3, LoginStartupStatus::RequiresApproval),
            (7, LoginStartupStatus::RequiresApproval),
        ] {
            let mut bytes = [0; 12];
            bytes[0] = first;
            bytes[8] = 47;
            assert_eq!(approval_status(Some(&bytes))?, expected);
        }
        assert!(approval_status(Some(&[255; 12])).is_err());
        Ok(())
    }
}
