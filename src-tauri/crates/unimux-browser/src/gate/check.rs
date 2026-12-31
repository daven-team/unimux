//! The proof that the browser really goes through the gate (rule G7): a page that only the gate has, on a name that nobody else
//! knows, tries the ways out of a page. All of them have to come by here, and none may reach a port of this computer directly.
//! Flags of a policy, other software or a changed browser would show here, before any page of the internet opens.

use std::net::Ipv4Addr;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::time::Duration;

use parking_lot::Mutex;
use tokio::net::{TcpListener, UdpSocket};
use tokio::sync::oneshot;
use tokio::task::JoinSet;

/// Ends in `.invalid`, which no name server ever knows.
pub const HOST: &str = "unimux-gate.invalid";
/// How long the page may take for all of it.
const PATIENCE: Duration = Duration::from_secs(15);

/// So many other numbers are tried for the probes.
const TRIES: u32 = 50;

const PAGE: &str = include_str!("check.html");

/// What came by the gate.
#[derive(Default)]
struct Seen {
    encrypted: bool,
    socket: bool,
}

/// The check that runs now, as the gate sees it.
pub struct Running {
    nonce: String,
    probe: u16,
    seen: Mutex<Seen>,
    done: Mutex<Option<oneshot::Sender<bool>>>,
    /// Something reached the probe without the gate.
    is_direct: Arc<AtomicBool>,
}

/// The check for the one who opens the page.
pub struct Check {
    pub url: String,
    done: oneshot::Receiver<bool>,
    _probes: JoinSet<()>,
}

/// What the gate says to a request for [`HOST`].
pub enum Answer {
    Page(String),
    Nothing,
}

/// One number for both. Windows keeps whole rows of numbers for itself, and other programs have some for UDP only: after a miss the
/// next one is far away.
async fn probes() -> std::io::Result<(TcpListener, UdpSocket)> {
    let mut port = 0;
    let mut tries = 0;
    loop {
        let both = async {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await?;
            let udp = UdpSocket::bind(listener.local_addr()?).await?;
            Ok((listener, udp))
        };
        match both.await {
            Err(_) if tries < TRIES => tries += 1,
            done => return done,
        }
        let mut random = [0; 2];
        getrandom::fill(&mut random).map_err(|_| std::io::ErrorKind::Other)?;
        // The upper quarter, where the system takes its own from.
        port = u16::from_le_bytes(random) | 0xC000;
    }
}

pub async fn begin() -> std::io::Result<(Arc<Running>, Check)> {
    let (listener, udp) = probes().await?;
    let probe = listener.local_addr()?.port();
    let is_direct = Arc::new(AtomicBool::new(false));
    let mut probes = JoinSet::new();
    let seen = is_direct.clone();
    probes.spawn(async move {
        while listener.accept().await.is_ok() {
            seen.store(true, SeqCst);
        }
    });
    let seen = is_direct.clone();
    probes.spawn(async move {
        let mut packet = [0; 64];
        // An error is an answer to something that was sent, and this one sends nothing.
        while udp.recv_from(&mut packet).await.is_ok() {
            seen.store(true, SeqCst);
        }
    });
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|_| std::io::ErrorKind::Other)?;
    let nonce: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
    let (tell, done) = oneshot::channel();
    let url = format!("http://{HOST}/{nonce}");
    let running = Running { nonce, probe, seen: Mutex::default(), done: Mutex::new(Some(tell)), is_direct };
    Ok((Arc::new(running), Check { url, done, _probes: probes }))
}

impl Check {
    /// Whether everything went through the gate. The page has to be open by then, or open soon.
    pub async fn passed(self) -> bool {
        matches!(tokio::time::timeout(PATIENCE, self.done).await, Ok(Ok(true)))
    }
}

impl Running {
    pub fn tunnel(&self, port: u16) {
        match port {
            443 => self.seen.lock().encrypted = true,
            80 => self.seen.lock().socket = true,
            _ => {}
        }
    }

    /// `path` with its query.
    pub fn request(&self, path: &str) -> Answer {
        let Some(rest) = path.strip_prefix('/').and_then(|path| path.strip_prefix(&self.nonce)) else { return Answer::Nothing };
        match rest {
            "" => Answer::Page(PAGE.replace("NONCE", &self.nonce).replace("PROBE", &self.probe.to_string())),
            _ => {
                if let Some(candidates) = rest.strip_prefix("/done?candidates=")
                    && let Some(done) = self.done.lock().take()
                {
                    let seen = self.seen.lock();
                    let is_direct = self.is_direct.load(SeqCst);
                    _ = done.send(candidates == "0" && seen.encrypted && seen.socket && !is_direct);
                }
                Answer::Nothing
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_check_begins_whatever_other_programs_have() {
        // Without another try up to one of ten did not.
        for _ in 0..2000 {
            begin().await.unwrap();
        }
    }
}
