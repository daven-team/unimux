//! Updates of the provider CLIs: which way a provider is updated, when its running sessions stand in the way, and the queue
//! of "update all" (one provider at a time in the install terminal). Nothing here starts by itself.

use std::collections::VecDeque;
use std::path::Path;

use futures::future::BoxFuture;
use parking_lot::Mutex;
use unimux_agents::cli::status::{InstallMethod, Os};
use unimux_agents::install::manager::StartError;

/// The providers that wait for their update, and the one that runs.
#[derive(Debug, Default)]
pub(super) struct UpdateQueue {
    waiting: VecDeque<String>,
    running: Option<String>,
}

impl UpdateQueue {
    pub(super) fn new(ids: Vec<String>) -> Self {
        Self { waiting: ids.into(), running: None }
    }

    /// The next provider to update; None while one runs or when none waits.
    pub(super) fn next(&mut self) -> Option<String> {
        if self.running.is_none() {
            self.running = self.waiting.pop_front();
            return self.running.clone();
        }
        None
    }

    /// The update of `id` ended, one way or another.
    pub(super) fn on_done(&mut self, id: &str) {
        if self.runs(id) {
            self.running = None;
        }
    }

    pub(super) fn is_empty(&self) -> bool {
        self.waiting.is_empty() && self.running.is_none()
    }

    fn runs(&self, id: &str) -> bool {
        self.running.as_deref() == Some(id)
    }

    /// Adds the providers that are not in the queue yet.
    fn add(&mut self, ids: &[String]) {
        for id in ids {
            if !self.runs(id) && !self.waiting.contains(id) {
                self.waiting.push_back(id.clone());
            }
        }
    }
}

/// The queue of the app and whether a task works on it.
#[derive(Debug, Default)]
pub(super) struct Updates {
    queue: UpdateQueue,
    working: bool,
}

impl Updates {
    /// Queues the providers; true when the caller has to start [`run_queue`].
    pub(super) fn add(&mut self, ids: &[String]) -> bool {
        self.queue.add(ids);
        !self.queue.is_empty() && !std::mem::replace(&mut self.working, true)
    }

    /// Forgets every provider that waits, and a running one that waits for its turn in the install terminal.
    pub(super) fn clear(&mut self) {
        self.queue = UpdateQueue::new(Vec::new());
    }
}

/// Works through the queue: `start` starts the update of a provider, `idle` resolves once no install runs. A provider whose
/// update cannot start is skipped; one that meets another install (the user's) waits for it.
pub(super) async fn run_queue(
    updates: &Mutex<Updates>,
    start: impl Fn(String) -> BoxFuture<'static, Result<(), StartError>>,
    idle: impl Fn() -> BoxFuture<'static, ()>,
) {
    loop {
        let id = {
            let mut updates = updates.lock();
            let Some(id) = updates.queue.next() else {
                updates.working = false;
                return;
            };
            id
        };
        while updates.lock().queue.runs(&id) {
            match start(id.clone()).await {
                Ok(()) => {
                    idle().await;
                    break;
                }
                Err(StartError::Busy) => idle().await,
                Err(e) => {
                    eprintln!("provider updates: {id} skipped: {}", e.as_str());
                    break;
                }
            }
        }
        updates.lock().queue.on_done(&id);
    }
}

/// Windows cannot replace an `.exe` that runs, so its sessions have to be stopped first. npm replaces scripts, not the exe.
pub(super) fn must_stop_sessions(os: Os, binary: &str, method: InstallMethod, running: usize) -> bool {
    os.is_windows() && running > 0 && method != InstallMethod::Npm && binary.to_ascii_lowercase().ends_with(".exe")
}

/// The package manager a binary belongs to, when its path (links resolved) says so.
fn owner_of(binary: &str) -> Option<InstallMethod> {
    let resolved = std::fs::canonicalize(binary).unwrap_or_else(|_| Path::new(binary).to_path_buf());
    let path = resolved.to_string_lossy().to_lowercase().replace('\\', "/");
    let has = |part: &str| path.contains(part);
    // Homebrew first: its formulas of npm packages have a node_modules folder too.
    if has("/cellar/") || has("/caskroom/") {
        Some(InstallMethod::Brew)
    } else if has("/node_modules/") || has("/appdata/roaming/npm/") {
        Some(InstallMethod::Npm)
    } else if has("/winget/") {
        Some(InstallMethod::Winget)
    } else if has("/scoop/") {
        Some(InstallMethod::Scoop)
    } else {
        None
    }
}

/// The install method that updates `binary`: the one it came from when it works here (another one would put a second copy
/// next to it), else the first.
pub(super) fn update_method(methods: &[InstallMethod], binary: &str) -> Option<InstallMethod> {
    owner_of(binary).filter(|m| methods.contains(m)).or_else(|| methods.first().copied())
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use futures::FutureExt;

    use super::*;

    #[test]
    fn update_all_runs_one_provider_at_a_time_in_order() {
        let mut q = UpdateQueue::new(vec!["gemini".into(), "qwen".into()]);
        assert_eq!(q.next().as_deref(), Some("gemini"));
        assert_eq!(q.next(), None, "nothing starts while gemini runs");
        q.on_done("gemini");
        assert_eq!(q.next().as_deref(), Some("qwen"));
        q.on_done("qwen");
        assert!(q.is_empty());
    }

    #[test]
    fn windows_exe_with_running_sessions_must_be_stopped_first() {
        assert!(must_stop_sessions(Os::Windows, "C:\\x\\opencode.exe", InstallMethod::Script, 2));
        assert!(!must_stop_sessions(Os::Windows, "C:\\x\\opencode.exe", InstallMethod::Npm, 2));
        assert!(!must_stop_sessions(Os::Mac, "/x/opencode", InstallMethod::Script, 2));
        assert!(!must_stop_sessions(Os::Windows, "C:\\x\\opencode.exe", InstallMethod::Script, 0));
        assert!(!must_stop_sessions(Os::Windows, "C:\\x\\opencode.cmd", InstallMethod::Script, 2));
    }

    #[test]
    fn an_update_uses_the_method_the_program_came_from() {
        use InstallMethod::*;
        let all = [Native, Winget, Brew, Npm];
        assert_eq!(update_method(&all, "C:\\Users\\a\\.local\\bin\\claude.exe"), Some(Native));
        assert_eq!(update_method(&all, "C:\\Users\\a\\AppData\\Roaming\\npm\\claude.cmd"), Some(Npm));
        assert_eq!(update_method(&all, "C:\\Users\\a\\AppData\\Local\\Microsoft\\WinGet\\Links\\claude.exe"), Some(Winget));
        assert_eq!(update_method(&all, "/opt/homebrew/Cellar/x/1/libexec/lib/node_modules/x/cli.js"), Some(Brew));
        assert_eq!(update_method(&all, "/usr/local/lib/node_modules/x/cli.js"), Some(Npm));
        assert_eq!(update_method(&[Native], "/usr/local/lib/node_modules/x/cli.js"), Some(Native), "npm is gone");
        assert_eq!(update_method(&[], "/x/y"), None);
    }

    type Log = Arc<Mutex<Vec<String>>>;

    /// Runs the queue with scripted answers of `start`; the log has the starts and the waits.
    async fn run(
        updates: &Mutex<Updates>,
        answers: Vec<Result<(), StartError>>,
        on_idle: impl Fn(usize) + Send + Sync,
    ) -> Vec<String> {
        let log: Log = Arc::default();
        let answers = Mutex::new(VecDeque::from(answers));
        let waits = Mutex::new(0);
        let (l, i) = (log.clone(), log.clone());
        let start = move |id: String| {
            l.lock().push(id);
            let answer = answers.lock().pop_front().unwrap_or(Ok(()));
            async move { answer }.boxed()
        };
        let idle = move || {
            i.lock().push("idle".into());
            let mut waits = waits.lock();
            *waits += 1;
            on_idle(*waits);
            async {}.boxed()
        };
        run_queue(updates, start, idle).await;
        Arc::try_unwrap(log).map_or_else(|l| l.lock().clone(), Mutex::into_inner)
    }

    #[tokio::test]
    async fn the_queue_waits_for_other_installs_and_skips_what_cannot_start() {
        let updates = Mutex::new(Updates::default());
        let ids = ["gemini", "qwen", "cline"].map(String::from);
        assert!(updates.lock().add(&ids));
        assert!(!updates.lock().add(&ids), "one task works on the queue");
        let log = run(&updates, vec![Err(StartError::Busy), Ok(()), Err(StartError::Running), Ok(())], |_| ()).await;
        assert_eq!(log, ["gemini", "idle", "gemini", "idle", "qwen", "cline", "idle"]);
        assert!(updates.lock().add(&ids[..1]), "the next click needs a new task");
    }

    #[tokio::test]
    async fn a_cleared_queue_starts_nothing_more() {
        let updates = Arc::new(Mutex::new(Updates::default()));
        updates.lock().add(&["gemini", "qwen"].map(String::from));
        let u = updates.clone();
        let log = run(&updates, vec![Err(StartError::Busy)], move |_| u.lock().clear()).await;
        assert_eq!(log, ["gemini", "idle"]);
    }
}
