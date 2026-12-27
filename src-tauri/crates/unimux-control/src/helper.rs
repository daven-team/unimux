//! The process that reads and uses the windows: the same program started with [`HELPER_FLAG`], one line of JSON per message
//! over its own stdin and stdout. No port and no pipe with a name, so nobody else can talk to it. It ends with the app, and
//! the app can end it at any moment: a program that hangs holds nobody up.

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use tokio::sync::{mpsc, oneshot};
use unimux_core::dev_overrides::DevOverrides;
use unimux_exec::LineReader;
use unimux_exec::{ChildHandle, PipedOptions, spawn_piped};

use crate::model::{About, Action, ControlError, Outcome, Target};
use crate::policy::Group;

/// `unimux.exe --control-helper`.
pub const HELPER_FLAG: &str = "--control-helper";
/// A line of the helper: a picture of 1024 pixels is far below it.
const MAX_LINE: usize = 16 * 1024 * 1024;

/// Which programs exist for the control.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Scope {
    #[default]
    All,
    /// Checks beside somebody's work: only these programs, by their full path.
    Only(Vec<PathBuf>),
}

impl Scope {
    /// `MC_CONTROL_ONLY`; a run off the screen (`MC_OFFSCREEN`) without it sees nothing at all.
    pub fn of(overrides: &DevOverrides) -> Self {
        match &overrides.control_only {
            Some(programs) => Self::Only(programs.clone()),
            None if overrides.offscreen => Self::Only(Vec::new()),
            None => Self::All,
        }
    }
}

/// The last numbers given to windows and elements. They go on from one helper to the next: a number the agent got from an
/// earlier one means nothing any more, and never something else.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Numbers {
    pub window: u32,
    pub element: u32,
    /// The fields that may hold a code an agent typed, by what Windows calls them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub codes: Vec<Vec<i32>>,
}

impl Numbers {
    /// With what a later answer says.
    fn follow(&mut self, given: Self) {
        self.window = self.window.max(given.window);
        self.element = self.element.max(given.element);
        let new: Vec<_> = given.codes.into_iter().filter(|code| !self.codes.contains(code)).collect();
        self.codes.extend(new);
    }
}

/// The first line the helper gets.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Start {
    pub scope: Scope,
    /// The process of the app: its windows are never touched.
    pub app: u32,
    pub numbers: Numbers,
}

/// The program an action is about.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    /// What a consent is for.
    pub key: String,
    pub name: String,
    pub group: Group,
    pub is_browser: bool,
    /// Its file, when the name does not say it.
    pub file: Option<String>,
    /// Its folder, when programs are not installed there for everybody.
    pub folder: Option<String>,
    /// The entry of the Start menu, when it has another name than the program.
    pub detail: Option<String>,
    /// The title of its window, for a program that only runs others.
    #[serde(default)]
    pub window: Option<String>,
    /// What would tell it from others is not whole here, so nobody agrees to it.
    #[serde(default)]
    pub is_cut: bool,
    /// The entry of the Start menu does more than to start the program: what the user is asked about it every time.
    #[serde(default)]
    pub starts: Option<Box<Asked>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "do", rename_all = "camelCase")]
pub enum Request {
    Programs,
    /// Which program `target` is; `open` looks among the installed ones too.
    Find {
        target: Target,
        open: bool,
    },
    Act {
        act: Action,
        /// The program the user allowed: the helper compares it with the real one right before it acts.
        key: String,
        /// What the user agreed to ([`Asked::digest`]).
        agreed: Option<String>,
        color: Option<u32>,
        /// Texts that a picture must not show.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        typed: Vec<String>,
    },
    /// The control is over: the frame goes.
    Rest,
}

/// What the question before an act is about.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Asks {
    /// A press, or a text, that does something final.
    Press,
    /// A text somebody wrote would be written anew.
    Rewrite,
    /// An entry of the Start menu.
    Start,
}

/// What the user is asked before an act.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Asked {
    /// The name of the element as it is drawn.
    pub button: String,
    pub about: About,
    pub asks: Asks,
    /// The element and everything around it. The act goes only while it is the same.
    pub digest: String,
}

/// A running program, for the list of the agent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub key: String,
    pub name: String,
    pub group: Group,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase")]
pub enum Reply {
    Programs {
        rows: Vec<Row>,
    },
    Found(Found),
    /// Nothing happened yet: this press sends, pays or deletes something, or a text would replace one somebody wrote, so the
    /// user is asked first.
    Final(Box<Asked>),
    Done(Outcome),
    Rested,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Incoming {
    Start(Start),
    Ask { id: u64, request: Request },
    Cancel { id: u64 },
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Outgoing {
    Answer { id: u64, answer: Result<Reply, ControlError>, numbers: Numbers },
}

/// Whether this process was started as the helper.
pub fn helper_arg() -> bool {
    std::env::args_os().nth(1).is_some_and(|arg| arg == HELPER_FLAG)
}

/// Runs the helper until its stdin ends; the exit code.
pub fn run_helper() -> i32 {
    #[cfg(windows)]
    {
        crate::win::server::run()
    }
    #[cfg(not(windows))]
    {
        1
    }
}

type Waiting = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Reply, ControlError>>>>>;

/// A running helper, seen from the app.
pub(crate) struct Link {
    lines: mpsc::UnboundedSender<Incoming>,
    waiting: Waiting,
    child: Mutex<ChildHandle>,
    next: AtomicU64,
    is_dead: Arc<AtomicBool>,
}

/// A call nobody waits for any more is cancelled in the helper too: it does nothing it has not begun.
struct Call<'a> {
    link: &'a Link,
    id: u64,
}

impl Drop for Call<'_> {
    fn drop(&mut self) {
        if self.link.waiting.lock().remove(&self.id).is_some() {
            let _ = self.link.lines.send(Incoming::Cancel { id: self.id });
        }
    }
}

impl Link {
    /// Starts the helper. Inside of a tokio runtime.
    pub fn start(
        program: &std::path::Path,
        args: &[OsString],
        start: Start,
        numbers: Arc<Mutex<Numbers>>,
    ) -> Result<Self, ControlError> {
        let program = unimux_exec::Program::Args { program: program.to_path_buf(), args: args.to_vec() };
        let options = PipedOptions { stderr_ring_bytes: 4096, ..PipedOptions::default() };
        let (mut stdin, stdout, child) = spawn_piped(&program, &options).map_err(|_| ControlError::Failed)?.split();
        let (lines, mut to_write) = mpsc::unbounded_channel::<Incoming>();
        let (waiting, is_dead) = (Waiting::default(), Arc::new(AtomicBool::new(false)));
        let _ = lines.send(Incoming::Start(start));
        tokio::spawn(async move {
            while let Some(message) = to_write.recv().await {
                let Ok(mut line) = serde_json::to_vec(&message) else { continue };
                line.push(b'\n');
                if stdin.write_all(&line).await.is_err() || stdin.flush().await.is_err() {
                    break;
                }
            }
        });
        let (answers, dead) = (waiting.clone(), is_dead.clone());
        tokio::spawn(async move {
            let mut reader = LineReader::new(stdout, MAX_LINE);
            while let Some(Ok(line)) = reader.next_line().await {
                let Ok(Outgoing::Answer { id, answer, numbers: given }) = serde_json::from_str(&line) else { continue };
                {
                    // Before the answer goes on: whoever reads it may need the next helper.
                    numbers.lock().follow(given);
                }
                if let Some(answer_to) = answers.lock().remove(&id) {
                    let _ = answer_to.send(answer);
                }
            }
            // Dropped senders tell everybody who waits.
            let mut answers = answers.lock();
            dead.store(true, Ordering::Release);
            answers.clear();
        });
        Ok(Self { lines, waiting, child: Mutex::new(child), next: AtomicU64::new(1), is_dead })
    }

    pub fn is_dead(&self) -> bool {
        self.is_dead.load(Ordering::Acquire)
    }

    /// Whether somebody waits for an answer.
    pub fn is_busy(&self) -> bool {
        !self.waiting.lock().is_empty()
    }

    /// Ends the process at once, whatever it is doing.
    pub fn kill(&self) {
        self.child.lock().kill_tree();
        let mut waiting = self.waiting.lock();
        self.is_dead.store(true, Ordering::Release);
        waiting.clear();
    }

    /// One answer. [`ControlError::Failed`] when the helper broke or was ended; None when it took longer than `limit`.
    /// Dropped, it cancels the request.
    pub async fn call(&self, request: Request, limit: Duration) -> Option<Result<Reply, ControlError>> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (answer_to, answer) = oneshot::channel();
        {
            let mut waiting = self.waiting.lock();
            if self.is_dead() {
                return Some(Err(ControlError::Failed));
            }
            waiting.insert(id, answer_to);
        }
        let _call = Call { link: self, id };
        if self.lines.send(Incoming::Ask { id, request }).is_err() {
            return Some(Err(ControlError::Failed));
        }
        match tokio::time::timeout(limit, answer).await {
            Ok(Ok(answer)) => Some(answer),
            Ok(Err(_)) => Some(Err(ControlError::Failed)),
            Err(_) => None,
        }
    }

    /// The frame goes, nobody waits for it.
    pub fn rest(&self) {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let _ = self.lines.send(Incoming::Ask { id, request: Request::Rest });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_run_beside_somebodys_work_sees_only_its_own_program() {
        let of = |control_only: Option<Vec<PathBuf>>, offscreen| {
            Scope::of(&DevOverrides { control_only, offscreen, ..DevOverrides::default() })
        };
        let program = vec![PathBuf::from("C:/t/Test.exe")];
        assert_eq!(of(None, false), Scope::All);
        assert_eq!(of(None, true), Scope::Only(Vec::new()));
        assert_eq!(of(Some(program.clone()), false), Scope::Only(program.clone()));
        assert_eq!(of(Some(program.clone()), true), Scope::Only(program));
    }

    #[test]
    fn the_next_helper_knows_what_the_last_one_gave() {
        let of =
            |window, element, codes: &[i32]| Numbers { window, element, codes: codes.iter().map(|code| vec![*code]).collect() };
        let mut numbers = of(2, 7, &[1]);
        numbers.follow(of(1, 9, &[1, 2]));
        numbers.follow(of(0, 0, &[]));
        assert_eq!(numbers, of(2, 9, &[1, 2]));
    }

    #[test]
    fn messages_survive_the_way() {
        let act = Request::Act {
            act: Action::Type { window: 1, element: 2, text: "zażółć\n\"x\"".into(), replace: true },
            key: "k".into(),
            agreed: None,
            color: Some(1),
            typed: vec!["493817".into()],
        };
        let line = serde_json::to_string(&Incoming::Ask { id: 7, request: act.clone() }).unwrap();
        assert!(!line.contains('\n'));
        assert!(matches!(serde_json::from_str(&line).unwrap(), Incoming::Ask { id: 7, request } if request == act));
        let error = ControlError::Barred { program: "KeePass".into(), why: crate::model::Barred::Passwords };
        let line =
            serde_json::to_string(&Outgoing::Answer { id: 1, answer: Err(error.clone()), numbers: Numbers::default() }).unwrap();
        assert!(matches!(serde_json::from_str(&line).unwrap(), Outgoing::Answer { answer: Err(e), .. } if e == error));
        let about = About {
            window: "Poczta".into(),
            question: vec!["Wysłać bez tematu?".into()],
            hint: Some("Ctrl+Enter".into()),
            row: None,
            why: crate::model::Why::Text("Wysłać bez tematu?".into()),
            typed: None,
            lost: None,
            turns_on: None,
            is_cut: false,
            is_unsure: true,
            may_be_secret: false,
        };
        let asked = Asked { button: "Wyślij".into(), about, asks: Asks::Press, digest: "0a".into() };
        let done = Reply::Final(Box::new(asked));
        let line =
            serde_json::to_string(&Outgoing::Answer { id: 1, answer: Ok(done.clone()), numbers: Numbers::default() }).unwrap();
        assert!(matches!(serde_json::from_str(&line).unwrap(), Outgoing::Answer { answer: Ok(r), .. } if r == done));
    }
}
