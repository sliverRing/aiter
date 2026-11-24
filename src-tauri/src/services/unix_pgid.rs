use std::thread;
use std::time::{Duration, Instant};

#[allow(unsafe_code)]
fn send_signal_to_pgid(pgid: libc::pid_t, sig: libc::c_int) -> i32 {
    // SAFETY: `killpg` is invoked with a validated positive process group ID and standard POSIX signal.
    unsafe { libc::killpg(pgid, sig) }
}

pub fn terminate_process_group(pid: u32) {
    let Ok(group_id) = libc::pid_t::try_from(pid) else {
        return;
    };
    if group_id <= 0 {
        return;
    }

    // First send SIGHUP + SIGTERM so interactive shells & child CLIs can clean up.
    let _ = send_signal_to_pgid(group_id, libc::SIGHUP);
    if send_signal_to_pgid(group_id, libc::SIGTERM) != 0 {
        return;
    }

    let deadline = Instant::now() + Duration::from_millis(1500);
    while Instant::now() < deadline {
        thread::sleep(Duration::from_millis(50));
        if send_signal_to_pgid(group_id, 0) != 0 {
            return;
        }
    }

    let _ = send_signal_to_pgid(group_id, libc::SIGKILL);
}
