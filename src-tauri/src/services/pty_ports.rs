// A pipeline owns its response channel. Workers never retain a PTY or emit events.
use std::sync::{mpsc, Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::oneshot;

const RECHECK_INTERVAL: Duration = Duration::from_secs(5);
const PROBE_TIMEOUT: Duration = Duration::from_millis(60);
const RESULT_POLL: Duration = Duration::from_millis(100);

struct Job {
    ports: Vec<u16>,
    reply: oneshot::Sender<Vec<u16>>,
}

impl Job {
    fn run(self, alive: impl Fn(u16) -> bool) {
        let mut dead = Vec::new();
        for port in self.ports {
            if self.reply.is_closed() {
                return;
            }
            if !alive(port) {
                dead.push(port);
            }
        }
        let _ = self.reply.send(dead);
    }
}

fn local_port_alive(port: u16) -> bool {
    use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream};
    [
        SocketAddr::from((Ipv4Addr::LOCALHOST, port)),
        SocketAddr::from((Ipv6Addr::LOCALHOST, port)),
    ]
    .iter()
    .any(|addr| TcpStream::connect_timeout(addr, PROBE_TIMEOUT).is_ok())
}

static JOBS: LazyLock<mpsc::SyncSender<Job>> = LazyLock::new(|| {
    let (tx, rx) = mpsc::sync_channel::<Job>(32);
    let shared = Arc::new(Mutex::new(rx));
    for _ in 0..4 {
        let queue = Arc::clone(&shared);
        let _ = std::thread::Builder::new()
            .name("pty-port-check".into())
            .spawn(move || loop {
                let Some(job) = queue.lock().ok().and_then(|rx| rx.recv().ok()) else {
                    break;
                };
                job.run(local_port_alive);
            });
    }
    tx
});

struct Pending {
    candidates: Vec<u16>,
    reply: oneshot::Receiver<Vec<u16>>,
}

pub(super) struct PortChecks {
    next: Instant,
    pending: Option<Pending>,
}

impl Default for PortChecks {
    fn default() -> Self {
        Self {
            next: Instant::now() + RECHECK_INTERVAL,
            pending: None,
        }
    }
}

impl PortChecks {
    pub(super) fn observed(&mut self, ports: &[u16]) {
        if let Some(job) = &mut self.pending {
            // Even a previously seen number can belong to a restarted server.
            job.candidates.retain(|p| !ports.contains(p));
        }
    }

    pub(super) fn wait(&self) -> Duration {
        if self.pending.is_some() {
            RESULT_POLL
        } else {
            self.next.saturating_duration_since(Instant::now())
        }
    }

    fn schedule(&mut self, ports: Vec<u16>, jobs: &mpsc::SyncSender<Job>) {
        let (reply, rx) = oneshot::channel();
        if jobs
            .try_send(Job {
                ports: ports.clone(),
                reply,
            })
            .is_ok()
        {
            self.pending = Some(Pending {
                candidates: ports,
                reply: rx,
            });
        } else {
            // Overload defers best-effort checks, never the terminal reader.
            self.next = Instant::now() + Duration::from_secs(1);
        }
    }

    pub(super) fn tick(&mut self, target: &Mutex<Vec<u16>>) -> Option<Vec<u16>> {
        if let Some(job) = &mut self.pending {
            let dead = match job.reply.try_recv() {
                Ok(dead) => dead,
                Err(oneshot::error::TryRecvError::Empty) => return None,
                Err(oneshot::error::TryRecvError::Closed) => Vec::new(),
            };
            self.next = Instant::now() + RECHECK_INTERVAL;
            let candidates = self.pending.take()?.candidates;
            if dead.is_empty() {
                return None;
            }
            let mut ports = target.lock().ok()?;
            let before = ports.len();
            ports.retain(|p| !dead.contains(p) || !candidates.contains(p));
            return (ports.len() != before).then(|| ports.clone());
        }
        if Instant::now() >= self.next {
            let ports = super::snapshot_ports(target);
            if ports.is_empty() {
                self.next = Instant::now() + RECHECK_INTERVAL;
            } else {
                self.schedule(ports, &JOBS);
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::super::{
        maybe_recheck_ports, merge_ports, process_batch, OutputLoopState, PtyEventSink,
        PtyOutputSink, PtyStreamState,
    };
    use super::*;
    use crate::contracts::{PaneStatus, PtyExitEvent, PtyOscCwdEvent, PtyStatusEvent};

    struct Sink(mpsc::Sender<Vec<u8>>);
    impl PtyOutputSink for Sink {
        fn send(&self, data: Vec<u8>) -> bool {
            self.0.send(data).is_ok()
        }
    }
    impl PtyEventSink for Sink {
        fn on_status(&self, _: PtyStatusEvent) {}
        fn on_osc_cwd(&self, _: PtyOscCwdEvent) {}
        fn on_exit(&self, _: PtyExitEvent) {}
    }

    #[test]
    fn stalled_probe_allows_output_and_cannot_erase_new_or_rediscovered_ports(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let timeout = Duration::from_secs(2);
        let stream = Arc::new(PtyStreamState::new());
        let ports = &stream.detected_ports;
        let initial = merge_ports(ports, &[3000, 3001, 3002]);
        let (out, rx) = mpsc::channel();
        let sink = Arc::new(Sink(out));
        let events: Arc<dyn PtyEventSink> = sink.clone();
        let output: Arc<dyn PtyOutputSink> = sink;
        let mut state = OutputLoopState {
            pty_id: "test",
            stream_state: &stream,
            parser: crate::services::ansi::TerminalStreamParser::default(),
            triggers: &[],
            output_sink: &output,
            event_sink: &events,
            last_state: PaneStatus::Running,
            last_cwd: None,
            last_trigger_at: None,
            seen_structured_protocol: false,
            port_checks: PortChecks::default(),
        };
        let (jobs, queue) = mpsc::sync_channel(1);
        state.port_checks.schedule(initial, &jobs);
        let job = queue.recv_timeout(timeout)?;
        let (started, ready) = mpsc::channel();
        let (release, gate) = mpsc::channel();
        let worker = std::thread::spawn(move || {
            job.run(|port| {
                if port == 3000 {
                    let _ = started.send(());
                    assert!(gate.recv_timeout(timeout).is_ok());
                }
                port == 3002
            });
        });
        ready.recv_timeout(timeout)?;
        maybe_recheck_ports(&mut state);
        let batch = b"http://localhost:3001/ http://localhost:4000/\r\n".to_vec();
        assert!(process_batch(&mut state, batch.clone()).sink_alive);
        assert_eq!(rx.recv_timeout(timeout)?, batch);
        release.send(())?;
        worker.join().map_err(|_| "probe failed")?;
        assert_eq!(state.port_checks.tick(ports), Some(vec![3001, 3002, 4000]));
        assert_eq!(state.port_checks.tick(ports), None);
        Ok(())
    }

    #[test]
    fn pipeline_exit_cancels_queued_probe_and_full_queue_defers_checks(
    ) -> Result<(), mpsc::RecvError> {
        let (tx, rx) = mpsc::sync_channel(1);
        let mut checks = PortChecks::default();
        checks.schedule(vec![3000], &tx);
        let mut other = PortChecks::default();
        other.schedule(vec![3000], &tx);
        assert!(other.pending.is_none());
        assert!(!other.wait().is_zero());
        drop(checks);
        let job = rx.recv()?;
        assert!(job.reply.is_closed());
        job.run(|_| unreachable!("closed PTY should not be probed"));
        Ok(())
    }
}
