use std::collections::HashSet;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use winreg::enums::{RegType, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, REG_EXPAND_SZ, REG_SZ};
use winreg::RegKey;

const MACHINE_ENV: &str = r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment";
pub(super) const USER_ENV: &str = "Environment";

pub(super) fn optional<T>(value: io::Result<T>) -> io::Result<Option<T>> {
    match value {
        Ok(v) => Ok(Some(v)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

pub(super) fn read_text(key: &RegKey, name: &str) -> io::Result<Option<(String, RegType)>> {
    optional(key.get_raw_value(name))?
        .map(|raw| {
            if !matches!(raw.vtype, REG_SZ | REG_EXPAND_SZ) {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "Expected a registry string",
                ));
            }
            let mut units = raw.bytes.chunks_exact(2);
            let wide: Vec<_> = units
                .by_ref()
                .map(|b| u16::from_le_bytes([b[0], b[1]]))
                .collect();
            let end = wide.iter().rposition(|c| *c != 0).map_or(0, |p| p + 1);
            if !units.remainder().is_empty() || wide[..end].contains(&0) {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "Invalid registry string",
                ));
            }
            let value = String::from_utf16(&wide[..end]).map_err(|_| {
                io::Error::new(io::ErrorKind::InvalidData, "Invalid UTF-16 registry string")
            })?;
            Ok((value, raw.vtype))
        })
        .transpose()
}

pub(super) fn dir_key(path: &Path) -> String {
    let path = dunce::simplified(path);
    // Components discard redundant separators and trailing slashes but retain a drive root.
    path.components()
        .collect::<PathBuf>()
        .to_string_lossy()
        .to_lowercase()
}

fn expand(text: &str, variable: &impl Fn(&str) -> Option<String>) -> String {
    let mut value = String::new();
    let mut rest = text;
    while let Some((before, after)) = rest.split_once('%') {
        value.push_str(before);
        let Some((name, tail)) = after.split_once('%') else {
            value.push('%');
            rest = after;
            break;
        };
        if let Some(expanded) = variable(name) {
            value.push_str(&expanded);
        } else {
            value.push('%');
            value.push_str(name);
            value.push('%');
        }
        rest = tail;
    }
    value.push_str(rest);
    value
}

pub(super) struct RegistryEnv {
    machine: RegKey,
    pub(super) user: Option<RegKey>,
}

impl RegistryEnv {
    pub(super) fn open() -> io::Result<Self> {
        Ok(Self {
            machine: RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey(MACHINE_ENV)?,
            user: optional(RegKey::predef(HKEY_CURRENT_USER).open_subkey(USER_ENV))?,
        })
    }

    fn expanded(
        &self,
        value: &(String, RegType),
        user: Option<&RegKey>,
        machine_path: &str,
        depth: usize,
    ) -> String {
        if value.1 != REG_EXPAND_SZ || depth >= 8 {
            return value.0.clone();
        }
        expand(&value.0, &|name| {
            if name.eq_ignore_ascii_case("PATH") {
                return Some(machine_path.to_owned());
            }
            let entry = user
                .and_then(|k| read_text(k, name).ok().flatten())
                .or_else(|| read_text(&self.machine, name).ok().flatten());
            entry
                .map(|v| self.expanded(&v, user, machine_path, depth + 1))
                .or_else(|| std::env::var(name).ok())
        })
    }

    pub(super) fn directories(
        &self,
        user_value: Option<&(String, RegType)>,
    ) -> io::Result<Vec<PathBuf>> {
        let machine = read_text(&self.machine, "Path")?
            .map(|v| self.expanded(&v, None, "", 0))
            .unwrap_or_default();
        let user = user_value
            .map(|v| self.expanded(v, self.user.as_ref(), &machine, 0))
            .unwrap_or_default();
        Ok(std::env::split_paths(&machine)
            .chain(std::env::split_paths(&user))
            .filter(|p| !p.as_os_str().is_empty())
            .collect())
    }
}

fn merge_path(inherited: &str, initial: &HashSet<String>, live: &[PathBuf]) -> String {
    let live_keys: HashSet<_> = live.iter().map(|dir| dir_key(dir)).collect();
    let mut dirs: Vec<_> = std::env::split_paths(inherited)
        .filter(|dir| !dir.as_os_str().is_empty())
        .filter(|dir| {
            let key = dir_key(dir);
            !initial.contains(&key) || live_keys.contains(&key)
        })
        .collect();
    // Keep the launcher's ordering, including custom tools between two system entries.
    // Supplement from the current registry in system/user order.
    dirs.extend_from_slice(live);
    let mut seen = HashSet::new();
    dirs.retain(|p| seen.insert(dir_key(p)));
    std::env::join_paths(dirs).map_or_else(
        |_| inherited.to_owned(),
        |v| v.to_string_lossy().into_owned(),
    )
}

pub(super) fn refresh_native_path(inherited: &str) -> String {
    static INITIAL: OnceLock<HashSet<String>> = OnceLock::new();
    let live = RegistryEnv::open().and_then(|env| {
        let user = env
            .user
            .as_ref()
            .map(|k| read_text(k, "Path"))
            .transpose()?
            .flatten();
        env.directories(user.as_ref())
    });
    let Ok(live) = live else {
        return inherited.to_owned();
    };
    let initial = INITIAL.get_or_init(|| live.iter().map(|dir| dir_key(dir)).collect());
    merge_path(inherited, initial, &live)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_refresh_keeps_launcher_overrides_and_removes_stale_entries() {
        let old = [r"C:\System", r"D:\Old"]
            .map(|s| dir_key(Path::new(s)))
            .into_iter()
            .collect();
        let live = [r"C:\System", r"E:\New Tools"].map(PathBuf::from);
        assert_eq!(
            merge_path(r"C:\custom;c:\system\;D:\Old;C:\after", &old, &live),
            r"C:\custom;c:\system\;C:\after;E:\New Tools"
        );
        assert_ne!(dir_key(Path::new("C:")), dir_key(Path::new(r"C:\")));
    }
}
