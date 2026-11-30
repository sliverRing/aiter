use std::fs::{self, OpenOptions};
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::contracts::LoginStartupStatus;
use crate::error::{AppError, ErrorCode};

#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod platform;
#[cfg(windows)]
#[path = "windows.rs"]
mod platform;
#[cfg(not(any(windows, target_os = "macos")))]
#[path = "linux.rs"]
mod platform;

pub const LOGIN_ARG: &str = "--login-startup";

pub fn is_background_login(args: &[String]) -> bool {
    args.get(1).is_some_and(|arg| arg == LOGIN_ARG) && args.len() == 2
}

pub struct LoginStartup {
    data_dir: PathBuf,
    operations: Mutex<()>,
}

impl LoginStartup {
    pub fn new(data_dir: PathBuf) -> Self {
        Self {
            data_dir,
            operations: Mutex::new(()),
        }
    }

    pub fn status(&self) -> Result<LoginStartupStatus, AppError> {
        let _guard = self.operations.lock().map_err(io_error)?;
        platform::status().map_err(io_error)
    }

    pub fn set_enabled(&self, enabled: bool) -> Result<LoginStartupStatus, AppError> {
        let _guard = self.operations.lock().map_err(io_error)?;
        platform::set_enabled(enabled).map_err(io_error)?;
        mark_offer_seen(&self.data_dir).map_err(io_error)?;
        platform::status().map_err(io_error)
    }

    pub fn take_offer(&self) -> Result<bool, AppError> {
        let _guard = self.operations.lock().map_err(io_error)?;
        if self
            .data_dir
            .join(OFFER_MARKER)
            .try_exists()
            .map_err(io_error)?
        {
            return Ok(false);
        }
        let status = platform::status().map_err(io_error)?;
        Ok(mark_offer_seen(&self.data_dir).map_err(io_error)?
            && status == LoginStartupStatus::Disabled)
    }
}

pub fn open_settings() -> Result<(), AppError> {
    platform::open_settings().map_err(io_error)
}

fn io_error(e: impl std::fmt::Display) -> AppError {
    AppError::new(ErrorCode::LoginStartupFailed, e.to_string())
}

const OFFER_MARKER: &str = "login-startup-offer-seen";

fn mark_offer_seen(dir: &Path) -> io::Result<bool> {
    fs::create_dir_all(dir)?;
    match OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(dir.join(OFFER_MARKER))
    {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == ErrorKind::AlreadyExists => Ok(false),
        Err(e) => Err(e),
    }
}

#[cfg(unix)]
fn write_entry(path: &Path, bytes: &[u8]) -> io::Result<()> {
    use std::io::Write;
    let dir = path
        .parent()
        .ok_or_else(|| io::Error::other("Missing startup directory"))?;
    fs::create_dir_all(dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.write_all(bytes)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path)?;
    Ok(())
}

#[cfg(unix)]
fn remove_entry(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        res => res,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_the_standalone_login_argument_suppresses_windows() {
        let args = |tail: &[&str]| {
            std::iter::once("aiter")
                .chain(tail.iter().copied())
                .map(String::from)
                .collect::<Vec<_>>()
        };
        assert!(is_background_login(&args(&[LOGIN_ARG])));
        assert!(!is_background_login(&args(&[])));
        assert!(!is_background_login(&args(&[LOGIN_ARG, "--scratch"])));
    }
    #[test]
    fn only_one_window_claims_the_offer_and_it_survives_restart() -> io::Result<()> {
        let dir = tempfile::tempdir()?;
        std::thread::scope(|s| {
            let claims: Vec<_> = (0..8)
                .map(|_| s.spawn(|| mark_offer_seen(dir.path())))
                .collect();
            let accepted = claims
                .into_iter()
                .filter_map(|t| t.join().ok()?.ok())
                .filter(|v| *v)
                .count();
            assert_eq!(accepted, 1);
        });
        assert!(!mark_offer_seen(dir.path())?);
        Ok(())
    }
}
