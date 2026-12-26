//! The Dock badge (port of src/shared/taskbarState.ts and src/main/taskbar.ts): on macOS the number of agents waiting for
//! the user; nothing on Windows since 1.1.2 (the taskbar overlay was dropped, the progress bar in 1.1.0). Statuses only mark
//! the view dirty, one debounced pass (200 ms) computes it, and the OS is called only when what it shows changes.
//! The statuses arrive through `cell:runtime` (W7 feeds them); this module owns the counting and the debounce.
//! 1.3.0: other sources (Agent mode's chat threads) add their own needs-you counts ([`Taskbar::set_extra_attention`]),
//! and the same pass sets the main window's title (`unimux (N)`, [`taskbar_title`]) on every platform.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Weak};

use parking_lot::Mutex;

use unimux_core::time::now_ms;

use crate::timers::{Scheduler, TimerId};

/// Statuses flip in bursts (a turn end, a grid start): the badge follows them once per this window.
pub const TASKBAR_DEBOUNCE_MS: u64 = 200;

const STATUSES: [&str; 4] = ["idle", "working", "waiting", "exited"];
const REASONS: [&str; 3] = ["done", "attention", "error"];

pub fn is_cell_status(value: &str) -> bool {
    STATUSES.contains(&value)
}
pub fn is_status_reason(value: &str) -> bool {
    REASONS.contains(&value)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CellRuntime {
    pub status: String,
    pub reason: Option<String>,
}

impl CellRuntime {
    pub fn new(status: &str, reason: Option<&str>) -> Self {
        Self { status: status.to_string(), reason: reason.map(str::to_string) }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskbarCell {
    pub id: String,
    pub muted: bool,
    pub agent: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct TaskbarCounts {
    /// Agent cells that need the user (a permission, a question, an input request), muted cells left out.
    pub attention: u32,
    /// Agent cells working right now.
    pub working: u32,
}

/// `taskbarCounts`: only running agent cells count; a muted cell still counts as working, it only never asks for you.
pub fn taskbar_counts(cells: &[TaskbarCell], runtime: &HashMap<String, CellRuntime>, alive: &HashSet<String>) -> TaskbarCounts {
    let mut counts = TaskbarCounts::default();
    for cell in cells {
        if !cell.agent || !alive.contains(&cell.id) {
            continue;
        }
        let Some(r) = runtime.get(&cell.id) else { continue };
        if r.status == "working" {
            counts.working += 1;
        } else if is_asking(Some(r)) && !cell.muted {
            counts.attention += 1;
        }
    }
    counts
}

fn is_asking(runtime: Option<&CellRuntime>) -> bool {
    runtime.is_some_and(|r| r.status == "waiting" && r.reason.as_deref() == Some("attention"))
}

/// The agent cells that count as `attention`, in the order of the grids.
pub fn waiting_cells(cells: &[TaskbarCell], runtime: &HashMap<String, CellRuntime>, alive: &HashSet<String>) -> Vec<String> {
    let waits = |cell: &&TaskbarCell| taskbar_counts(std::slice::from_ref(*cell), runtime, alive).attention > 0;
    cells.iter().filter(waits).map(|cell| cell.id.clone()).collect()
}

/// The running agent cells that work or wait for the user, by id, and whether they wait. Muted ones are left out: they never
/// ask for anybody.
pub fn busy_cells(cells: &[TaskbarCell], runtime: &HashMap<String, CellRuntime>, alive: &HashSet<String>) -> Vec<(String, bool)> {
    let one = |cell: &TaskbarCell| {
        let counts = taskbar_counts(std::slice::from_ref(cell), runtime, alive);
        (!cell.muted && counts != TaskbarCounts::default()).then(|| (cell.id.clone(), counts.attention > 0))
    };
    cells.iter().filter_map(one).collect()
}

/// What the Dock shows ('' = no badge). Only macOS has one.
pub fn taskbar_view(counts: TaskbarCounts, taskbar_badge: bool, platform: &str) -> String {
    let count = if taskbar_badge { counts.attention } else { 0 };
    if platform == "darwin" && count > 0 { count.to_string() } else { String::new() }
}

/// The main window's title: `unimux`, or `unimux (N)` while N items need the user. Unlike the Dock badge it shows on
/// every platform and does not follow `settings.alerts.taskbarBadge`.
pub fn taskbar_title(attention: u32) -> String {
    if attention > 0 { format!("unimux ({attention})") } else { "unimux".to_string() }
}

/// What the taskbar reads from the app when it computes the view.
pub struct TaskbarDeps {
    pub platform: String,
    pub cells: Box<dyn Fn() -> Vec<TaskbarCell> + Send + Sync>,
    pub alive: Box<dyn Fn() -> HashSet<String> + Send + Sync>,
    /// `settings.alerts.taskbarBadge`.
    pub taskbar_badge: Box<dyn Fn() -> bool + Send + Sync>,
    /// macOS: the Dock badge.
    pub set_dock_badge: Box<dyn Fn(&str) + Send + Sync>,
    pub scheduler: Arc<dyn Scheduler>,
}

/// Sets the main window's title (see [`Taskbar::set_title_sink`]).
pub type TitleSink = Box<dyn Fn(&str) + Send + Sync>;
type SharedTitleSink = Arc<dyn Fn(&str) + Send + Sync>;

struct Inner {
    runtime: HashMap<String, CellRuntime>,
    /// When each cell of `runtime` got its status, in epoch ms.
    since: HashMap<String, i64>,
    reporter: HashMap<String, String>,
    /// Needs-you counts of other sources by name (`"chat"`: Agent mode's threads); a source at 0 is removed.
    extra: HashMap<String, u32>,
    /// Shared so a pass calls it outside the lock.
    title_sink: Option<SharedTitleSink>,
    applied: String,
    /// The title last given to the sink; starts as the title the main window is built with.
    applied_title: String,
    timer: Option<TimerId>,
    disposed: bool,
}

pub struct Taskbar {
    deps: TaskbarDeps,
    inner: Mutex<Inner>,
    /// Held by a pass from its snapshot of the statuses to the OS call, so overlapping passes (the timer thread and a
    /// reapply) finish in the order they read: a pass that read older statuses never overwrites a newer view. Status
    /// reports and forgets never take it (the app forgets cells from inside its state controller's change).
    pass: Mutex<()>,
    me: Weak<Taskbar>,
}

impl Taskbar {
    pub fn new(deps: TaskbarDeps) -> Arc<Self> {
        Arc::new_cyclic(|me| Self {
            deps,
            inner: Mutex::new(Inner {
                runtime: HashMap::new(),
                since: HashMap::new(),
                reporter: HashMap::new(),
                extra: HashMap::new(),
                title_sink: None,
                applied: String::new(),
                applied_title: taskbar_title(0),
                timer: None,
                disposed: false,
            }),
            pass: Mutex::new(()),
            me: me.clone(),
        })
    }

    /// The cells' counts plus every extra source's needs-you count.
    fn count(&self, runtime: &HashMap<String, CellRuntime>, extra: u32) -> TaskbarCounts {
        let mut counts = taskbar_counts(&(self.deps.cells)(), runtime, &(self.deps.alive)());
        counts.attention = counts.attention.saturating_add(extra);
        counts
    }

    fn extra_sum(inner: &Inner) -> u32 {
        inner.extra.values().fold(0u32, |sum, n| sum.saturating_add(*n))
    }

    /// Applies the badge and the title when they differ (or always with `force`); each OS call is made only for the part
    /// that changed. The deps (the app's state, the alive cells) are read and the
    /// OS is called outside the lock: the app forgets cells from inside its state controller's change, which must never wait
    /// for a pass that waits for the controller. Passes run one at a time (`pass`), each reading the statuses only once the
    /// previous one is done, so the last pass to finish is always the one that read the newest statuses.
    fn apply(&self, force: bool) {
        let _pass = self.pass.lock();
        let (runtime, extra) = {
            let inner = self.inner.lock();
            (inner.runtime.clone(), Self::extra_sum(&inner))
        };
        let counts = self.count(&runtime, extra);
        let next = taskbar_view(counts, (self.deps.taskbar_badge)(), &self.deps.platform);
        let title = taskbar_title(counts.attention);
        let (dock, sink) = {
            let mut inner = self.inner.lock();
            let dock = force || next != inner.applied;
            inner.applied = next.clone();
            let sink = match &inner.title_sink {
                Some(sink) if force || title != inner.applied_title => Some(sink.clone()),
                _ => None,
            };
            if sink.is_some() {
                inner.applied_title = title.clone();
            }
            (dock, sink)
        };
        if dock {
            (self.deps.set_dock_badge)(&next);
        }
        if let Some(sink) = sink {
            sink(&title);
        }
    }

    fn run(&self) {
        {
            let mut inner = self.inner.lock();
            inner.timer = None;
            if inner.disposed {
                return;
            }
        }
        self.apply(false);
    }

    fn schedule(&self, inner: &mut Inner) {
        if inner.disposed || inner.timer.is_some() {
            return;
        }
        let me = self.me.clone();
        inner.timer = Some(self.deps.scheduler.after(
            TASKBAR_DEBOUNCE_MS,
            Box::new(move || {
                if let Some(t) = me.upgrade() {
                    t.run();
                }
            }),
        ));
    }

    /// A cell reported its status; `window` is the reporting window (`main` or a detached window's id).
    pub fn status(&self, cell_id: &str, runtime: CellRuntime, window: Option<&str>) {
        let mut inner = self.inner.lock();
        inner.reporter.insert(cell_id.to_string(), window.unwrap_or("main").to_string());
        if let Some(prev) = inner.runtime.get(cell_id)
            && prev.status == runtime.status
            && prev.reason == runtime.reason
        {
            return;
        }
        inner.runtime.insert(cell_id.to_string(), runtime);
        inner.since.insert(cell_id.to_string(), now_ms());
        self.schedule(&mut inner);
    }

    /// A cell is gone (killed, removed): its status no longer counts.
    pub fn forget(&self, cell_id: &str) {
        let mut inner = self.inner.lock();
        inner.reporter.remove(cell_id);
        inner.since.remove(cell_id);
        if inner.runtime.remove(cell_id).is_some() {
            self.schedule(&mut inner);
        }
    }

    /// A window's page went away (reload, crash, closed): the statuses it reported are forgotten until it reports again.
    pub fn forget_window(&self, window: &str) {
        let mut inner = self.inner.lock();
        let cells: Vec<String> = inner.reporter.iter().filter(|(_, w)| *w == window).map(|(c, _)| c.clone()).collect();
        let mut changed = false;
        for cell in cells {
            inner.reporter.remove(&cell);
            inner.since.remove(&cell);
            changed = inner.runtime.remove(&cell).is_some() || changed;
        }
        if changed {
            self.schedule(&mut inner);
        }
    }

    /// Another source's needs-you count (plan 06: `"chat"`, the Agent mode threads that need the user); 0 drops the
    /// source. It counts in [`Taskbar::counts`], the Dock badge and the title from the next pass.
    pub fn set_extra_attention(&self, source: &str, count: u32) {
        let mut inner = self.inner.lock();
        let prev = if count == 0 { inner.extra.remove(source) } else { inner.extra.insert(source.to_string(), count) };
        if prev.unwrap_or(0) != count {
            self.schedule(&mut inner);
        }
    }

    /// Where the title goes (the app sets the main window's title); called by a pass whenever the title text changed, on
    /// every platform and whatever the badge setting.
    pub fn set_title_sink(&self, sink: TitleSink) {
        self.inner.lock().title_sink = Some(Arc::from(sink));
    }

    /// Cells, mutes or the settings may have changed.
    pub fn invalidate(&self) {
        let mut inner = self.inner.lock();
        self.schedule(&mut inner);
    }

    /// The Dock tile was recreated (window shown again): show the current view again.
    pub fn reapply(&self) {
        {
            let mut inner = self.inner.lock();
            if inner.disposed {
                return;
            }
            if let Some(t) = inner.timer.take() {
                self.deps.scheduler.cancel(t);
            }
        }
        self.apply(true);
    }

    /// Runs a pending update now (tests, quit).
    pub fn flush(&self) {
        let timer = self.inner.lock().timer.take();
        let Some(t) = timer else { return };
        self.deps.scheduler.cancel(t);
        self.run();
    }

    /// What the next pass would count, from the current statuses (the test bridge reads it: on Windows the view is always
    /// empty, the counts still show that the reports and the alive cells reach the taskbar).
    pub fn counts(&self) -> TaskbarCounts {
        let (runtime, extra) = {
            let inner = self.inner.lock();
            (inner.runtime.clone(), Self::extra_sum(&inner))
        };
        self.count(&runtime, extra)
    }

    /// The cells among them that need the user, and since when (epoch ms).
    pub fn waiting_cells(&self) -> Vec<(String, i64)> {
        let (runtime, since) = {
            let inner = self.inner.lock();
            (inner.runtime.clone(), inner.since.clone())
        };
        let with_time = |cell: String| {
            let at = since.get(&cell).copied().unwrap_or_default();
            (cell, at)
        };
        waiting_cells(&(self.deps.cells)(), &runtime, &(self.deps.alive)()).into_iter().map(with_time).collect()
    }

    /// Whether the agent of a cell waits for an answer of the user, also in a muted cell.
    pub fn is_asking(&self, cell_id: &str) -> bool {
        is_asking(self.inner.lock().runtime.get(cell_id))
    }

    /// See [`busy_cells`], from the current statuses.
    pub fn busy_cells(&self) -> Vec<(String, bool)> {
        let runtime = self.inner.lock().runtime.clone();
        busy_cells(&(self.deps.cells)(), &runtime, &(self.deps.alive)())
    }

    pub fn view(&self) -> String {
        self.inner.lock().applied.clone()
    }

    pub fn dispose(&self) {
        let mut inner = self.inner.lock();
        inner.disposed = true;
        if let Some(t) = inner.timer.take() {
            self.deps.scheduler.cancel(t);
        }
    }
}

#[cfg(test)]
mod tests {
    //! Port of test/taskbar.test.ts.
    use super::*;
    use crate::timers::ManualScheduler;

    fn cell(id: &str, agent: bool, muted: bool) -> TaskbarCell {
        TaskbarCell { id: id.into(), agent, muted }
    }
    fn set(ids: &[&str]) -> HashSet<String> {
        ids.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn counts_running_agent_cells_attention_without_muted_ones_working_with_them_shells_and_dead_cells_never() {
        let cells = vec![
            cell("a", true, false),
            cell("b", true, false),
            cell("c", true, true),
            cell("sh", false, false),
            cell("gone", true, false),
        ];
        let mut runtime: HashMap<String, CellRuntime> = [
            ("a", CellRuntime::new("waiting", Some("attention"))),
            ("b", CellRuntime::new("working", None)),
            ("c", CellRuntime::new("waiting", Some("attention"))),
            ("sh", CellRuntime::new("working", None)),
            ("gone", CellRuntime::new("waiting", Some("attention"))),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v))
        .collect();
        let alive = set(&["a", "b", "c", "sh"]);
        assert_eq!(taskbar_counts(&cells, &runtime, &alive), TaskbarCounts { attention: 1, working: 1 });
        runtime.insert("c".into(), CellRuntime::new("working", None));
        assert_eq!(taskbar_counts(&cells, &runtime, &alive), TaskbarCounts { attention: 1, working: 2 });
    }

    #[test]
    fn a_busy_cell_is_an_agent_that_runs_and_may_ask() {
        let cells = ["asks", "works", "rests", "gone"].map(|id| cell(id, true, false)).into_iter();
        let cells: Vec<TaskbarCell> = cells.chain([cell("quiet", true, true), cell("shell", false, false)]).collect();
        let asks = || CellRuntime::new("waiting", Some("attention"));
        let runtime: HashMap<String, CellRuntime> = [
            ("asks", asks()),
            ("works", CellRuntime::new("working", None)),
            ("rests", CellRuntime::new("waiting", Some("done"))),
            ("gone", asks()),
            ("quiet", asks()),
            ("shell", asks()),
        ]
        .map(|(id, status)| (id.to_string(), status))
        .into();
        let alive = set(&["asks", "works", "rests", "quiet", "shell"]);
        assert_eq!(busy_cells(&cells, &runtime, &alive), [("asks".to_string(), true), ("works".to_string(), false)]);
    }

    #[test]
    fn a_finished_turn_or_an_error_is_not_waiting_for_you() {
        let cells = vec![cell("a", true, false), cell("b", true, false)];
        let runtime: HashMap<String, CellRuntime> = [
            ("a".to_string(), CellRuntime::new("waiting", Some("done"))),
            ("b".to_string(), CellRuntime::new("waiting", Some("error"))),
        ]
        .into_iter()
        .collect();
        assert_eq!(taskbar_counts(&cells, &runtime, &set(&["a", "b"])), TaskbarCounts::default());
    }

    #[test]
    fn only_the_macos_dock_gets_a_badge() {
        let c = |attention| TaskbarCounts { attention, working: 1 };
        assert_eq!(taskbar_view(c(2), true, "win32"), "");
        assert_eq!(taskbar_view(c(12), true, "darwin"), "12");
        assert_eq!(taskbar_view(c(2), false, "darwin"), "");
        assert_eq!(taskbar_view(c(2), true, "linux"), "");
    }

    #[test]
    fn validates_reported_statuses() {
        assert!(is_cell_status("waiting"));
        assert!(!is_cell_status("busy"));
        assert!(is_status_reason("attention"));
        assert!(!is_status_reason(""));
    }

    struct Harness {
        taskbar: Arc<Taskbar>,
        calls: Arc<Mutex<Vec<String>>>,
        sched: Arc<ManualScheduler>,
        cells: Arc<Mutex<Vec<TaskbarCell>>>,
    }

    fn harness(platform: &str) -> Harness {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let sched = Arc::new(ManualScheduler::default());
        let cells = Arc::new(Mutex::new(vec![cell("a", true, false), cell("b", true, false)]));
        let c = calls.clone();
        let list = cells.clone();
        let taskbar = Taskbar::new(TaskbarDeps {
            platform: platform.into(),
            cells: Box::new(move || list.lock().clone()),
            alive: Box::new(|| set(&["a", "b"])),
            taskbar_badge: Box::new(|| true),
            set_dock_badge: Box::new(move |t| c.lock().push(format!("dock:{t}"))),
            scheduler: sched.clone(),
        });
        Harness { taskbar, calls, sched, cells }
    }

    fn tick(h: &Harness) {
        h.sched.fire();
        h.sched.clear_log();
    }

    #[test]
    fn debounces_a_burst_of_statuses_into_one_update_and_calls_the_os_only_for_what_changed() {
        let h = harness("darwin");
        h.taskbar.status("a", CellRuntime::new("working", None), None);
        h.taskbar.status("b", CellRuntime::new("working", None), None);
        h.taskbar.status("a", CellRuntime::new("waiting", Some("attention")), None);
        assert_eq!(h.sched.timers(), vec![(TASKBAR_DEBOUNCE_MS, false)]);
        assert!(h.calls.lock().is_empty());
        tick(&h);
        assert_eq!(*h.calls.lock(), vec!["dock:1"]);
        h.taskbar.status("a", CellRuntime::new("waiting", Some("attention")), None);
        assert!(h.sched.timers().is_empty());
        h.taskbar.status("b", CellRuntime::new("waiting", Some("done")), None);
        h.taskbar.status("b", CellRuntime::new("working", None), None);
        tick(&h);
        assert_eq!(h.calls.lock().len(), 1);
    }

    #[test]
    fn forgets_the_statuses_of_a_reloaded_window_follows_mutes_and_settings_and_reapplies_on_demand() {
        let h = harness("darwin");
        h.taskbar.status("a", CellRuntime::new("waiting", Some("attention")), Some("w1"));
        h.taskbar.status("b", CellRuntime::new("waiting", Some("attention")), Some("main"));
        tick(&h);
        assert_eq!(*h.calls.lock(), vec!["dock:2"]);
        h.calls.lock().clear();
        let waiting = || h.taskbar.waiting_cells().into_iter().map(|(cell, _)| cell).collect::<Vec<_>>();
        assert_eq!(waiting(), ["a", "b"]);
        assert!(h.taskbar.waiting_cells().iter().all(|(_, since)| *since > 0));
        h.taskbar.forget_window("w1");
        assert_eq!(waiting(), ["b"]);
        tick(&h);
        assert_eq!(*h.calls.lock(), vec!["dock:1"]);
        h.calls.lock().clear();
        h.cells.lock()[1] = cell("b", true, true);
        h.taskbar.invalidate();
        tick(&h);
        assert_eq!(*h.calls.lock(), vec!["dock:"]);
        h.calls.lock().clear();
        h.taskbar.reapply();
        assert_eq!(*h.calls.lock(), vec!["dock:"]);
    }

    /// A macOS taskbar over agent cells that run and already reported `(id, status, reason)`; the second value records the
    /// Dock badge texts.
    fn darwin_taskbar_with_cells(reports: &[(&str, &str, Option<&str>)]) -> (Arc<Taskbar>, Arc<Mutex<Vec<String>>>) {
        let dock = Arc::new(Mutex::new(Vec::new()));
        let d = dock.clone();
        let ids: Vec<String> = reports.iter().map(|(id, _, _)| id.to_string()).collect();
        let (list, alive) = (ids.clone(), ids);
        let taskbar = Taskbar::new(TaskbarDeps {
            platform: "darwin".into(),
            cells: Box::new(move || list.iter().map(|id| cell(id, true, false)).collect()),
            alive: Box::new(move || alive.iter().cloned().collect()),
            taskbar_badge: Box::new(|| true),
            set_dock_badge: Box::new(move |t| d.lock().push(t.to_string())),
            scheduler: Arc::new(ManualScheduler::default()),
        });
        for (id, status, reason) in reports {
            taskbar.status(id, CellRuntime::new(status, *reason), None);
        }
        (taskbar, dock)
    }

    #[test]
    fn extra_attention_counts_in_the_badge_and_the_title() {
        let (taskbar, dock) = darwin_taskbar_with_cells(&[("a", "waiting", Some("attention"))]);
        let titles: Arc<Mutex<Vec<String>>> = Arc::default();
        let t = titles.clone();
        taskbar.set_title_sink(Box::new(move |s| t.lock().push(s.to_string())));
        taskbar.set_extra_attention("chat", 2);
        taskbar.flush();
        assert_eq!(taskbar.counts().attention, 3);
        assert_eq!(dock.lock().last().map(String::as_str), Some("3"));
        assert_eq!(titles.lock().last().map(String::as_str), Some("unimux (3)"));
        taskbar.set_extra_attention("chat", 0);
        taskbar.forget("a");
        taskbar.flush();
        assert_eq!(titles.lock().last().map(String::as_str), Some("unimux"));
        assert_eq!(taskbar_title(0), "unimux");
    }

    /// The title follows the count also where no badge is shown (Windows, the badge setting off), and only calls the sink
    /// when its text changes.
    #[test]
    fn the_title_ignores_the_badge_setting_and_the_platform() {
        let titles: Arc<Mutex<Vec<String>>> = Arc::default();
        let t = titles.clone();
        let sched = Arc::new(ManualScheduler::default());
        let taskbar = Taskbar::new(TaskbarDeps {
            platform: "win32".into(),
            cells: Box::new(|| vec![cell("a", true, false)]),
            alive: Box::new(|| set(&["a"])),
            taskbar_badge: Box::new(|| false),
            set_dock_badge: Box::new(|_| {}),
            scheduler: sched.clone(),
        });
        taskbar.set_title_sink(Box::new(move |s| t.lock().push(s.to_string())));
        taskbar.status("a", CellRuntime::new("waiting", Some("attention")), None);
        sched.fire();
        assert_eq!(*titles.lock(), vec!["unimux (1)"]);
        assert_eq!(taskbar.view(), "");
        taskbar.set_extra_attention("chat", 0);
        taskbar.invalidate();
        sched.fire();
        assert_eq!(titles.lock().len(), 1, "an unchanged title is not set again");
        taskbar.set_extra_attention("chat", 4);
        sched.fire();
        assert_eq!(titles.lock().last().map(String::as_str), Some("unimux (5)"));
        assert_eq!(taskbar_title(12), "unimux (12)");
    }

    #[test]
    fn windows_never_touches_the_os() {
        let h = harness("win32");
        h.taskbar.status("a", CellRuntime::new("waiting", Some("attention")), None);
        tick(&h);
        assert!(h.calls.lock().is_empty());
        assert_eq!(h.taskbar.view(), "");
    }

    #[test]
    fn stops_after_dispose() {
        let h = harness("darwin");
        h.taskbar.dispose();
        h.taskbar.status("a", CellRuntime::new("waiting", Some("attention")), None);
        tick(&h);
        assert!(h.calls.lock().is_empty());
    }

    #[test]
    fn flush_runs_a_pending_update_now() {
        let h = harness("darwin");
        h.taskbar.status("a", CellRuntime::new("waiting", Some("attention")), None);
        h.taskbar.flush();
        assert_eq!(*h.calls.lock(), vec!["dock:1"]);
        assert_eq!(h.sched.pending(), 0);
    }

    /// The app forgets cells from inside its state controller's change while a pass reads the state: the pass must not hold
    /// the taskbar's lock while it reads the deps (W7: that was a lock-order deadlock).
    #[test]
    fn a_pass_reads_its_deps_without_holding_the_lock() {
        use std::sync::mpsc;
        use std::time::Duration;
        let state = Arc::new(Mutex::new(()));
        let s = state.clone();
        let taskbar = Taskbar::new(TaskbarDeps {
            platform: "darwin".into(),
            cells: Box::new(move || {
                let _state = s.lock();
                vec![cell("a", true, false)]
            }),
            alive: Box::new(|| set(&["a"])),
            taskbar_badge: Box::new(|| true),
            set_dock_badge: Box::new(|_| {}),
            scheduler: Arc::new(ManualScheduler::default()),
        });
        taskbar.status("a", CellRuntime::new("waiting", Some("attention")), None);
        // The "controller" holds the state while its change hook forgets a cell; meanwhile a pass starts.
        let held = state.lock();
        let t = taskbar.clone();
        let pass = std::thread::spawn(move || t.flush());
        std::thread::sleep(Duration::from_millis(50));
        let (tx, rx) = mpsc::channel();
        let t = taskbar.clone();
        std::thread::spawn(move || {
            t.forget("b");
            let _ = tx.send(());
        });
        assert!(rx.recv_timeout(Duration::from_secs(2)).is_ok(), "forget waited for the pass");
        drop(held);
        pass.join().unwrap();
        assert_eq!(taskbar.view(), "1");
    }

    /// A slow pass (the timer thread) that read the statuses before a new report must not finish after a reapply that read
    /// the new one: the Dock would keep a stale badge until the next pass (W7 review).
    #[test]
    fn overlapping_passes_finish_in_the_order_they_read() {
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::time::Duration;
        let calls = Arc::new(Mutex::new(Vec::<String>::new()));
        let first = Arc::new(AtomicBool::new(true));
        let c = calls.clone();
        let taskbar = Taskbar::new(TaskbarDeps {
            platform: "darwin".into(),
            cells: Box::new(move || {
                if first.swap(false, Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(200));
                }
                vec![cell("a", true, false)]
            }),
            alive: Box::new(|| set(&["a"])),
            taskbar_badge: Box::new(|| true),
            set_dock_badge: Box::new(move |t| c.lock().push(t.to_string())),
            scheduler: Arc::new(ManualScheduler::default()),
        });
        taskbar.invalidate();
        let t = taskbar.clone();
        let slow = std::thread::spawn(move || t.flush());
        std::thread::sleep(Duration::from_millis(50));
        taskbar.status("a", CellRuntime::new("waiting", Some("attention")), None);
        taskbar.reapply();
        slow.join().unwrap();
        assert_eq!(taskbar.view(), "1");
        assert_eq!(calls.lock().last().map(String::as_str), Some("1"), "calls: {:?}", calls.lock());
    }
}
