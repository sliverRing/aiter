use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, REG_EXPAND_SZ};
use winreg::transaction::Transaction;
use winreg::types::ToRegValue;
use winreg::RegKey;

use super::windows_path::{dir_key, optional, read_text, RegistryEnv, USER_ENV};
use crate::contracts::{PathRegisterPlan, PathRegisterResult};
use crate::error::{AppError, ErrorCode};

const RECORD_KEY: &str = r"Software\Aiter\PathRegistration";
const RECORD_VALUE: &str = "Changes";
const PATH_LOCATION: &str = r"HKCU\Environment\Path";
const RECORD_LOCATION: &str = r"HKCU\Software\Aiter\PathRegistration\Changes";

#[derive(Default, Serialize, Deserialize)]
struct Changes {
    originally_absent: bool,
    entries: Vec<String>,
}

fn config_error(err: &io::Error) -> AppError {
    AppError::new(ErrorCode::ConfigIoError, err.to_string())
}

fn normalize_windows_dir(raw: &str) -> String {
    dunce::simplified(Path::new(raw))
        .components()
        .collect::<PathBuf>()
        .display()
        .to_string()
}

fn target(raw: &str) -> Result<String, AppError> {
    let dir = dunce::simplified(Path::new(raw));
    if !dir.is_absolute() || !dir.is_dir() || raw.contains(['\0', '\r', '\n', '"']) {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Invalid PATH directory",
        ));
    }
    Ok(normalize_windows_dir(raw))
}

fn encode_entry(dir: &str) -> String {
    if dir.contains(';') {
        format!(r#""{dir}""#)
    } else {
        dir.to_owned()
    }
}

fn read_changes(key: &RegKey) -> io::Result<Changes> {
    optional(key.get_value::<String, _>(RECORD_VALUE))?
        .map(|s| serde_json::from_str(&s).map_err(io::Error::from))
        .transpose()
        .map(Option::unwrap_or_default)
}

fn owned_index(changes: &Changes, dir: &str) -> Option<usize> {
    let target = dir_key(Path::new(dir));
    changes
        .entries
        .iter()
        .position(|entry| dir_key(Path::new(entry.trim_matches('"'))) == target)
}

fn remove_owned(path: &str, added: &str) -> (String, bool) {
    // Keep spelling, quotes and empty segments of every unrelated entry.
    let mut quoted = false;
    let mut entries: Vec<_> = path
        .split(|c| {
            if c == '"' {
                quoted = !quoted;
            }
            c == ';' && !quoted
        })
        .collect();
    let target = dir_key(Path::new(added.trim_matches('"')));
    let index = entries
        .iter()
        .rposition(|entry| *entry == added)
        .or_else(|| {
            entries.iter().rposition(|entry| {
                !entry.is_empty() && dir_key(Path::new(entry.trim_matches('"'))) == target
            })
        });
    if let Some(index) = index {
        entries.remove(index);
        (entries.join(";"), true)
    } else {
        (path.to_owned(), false)
    }
}

fn is_registered(
    env: &RegistryEnv,
    user: Option<&(String, winreg::enums::RegType)>,
    dir: &str,
) -> io::Result<bool> {
    let expected = dir_key(Path::new(dir));
    Ok(env
        .directories(user)?
        .iter()
        .any(|path| dir_key(path) == expected))
}

fn registered_changes() -> io::Result<Changes> {
    optional(RegKey::predef(HKEY_CURRENT_USER).open_subkey(RECORD_KEY))?
        .as_ref()
        .map(read_changes)
        .transpose()
        .map(Option::unwrap_or_default)
}

pub fn registered_dirs() -> Result<Vec<String>, AppError> {
    Ok(registered_changes()
        .map_err(|e| config_error(&e))?
        .entries
        .into_iter()
        .map(|s| s.trim_matches('"').to_owned())
        .collect())
}

pub fn plan_path_register(target_dir: &str) -> Result<PathRegisterPlan, AppError> {
    let dir = target(target_dir)?;
    let env = RegistryEnv::open().map_err(|e| config_error(&e))?;
    let path = env
        .user
        .as_ref()
        .map(|k| read_text(k, "Path"))
        .transpose()
        .map_err(|e| config_error(&e))?
        .flatten();
    let changes = registered_changes().map_err(|e| config_error(&e))?;
    Ok(PathRegisterPlan {
        already_registered: is_registered(&env, path.as_ref(), &dir)
            .map_err(|e| config_error(&e))?,
        snippet: encode_entry(&dir),
        can_undo: owned_index(&changes, &dir).is_some(),
        target_dir: dir,
        shell: "Windows".into(),
        config_path: PATH_LOCATION.into(),
        backup_path: RECORD_LOCATION.into(),
    })
}

#[derive(Clone, Copy)]
enum Change<'a> {
    Add(&'a str),
    Remove(&'a str),
}

fn change_path(
    root: &RegKey,
    env: &RegistryEnv,
    change: Change<'_>,
) -> io::Result<PathRegisterResult> {
    let tx = Transaction::new()?;
    let access = KEY_READ | KEY_WRITE;
    let (user, _) = root.create_subkey_transacted_with_flags(USER_ENV, &tx, access)?;
    let (record, _) = root.create_subkey_transacted_with_flags(RECORD_KEY, &tx, access)?;
    let current = read_text(&user, "Path")?;
    let mut changes = read_changes(&record)?;
    let original = current.as_ref().map_or("", |v| v.0.as_str());
    let mut next = original.to_owned();

    let dir = match change {
        Change::Add(dir) | Change::Remove(dir) => dir,
    };
    let owned = owned_index(&changes, dir);
    match change {
        Change::Add(_) if !is_registered(env, current.as_ref(), dir)? => {
            if changes.entries.is_empty() {
                changes.originally_absent = current.is_none();
            }
            let entry = encode_entry(dir);
            if !next.is_empty() {
                next.push(';');
            }
            next.push_str(&entry);
            // A literal %NAME% cannot denote this directory in an expandable value.
            let kind = current.as_ref().map_or(REG_EXPAND_SZ, |v| v.1.clone());
            if !is_registered(env, Some(&(next.clone(), kind)), dir)? {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "Directory cannot be represented in user PATH",
                ));
            }
            if let Some(index) = owned {
                changes.entries.remove(index);
            }
            changes.entries.push(entry);
            record.set_value(RECORD_VALUE, &serde_json::to_string(&changes)?)?;
        }
        Change::Remove(_) => {
            if let Some(index) = owned {
                let (updated_path, removed) = remove_owned(original, &changes.entries[index]);
                next = updated_path;
                let still_registered = !removed && is_registered(env, current.as_ref(), dir)?;
                if removed || !still_registered {
                    changes.entries.remove(index);
                    if changes.entries.is_empty() {
                        record.delete_value(RECORD_VALUE)?;
                    } else {
                        record.set_value(RECORD_VALUE, &serde_json::to_string(&changes)?)?;
                    }
                }
            }
        }
        Change::Add(_) => {}
    }

    let applied = next != original;
    if applied {
        if next.is_empty() && changes.originally_absent {
            user.delete_value("Path")?;
        } else {
            let mut raw = next.to_reg_value();
            raw.vtype = current.map_or(REG_EXPAND_SZ, |v| v.1);
            user.set_raw_value("Path", &raw)?;
        }
    }
    tx.commit()?;
    Ok(PathRegisterResult {
        config_path: PATH_LOCATION.into(),
        backup_path: RECORD_LOCATION.into(),
        applied,
        can_undo: owned_index(&changes, dir).is_some(),
    })
}

fn notify_environment() {
    // The registry is committed already. Explorer and other shell launchers can now reload it.
    let Some(system_root) = std::env::var_os("SystemRoot") else {
        return;
    };
    let powershell =
        PathBuf::from(system_root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let broadcast = r#"Add-Type -Namespace Aiter -Name Native -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)] public static extern System.IntPtr SendMessageTimeout(System.IntPtr h, uint m, System.UIntPtr w, string l, uint f, uint t, out System.UIntPtr r);'; $result = [UIntPtr]::Zero; [void][Aiter.Native]::SendMessageTimeout([IntPtr]65535, 26, [UIntPtr]::Zero, 'Environment', 2, 500, [ref]$result)"#;
    std::thread::spawn(move || {
        if let Ok(child) = super::platform::background_command(powershell)
            .args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                broadcast,
            ])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
        {
            let _ = super::env_probe::wait_child_with_timeout(child, Duration::from_secs(8), 0);
        }
    });
}

fn update(change: Change<'_>) -> Result<PathRegisterResult, AppError> {
    let root = RegKey::predef(HKEY_CURRENT_USER);
    let mut retries = 2;
    loop {
        let env = RegistryEnv::open().map_err(|e| config_error(&e))?;
        match change_path(&root, &env, change) {
            Err(e)
                if retries > 0
                    && e.raw_os_error().and_then(|code| u32::try_from(code).ok())
                        == Some(windows_sys::Win32::Foundation::ERROR_TRANSACTIONAL_CONFLICT) =>
            {
                retries -= 1;
                std::thread::sleep(Duration::from_millis(20));
            }
            result => {
                let result = result.map_err(|e| config_error(&e))?;
                if result.applied {
                    notify_environment();
                }
                return Ok(result);
            }
        }
    }
}

pub fn apply_path_register(target_dir: &str) -> Result<PathRegisterResult, AppError> {
    update(Change::Add(&target(target_dir)?))
}

pub fn undo_path_register(target_dir: &str) -> Result<PathRegisterResult, AppError> {
    let normalized = normalize_windows_dir(target_dir);
    update(Change::Remove(&normalized))
}

#[cfg(test)]
mod tests {
    use super::*;
    use winreg::enums::REG_SZ;

    #[test]
    fn registry_registration_preserves_type_and_other_writers_during_undo() -> io::Result<()> {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let isolated = format!(r"Software\Aiter-Tests-{}", uuid::Uuid::new_v4());
        let (root, _) = hkcu.create_subkey(&isolated)?;
        let result = (|| -> io::Result<()> {
            let (user, _) = root.create_subkey(USER_ENV)?;
            let env = RegistryEnv::open()?;
            let target = r"D:\Aiter Test;中文";
            let encoded = encode_entry(target);
            for kind in [REG_SZ, REG_EXPAND_SZ] {
                let original = r#"%USERPROFILE%\keep;;"C:\preserve;both""#;
                let mut raw = original.to_reg_value();
                raw.vtype = kind.clone();
                user.set_raw_value("Path", &raw)?;
                assert!(change_path(&root, &env, Change::Add(target))?.applied);
                assert!(!change_path(&root, &env, Change::Add(target))?.applied);
                assert_eq!(
                    read_text(&user, "Path")?,
                    Some((format!("{original};{encoded}"), kind.clone()))
                );
                let updated = format!("{original};{encoded};D:\\External");
                let mut raw = updated.to_reg_value();
                raw.vtype = kind.clone();
                user.set_raw_value("Path", &raw)?;
                assert!(change_path(&root, &env, Change::Remove(target))?.applied);
                assert_eq!(
                    read_text(&user, "Path")?,
                    Some((format!("{original};D:\\External"), kind))
                );
                assert!(!change_path(&root, &env, Change::Remove(target))?.can_undo);
            }
            user.delete_value("Path")?;
            assert!(change_path(&root, &env, Change::Add(target))?.applied);
            assert!(change_path(&root, &env, Change::Remove(target))?.applied);
            assert!(read_text(&user, "Path")?.is_none());
            let second = r"D:\Aiter Other";
            change_path(&root, &env, Change::Add(target))?;
            change_path(&root, &env, Change::Add(second))?;
            change_path(&root, &env, Change::Remove(target))?;
            assert_eq!(user.get_value::<String, _>("Path")?, second);
            assert!(change_path(&root, &env, Change::Remove(second))?.applied);
            Ok(())
        })();
        drop(root);
        hkcu.delete_subkey_all(isolated)?;
        result
    }

    #[test]
    fn remove_owned_matches_case_and_quotes_equivalently() {
        assert_eq!(
            remove_owned(r"C:\Keep;d:\tools\cli;E:\Other", r"D:\Tools\CLI"),
            (r"C:\Keep;E:\Other".to_owned(), true)
        );
        assert_eq!(
            remove_owned(r#"C:\Keep;"d:\tools\cli\";;E:\Other"#, r"D:\Tools\CLI"),
            (r"C:\Keep;;E:\Other".to_owned(), true)
        );
        assert_eq!(
            remove_owned(r"D:\Tools\CLI;C:\Keep;d:\tools\cli", r"D:\Tools\CLI"),
            (r"D:\Tools\CLI;C:\Keep".to_owned(), true)
        );
        assert_eq!(
            remove_owned(r"C:\Keep;E:\Other", r"D:\Tools\CLI"),
            (r"C:\Keep;E:\Other".to_owned(), false)
        );
    }
}
