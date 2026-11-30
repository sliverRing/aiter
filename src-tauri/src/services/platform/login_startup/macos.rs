use super::{remove_entry, write_entry, LoginStartupStatus, LOGIN_ARG};
use serde::{Deserialize, Serialize};
use std::{
    env, io,
    path::{Path, PathBuf},
    process::Command,
};

const LABEL: &str = "com.sliver.aiter.desktop.login";

// The legacy LaunchAgent works on macOS 12. On 13+ ServiceManagement also reports a user's override.
const STATUS: &str = "function run(argv) { ObjC.import('ServiceManagement'); if (!$.SMAppService) return -1; return $.SMAppService.statusForLegacyURL($.NSURL.fileURLWithPath(argv[0])); }";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Agent {
    label: String,
    program_arguments: Vec<PathBuf>,
    run_at_load: bool,
    associated_bundle_identifiers: Vec<String>,
}

fn path() -> io::Result<PathBuf> {
    Ok(
        PathBuf::from(env::var_os("HOME").ok_or_else(|| io::Error::other("Missing user home"))?)
            .join("Library/LaunchAgents")
            .join(format!("{LABEL}.plist")),
    )
}

fn entry(exe: &Path) -> Agent {
    let bundle = exe
        .parent()
        .filter(|p| p.ends_with("Contents/MacOS"))
        .and_then(Path::parent)
        .and_then(Path::parent)
        .filter(|p| p.extension().is_some_and(|e| e == "app"));
    let program_arguments = if let Some(app) = bundle {
        // Launch Services reuses an already-running copy of this bundle.
        vec![
            "/usr/bin/open".into(),
            "-gj".into(),
            "-a".into(),
            app.into(),
            "--args".into(),
            LOGIN_ARG.into(),
        ]
    } else {
        vec![exe.into(), LOGIN_ARG.into()]
    };
    Agent {
        label: LABEL.into(),
        program_arguments,
        run_at_load: true,
        associated_bundle_identifiers: vec!["com.sliver.aiter.desktop".into()],
    }
}

pub(super) fn set_enabled(enabled: bool) -> io::Result<()> {
    configure(&path()?, &env::current_exe()?, enabled)
}

fn configure(path: &Path, exe: &Path, enabled: bool) -> io::Result<()> {
    if !enabled {
        return remove_entry(path);
    }
    let mut bytes = Vec::new();
    plist::to_writer_xml(&mut bytes, &entry(exe)).map_err(io::Error::other)?;
    write_entry(path, &bytes)
}

pub(super) fn status() -> io::Result<LoginStartupStatus> {
    status_at(&path()?, &env::current_exe()?)
}

fn status_at(path: &Path, exe: &Path) -> io::Result<LoginStartupStatus> {
    if !path.try_exists()? {
        return Ok(LoginStartupStatus::Disabled);
    }
    let registered: Agent = plist::from_file(path).map_err(io::Error::other)?;
    if !registered.run_at_load
        || registered.label != LABEL
        || registered.program_arguments != entry(exe).program_arguments
    {
        return Ok(LoginStartupStatus::Disabled);
    }
    let output = Command::new("/usr/bin/osascript")
        .args(["-l", "JavaScript", "-e", STATUS])
        .arg(path)
        .output()?;
    if !output.status.success() {
        return Err(io::Error::other("Cannot query Login Items"));
    }
    match String::from_utf8_lossy(&output.stdout).trim() {
        "2" => Ok(LoginStartupStatus::RequiresApproval),
        // A freshly written legacy plist is discovered by launchd at the next login.
        "1" => Ok(LoginStartupStatus::Enabled),
        "-1" | "0" | "3" => Ok(LoginStartupStatus::Configured),
        _ => Err(io::Error::other("Unknown Login Items state")),
    }
}

pub(super) fn open_settings() -> io::Result<()> {
    if Command::new("/usr/bin/open")
        .arg("x-apple.systempreferences:com.apple.LoginItems-Settings.extension")
        .status()?
        .success()
    {
        Ok(())
    } else {
        Err(io::Error::other("Cannot open Login Items"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_and_removes_an_isolated_login_item() -> io::Result<()> {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("isolated.plist");
        let exe = Path::new("/Applications/Test & Dev/Aiter.app/Contents/MacOS/aiter");
        assert_eq!(status_at(&file, exe)?, LoginStartupStatus::Disabled);
        configure(&file, exe, true)?;
        assert!(matches!(
            status_at(&file, exe)?,
            LoginStartupStatus::Configured | LoginStartupStatus::Enabled
        ));
        assert_eq!(
            status_at(&file, Path::new("/other/aiter"))?,
            LoginStartupStatus::Disabled
        );
        configure(&file, exe, false)?;
        assert_eq!(status_at(&file, exe)?, LoginStartupStatus::Disabled);
        Ok(())
    }

    #[test]
    fn paths_with_spaces_and_xml_metacharacters_round_trip_as_a_single_argument(
    ) -> Result<(), plist::Error> {
        let exe = Path::new("/Applications/Work & Play/Aiter.app/Contents/MacOS/aiter");
        let mut bytes = Vec::new();
        plist::to_writer_xml(&mut bytes, &entry(exe))?;
        let saved: Agent = plist::from_bytes(&bytes)?;
        assert_eq!(saved.program_arguments, entry(exe).program_arguments);
        assert_eq!(
            saved.program_arguments.get(3).map(PathBuf::as_path),
            Some(Path::new("/Applications/Work & Play/Aiter.app"))
        );
        Ok(())
    }
}
