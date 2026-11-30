use super::{remove_entry, write_entry, LoginStartupStatus, LOGIN_ARG};
use std::{env, fs, io, path::PathBuf};

fn path() -> io::Result<PathBuf> {
    let config = env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| env::var_os("HOME").map(|home| PathBuf::from(home).join(".config")))
        .ok_or_else(|| io::Error::other("Missing user configuration directory"))?;
    Ok(config.join("autostart/com.sliver.aiter.desktop"))
}

fn exec_line() -> io::Result<String> {
    let exe = match env::var_os("APPIMAGE")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
    {
        Some(image) => image,
        None => env::current_exe()?,
    };
    let path = exe
        .to_str()
        .ok_or_else(|| io::Error::other("Invalid application path"))?;
    if path.contains(['\n', '\r']) {
        return Err(io::Error::other("Invalid application path"));
    }
    // Exec quoting is decoded after desktop-entry string escaping.
    let quoted = path
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('$', "\\$")
        .replace('`', "\\`")
        .replace('%', "%%");
    Ok(format!(
        "Exec=\"{}\" {LOGIN_ARG}",
        quoted.replace('\\', "\\\\")
    ))
}

pub(super) fn set_enabled(enabled: bool) -> io::Result<()> {
    if !enabled {
        return remove_entry(&path()?);
    }
    let entry = format!(
        "[Desktop Entry]\nType=Application\nName=Aiter\n{}\nTerminal=false\n",
        exec_line()?
    );
    write_entry(&path()?, entry.as_bytes())
}

pub(super) fn status() -> io::Result<LoginStartupStatus> {
    let path = path()?;
    if !path.try_exists()? {
        return Ok(LoginStartupStatus::Disabled);
    }
    let saved = fs::read_to_string(path)?;
    let expected = exec_line()?;
    let mut main = false;
    let mut enabled = false;
    for line in saved.lines().map(str::trim) {
        if line.starts_with('[') {
            main = line == "[Desktop Entry]";
            continue;
        }
        if !main {
            continue;
        }
        if line.eq_ignore_ascii_case("Hidden=true")
            || line.eq_ignore_ascii_case("X-GNOME-Autostart-enabled=false")
        {
            return Ok(LoginStartupStatus::Disabled);
        }
        enabled |= line == expected;
    }
    Ok(if enabled {
        LoginStartupStatus::Enabled
    } else {
        LoginStartupStatus::Disabled
    })
}

pub(super) fn open_settings() -> io::Result<()> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "No system approval is required",
    ))
}
