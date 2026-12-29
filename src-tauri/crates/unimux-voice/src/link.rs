//! A running `unimux-voice`, seen from the app.

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use parking_lot::Mutex;
use tokio::io::AsyncWriteExt as _;
use tokio::sync::{mpsc, oneshot};
use unimux_exec::{ChildHandle, PipedOptions, Program, clean_process_env, spawn_piped};

use crate::Fault;
use crate::wire::{self, Answer, Ask, Asked, Told};

/// Why no answer came.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Broken {
    /// The program ended.
    Dead,
    /// It took too long, and was ended.
    Slow,
}

type Reply = (Told, Vec<i16>);
type Waiting = Arc<Mutex<HashMap<u64, oneshot::Sender<Reply>>>>;

pub(crate) struct Link {
    /// Every start has its own: a session knows in which of them it is open.
    pub number: u64,
    frames: mpsc::UnboundedSender<Vec<u8>>,
    waiting: Waiting,
    child: Mutex<ChildHandle>,
    next: AtomicU64,
    is_dead: Arc<AtomicBool>,
}

/// What the program needs of our environment to run. Nothing else goes there: it may hold keys and tokens.
fn is_needed(name: &str) -> bool {
    const NEEDED: [&str; 9] =
        ["SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "TEMP", "TMP", "TMPDIR", "NUMBER_OF_PROCESSORS", "HOME", "LANG"];
    NEEDED.iter().any(|needed| needed.eq_ignore_ascii_case(name))
}

impl Link {
    /// Inside of a tokio runtime.
    pub fn start(number: u64, program: &Path, args: &[OsString]) -> Result<Self, Fault> {
        let options = PipedOptions {
            // The folder of the program, or it would hold on to whatever folder unimux was started in.
            cwd: program.parent().map(Path::to_path_buf),
            unset_env: clean_process_env().into_keys().filter(|name| !is_needed(&name.to_string_lossy())).collect(),
            // The engine writes notes there: read, so that it never waits, and thrown away.
            stderr_ring_bytes: 1024,
            ..PipedOptions::default()
        };
        let program = Program::Args { program: program.to_path_buf(), args: args.to_vec() };
        let (mut stdin, mut stdout, child) = spawn_piped(&program, &options).map_err(|_| Fault::Engine)?.split();
        let (frames, mut to_write) = mpsc::unbounded_channel::<Vec<u8>>();
        let (waiting, is_dead) = (Waiting::default(), Arc::new(AtomicBool::new(false)));
        tokio::spawn(async move {
            while let Some(frame) = to_write.recv().await {
                if stdin.write_all(&frame).await.is_err() || stdin.flush().await.is_err() {
                    break;
                }
            }
        });
        let (answers, dead) = (waiting.clone(), is_dead.clone());
        tokio::spawn(async move {
            while let Ok((Answer { id, told }, samples)) = wire::next(&mut stdout).await {
                if let Some(answer_to) = answers.lock().remove(&id) {
                    let _ = answer_to.send((told, samples));
                }
            }
            // Dropped senders tell everybody who waits.
            let mut answers = answers.lock();
            dead.store(true, Ordering::Release);
            answers.clear();
        });
        Ok(Self { number, frames, waiting, child: Mutex::new(child), next: AtomicU64::new(1), is_dead })
    }

    pub fn is_dead(&self) -> bool {
        self.is_dead.load(Ordering::Acquire)
    }

    /// Ends the program at once, whatever it does.
    pub fn kill(&self) {
        self.child.lock().kill_tree();
        let mut waiting = self.waiting.lock();
        self.is_dead.store(true, Ordering::Release);
        waiting.clear();
    }

    /// Nobody waits for it.
    pub fn tell(&self, ask: Ask) {
        let _ = self.frames.send(wire::frame(&Asked { id: 0, ask }, &[]));
    }

    pub async fn call(&self, ask: Ask, samples: &[i16], limit: Duration) -> Result<Reply, Broken> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (answer_to, answer) = oneshot::channel();
        {
            let mut waiting = self.waiting.lock();
            if self.is_dead() {
                return Err(Broken::Dead);
            }
            waiting.insert(id, answer_to);
        }
        /// A call nobody waits for any more leaves nothing behind.
        struct Call<'a>(&'a Link, u64);
        impl Drop for Call<'_> {
            fn drop(&mut self) {
                self.0.waiting.lock().remove(&self.1);
            }
        }
        let _call = Call(self, id);
        if self.frames.send(wire::frame(&Asked { id, ask }, samples)).is_err() {
            return Err(Broken::Dead);
        }
        match tokio::time::timeout(limit, answer).await {
            Ok(Ok(reply)) => Ok(reply),
            Ok(Err(_)) => Err(Broken::Dead),
            Err(_) => {
                self.kill();
                Err(Broken::Slow)
            }
        }
    }

    #[cfg(test)]
    pub fn pid(&self) -> u32 {
        self.child.lock().pid()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_secret_of_ours_goes_to_the_helper() {
        for name in ["PATH", "ANTHROPIC_API_KEY", "GITHUB_TOKEN", "MC_DATA_DIR", "USERPROFILE", "HTTPS_PROXY", "SSH_AUTH_SOCK"] {
            assert!(!is_needed(name), "{name}");
        }
        assert!(is_needed("SystemRoot") && is_needed("Temp"));
    }
}
