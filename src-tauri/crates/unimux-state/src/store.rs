//! Port of src/main/store.ts: loading state.json with repairs and backups, and the debounced saver.

use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use parking_lot::{Condvar, Mutex};
use serde_json::Value;

use unimux_core::atomic_write::{AtomicWriteOptions, atomic_write, is_transient};
use unimux_core::js_json::{parse, stringify};
use unimux_core::json_file::{backup_path, copy_aside_from, newest_backup};

use crate::normalize::{Normalizer, Platform};
use crate::older;

pub const FILE: &str = "state.json";
/// The .bak copy is refreshed by a save at most this often.
pub const BAK_REFRESH: Duration = Duration::from_secs(60 * 60);
/// How long a locked state.json is read again at startup before the start gives up.
pub const LOCKED_READ_WAIT: Duration = Duration::from_millis(4000);

/// state.json exists but cannot be read (held by another program, no permission): the app must not start and save over it.
#[derive(Debug, thiserror::Error)]
#[error("{} cannot be read: {cause}", path.display())]
pub struct StateUnreadable {
    pub path: PathBuf,
    pub cause: io::Error,
}

enum ReadResult {
    Ok(ReadState),
    Missing,
    Unreadable(io::Error),
    Corrupt,
}

struct ReadState {
    state: Value,
    bytes: Vec<u8>,
    /// The normalizer dropped a whole entry of [`LISTS`].
    is_partial: bool,
}

/// What the user made and other files keep something for (secrets, histories, threads), by its id.
const LISTS: [&str; 5] = ["/projects", "/sshHosts", "/sshIdentities", "/dbConnections", "/settings/mcpServers"];

fn listed_ids(state: &Value) -> HashSet<(&'static str, String)> {
    let ids = |list: &'static str| {
        let items = state.pointer(list).and_then(Value::as_array).into_iter().flatten();
        items.filter_map(move |item| Some((list, item.get("id")?.as_str()?.to_string())))
    };
    LISTS.into_iter().flat_map(ids).collect()
}

/// Test seams of the read.
pub struct ReadSeams<'a> {
    pub read: &'a dyn Fn(&Path) -> io::Result<Vec<u8>>,
    pub sleep: &'a dyn Fn(Duration),
    pub wait: Duration,
}

fn read_state(path: &Path, platform: Platform, normalizer: &dyn Normalizer, seams: &ReadSeams<'_>) -> ReadResult {
    if !path.exists() {
        return ReadResult::Missing;
    }
    let mut waited = Duration::ZERO;
    let mut attempt = 0u32;
    let bytes = loop {
        match (seams.read)(path) {
            Ok(b) => break b,
            Err(e) => {
                if !is_transient(&e) || waited >= seams.wait {
                    return ReadResult::Unreadable(e);
                }
                let ms = Duration::from_millis((25u64 << attempt.min(10)).min(500));
                (seams.sleep)(ms);
                waited += ms;
                attempt += 1;
            }
        }
    };
    // A BOM-less UTF-8 JSON text (what JSON.stringify + writeFile produce); a BOM is tolerated like JSON.parse of readFileSync.
    let text = match std::str::from_utf8(&bytes) {
        Ok(t) => t.trim_start_matches('\u{feff}'),
        Err(_) => return ReadResult::Corrupt,
    };
    // js_json::parse: what JSON.parse accepts (an escaped lone surrogate written by 1.1.x must not make the file "corrupt").
    match parse(text) {
        // A panic of the normalizer counts like a throw of normalizeState in 1.1.4: the file is corrupt, the .bak or the
        // default state is used, and the app starts instead of failing on every launch.
        Ok(mut raw) => {
            older::restore(&mut raw);
            let saved = listed_ids(&raw);
            match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| normalizer.normalize(raw, platform))) {
                Ok(Some(state)) => {
                    let is_partial = !saved.is_subset(&listed_ids(&state));
                    ReadResult::Ok(ReadState { state, bytes, is_partial })
                }
                Ok(None) | Err(_) => ReadResult::Corrupt,
            }
        }
        Err(_) => ReadResult::Corrupt,
    }
}

/// `state.json.<pid>.<id>.tmp`, `state.json.bak.<pid>.<id>.tmp` and the old `state.json.tmp`: the pid, when there is one.
pub fn leftover_temp(name: &str) -> Option<Option<&str>> {
    let rest = name.strip_prefix("state.json")?;
    let rest = rest.strip_prefix(".bak").unwrap_or(rest);
    let rest = rest.strip_suffix(".tmp")?;
    if rest.is_empty() {
        return Some(None);
    }
    let rest = rest.strip_prefix('.')?;
    let (pid, id) = rest.split_once('.')?;
    let valid = !pid.is_empty()
        && pid.chars().all(|c| c.is_ascii_digit())
        && !id.is_empty()
        && id.chars().all(|c| c.is_ascii_digit() || c.is_ascii_lowercase());
    valid.then_some(Some(pid))
}

fn sweep_leftover_temps(dir: &Path, log: &dyn Fn(&str)) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let own = std::process::id().to_string();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        match leftover_temp(&name) {
            Some(Some(pid)) if pid == own => continue,
            Some(_) => {
                if let Err(e) = fs::remove_file(entry.path()) {
                    log(&format!("leftover {name} not removed: {e}"));
                }
            }
            None => {}
        }
    }
}

/// Options of [`load_state`].
pub struct LoadOptions<'a> {
    pub log: &'a dyn Fn(&str),
    pub seams: Option<ReadSeams<'a>>,
}

impl Default for LoadOptions<'_> {
    fn default() -> Self {
        Self { log: &|_| {}, seams: None }
    }
}

/// state.json was damaged or gone.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StateDamage {
    /// Where the file is kept that `loss` tells about.
    pub kept: PathBuf,
    pub loss: StateLoss,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StateLoss {
    /// The state came from the .bak; `kept` is the damaged file.
    FromBackup,
    /// There was no file, and the state came from the .bak; `kept` is a copy of it.
    GoneFromBackup,
    /// The state starts with the defaults; `kept` is the damaged file, or the damaged .bak when there was no other.
    Fresh,
    /// Some entries could not be read; `kept` is a copy with them.
    Partly,
}

/// What [`load_saved_state`] found.
pub struct SavedState {
    pub state: Value,
    pub damage: Option<StateDamage>,
    /// The state is all that was ever saved: the file was read, and no copy of a damaged one lies beside it. Otherwise the
    /// lists in it may lack what the user never removed.
    pub is_whole: bool,
    /// There was neither a state.json nor a .bak: a first start, unless a copy or other files say that there was one.
    pub is_missing: bool,
}

/// [`load_saved_state`] without what it says about the file.
pub fn load_state(
    dir: &Path,
    platform: Platform,
    normalizer: &dyn Normalizer,
    options: &LoadOptions<'_>,
) -> Result<Value, StateUnreadable> {
    load_saved_state(dir, platform, normalizer, options).map(|saved| saved.state)
}

/// Keeps a damaged file as a [`backup_path`] of `of`: moved, or copied when another program holds it.
fn keep_damaged(file: &Path, of: &Path) -> io::Result<PathBuf> {
    let kept = backup_path(of);
    fs::rename(file, &kept).or_else(|_| fs::copy(file, &kept).map(drop))?;
    Ok(kept)
}

/// Copies `file`, which holds `bytes`, as a [`backup_path`] of `main`; `None` when an earlier start did.
fn keep_partial(main: &Path, file: &Path, bytes: &[u8], log: &dyn Fn(&str)) -> io::Result<Option<PathBuf>> {
    let copy = copy_aside_from(main, file, bytes);
    match &copy {
        Ok(Some(path)) => log(&format!("{} may lack something and was copied as {}", file.display(), path.display())),
        Ok(None) => {}
        Err(e) => log(&format!("{} may lack something and could not be copied: {e}", file.display())),
    }
    copy
}

/// Reads state.json (repairing what it can), falling back to .bak and then to the defaults. An unparsable file is kept as a
/// backup first. A file that exists but stays unreadable, or cannot be kept, is an error: the caller must not start (and save
/// over it).
pub fn load_saved_state(
    dir: &Path,
    platform: Platform,
    normalizer: &dyn Normalizer,
    options: &LoadOptions<'_>,
) -> Result<SavedState, StateUnreadable> {
    let _ = fs::create_dir_all(dir);
    sweep_leftover_temps(dir, options.log);
    let main = dir.join(FILE);
    let bak = dir.join(format!("{FILE}.bak"));
    let default_read = |p: &Path| fs::read(p);
    let default_sleep = |d: Duration| thread::sleep(d);
    let fallback_seams = ReadSeams { read: &default_read, sleep: &default_sleep, wait: LOCKED_READ_WAIT };
    let seams = options.seams.as_ref().unwrap_or(&fallback_seams);
    match read_state(&main, platform, normalizer, seams) {
        ReadResult::Unreadable(cause) => {
            let _ = fs::copy(&main, backup_path(&main));
            (options.log)(&format!("state.json could not be read, not starting: {cause}"));
            Err(StateUnreadable { path: main, cause })
        }
        ReadResult::Ok(ReadState { state, bytes, is_partial }) => {
            // The .bak copy is a convenience: a file held by antivirus must never stop the app from starting.
            if let Err(e) = atomic_write(&bak, &bytes, &AtomicWriteOptions::default()) {
                (options.log)(&format!("state.json.bak not refreshed: {e}"));
            }
            let mut damage = None;
            if is_partial {
                // The first save leaves out what could not be read.
                let kept = keep_partial(&main, &main, &bytes, options.log).unwrap_or(Some(bak));
                damage = kept.map(|kept| StateDamage { kept, loss: StateLoss::Partly });
            }
            Ok(SavedState { state, damage, is_whole: !is_partial && newest_backup(&main).is_none(), is_missing: false })
        }
        other => {
            let mut kept = None;
            let is_missing = matches!(other, ReadResult::Missing) && !bak.exists();
            if matches!(other, ReadResult::Corrupt) {
                match keep_damaged(&main, &main) {
                    Ok(path) => {
                        (options.log)(&format!("state.json could not be read and was kept as {}", path.display()));
                        kept = Some(path);
                    }
                    Err(cause) => {
                        (options.log)(&format!("state.json could not be read nor kept, not starting: {cause}"));
                        return Err(StateUnreadable { path: main, cause });
                    }
                }
            }
            let no_wait = ReadSeams { read: seams.read, sleep: seams.sleep, wait: Duration::ZERO };
            let (state, damage) = match read_state(&bak, platform, normalizer, &no_wait) {
                ReadResult::Ok(ReadState { state, bytes, is_partial }) => {
                    let loss = if kept.is_some() { StateLoss::FromBackup } else { StateLoss::GoneFromBackup };
                    // The .bak follows the new state.json from the next save on. Without a damaged file its copy also tells the
                    // later starts that something may be missing.
                    if kept.is_none() || is_partial {
                        let copy = keep_partial(&main, &bak, &bytes, options.log).unwrap_or(Some(bak));
                        kept = kept.or(copy);
                    }
                    (state, kept.map(|kept| StateDamage { kept, loss }))
                }
                found => {
                    // The next start writes over it.
                    if !matches!(found, ReadResult::Missing) {
                        let of = if kept.is_some() { &bak } else { &main };
                        let copy = keep_damaged(&bak, of);
                        if let Ok(path) = &copy {
                            (options.log)(&format!("state.json.bak could not be read and was kept as {}", path.display()));
                        }
                        kept = kept.or(Some(copy.unwrap_or(bak)));
                    }
                    (normalizer.default_state(platform), kept.map(|kept| StateDamage { kept, loss: StateLoss::Fresh }))
                }
            };
            let is_whole = is_missing && newest_backup(&main).is_none();
            Ok(SavedState { state, damage, is_whole, is_missing })
        }
    }
}

/// The text written to state.json: compact `JSON.stringify(state)`, with the copy for older versions ([`older`]).
pub fn serialize_state(state: &Value) -> String {
    older::with_copy(state).map_or_else(|| stringify(state), |state| stringify(&state))
}

pub fn write_state_now(dir: &Path, state: &Value) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    atomic_write(&dir.join(FILE), serialize_state(state).as_bytes(), &AtomicWriteOptions::default())
}

/// Waits before the next try after a failed save: 1 s, 2 s, 4 s ... up to 30 s.
pub fn retry_delay(failures: u32) -> Duration {
    let ms = 1000u64.saturating_mul(1u64 << failures.saturating_sub(1).min(20));
    Duration::from_millis(ms.min(30_000))
}

type WriteFn = Arc<dyn Fn(&Path, &Value) -> io::Result<()> + Send + Sync>;
type UnsavedFn = Arc<dyn Fn(bool) + Send + Sync>;

struct SaverState {
    pending: Option<Arc<Value>>,
    deadline: Option<Instant>,
    failures: u32,
    /// A successful save refreshes .bak from this time on (an hour after the last refresh, or after the start).
    bak_due: Instant,
    stopped: bool,
}

/// The debounced saver (createSaver): the newest pending state wins, a failed save stays pending and is retried with a
/// growing delay, .bak is refreshed at most hourly. A background thread does the timed writes; `flush` writes at once.
pub struct Saver {
    dir: PathBuf,
    debounce: Duration,
    write: WriteFn,
    write_bak: WriteFn,
    log: Arc<dyn Fn(&str) + Send + Sync>,
    timer: Arc<Timer>,
    /// Serializes writes (the timer thread and an explicit flush never write at the same time).
    writing: Mutex<()>,
    on_unsaved: Mutex<Option<UnsavedFn>>,
}

/// The saver's state and the condvar of its timer thread. The thread holds this (not the saver) while it waits, so it can
/// wait without a timeout and a dropped saver still wakes it up (see `Drop for Saver`).
struct Timer {
    state: Mutex<SaverState>,
    wake: Condvar,
}

impl Saver {
    pub fn new(dir: PathBuf, log: Arc<dyn Fn(&str) + Send + Sync>) -> Arc<Self> {
        let write: WriteFn = Arc::new(|d: &Path, s: &Value| write_state_now(d, s));
        let write_bak: WriteFn = Arc::new(|d: &Path, s: &Value| {
            atomic_write(&d.join(format!("{FILE}.bak")), serialize_state(s).as_bytes(), &AtomicWriteOptions::default())
        });
        Self::with(dir, Duration::from_millis(500), write, write_bak, log)
    }

    pub fn with(
        dir: PathBuf,
        debounce: Duration,
        write: WriteFn,
        write_bak: WriteFn,
        log: Arc<dyn Fn(&str) + Send + Sync>,
    ) -> Arc<Self> {
        let saver = Arc::new(Self {
            dir,
            debounce,
            write,
            write_bak,
            log,
            timer: Arc::new(Timer {
                state: Mutex::new(SaverState {
                    pending: None,
                    deadline: None,
                    failures: 0,
                    bak_due: Instant::now() + BAK_REFRESH,
                    stopped: false,
                }),
                wake: Condvar::new(),
            }),
            writing: Mutex::new(()),
            on_unsaved: Mutex::default(),
        });
        let weak = Arc::downgrade(&saver);
        let timer = saver.timer.clone();
        thread::Builder::new()
            .name("state-saver".into())
            .spawn(move || {
                loop {
                    let due = {
                        let mut st = timer.state.lock();
                        if st.stopped {
                            return;
                        }
                        match st.deadline {
                            // Nothing pending: sleeps until a save, a failed flush, stop or the saver's drop notifies.
                            None => {
                                timer.wake.wait(&mut st);
                                false
                            }
                            Some(d) if d > Instant::now() => {
                                let left = d - Instant::now();
                                timer.wake.wait_for(&mut st, left);
                                false
                            }
                            Some(_) => true,
                        }
                    };
                    if due {
                        let Some(saver) = weak.upgrade() else { return };
                        saver.flush();
                    }
                }
            })
            .expect("state saver thread");
        saver
    }

    /// `tell(true)` after every save that failed (a window opened meanwhile hears the next one), `tell(false)` once the state
    /// is saved again.
    pub fn on_unsaved(&self, tell: impl Fn(bool) + Send + Sync + 'static) {
        *self.on_unsaved.lock() = Some(Arc::new(tell));
    }

    fn tell_unsaved(&self, is_unsaved: bool) {
        let tell = self.on_unsaved.lock().clone();
        if let Some(tell) = tell {
            tell(is_unsaved);
        }
    }

    /// A new state to save (debounced). While a failed save waits for its retry, that timer stays.
    pub fn save(&self, state: Arc<Value>) {
        let mut st = self.timer.state.lock();
        st.pending = Some(state);
        if st.deadline.is_none() {
            st.deadline = Some(Instant::now() + self.debounce);
            self.timer.wake.notify_all();
        }
    }

    /// Writes the pending state now; true when nothing is left unsaved. Never panics: a failed save stays pending.
    pub fn flush(&self) -> bool {
        let _w = self.writing.lock();
        let s = {
            let mut st = self.timer.state.lock();
            st.deadline = None;
            match st.pending.take() {
                Some(s) => s,
                None => return true,
            }
        };
        match (self.write)(&self.dir, &s) {
            Ok(()) => {
                let mut st = self.timer.state.lock();
                let had_failed = st.failures > 0;
                if had_failed {
                    (self.log)(&format!("state saved again after {} failed attempt(s)", st.failures));
                }
                st.failures = 0;
                let is_bak_due = Instant::now() >= st.bak_due;
                if is_bak_due {
                    st.bak_due = Instant::now() + BAK_REFRESH;
                }
                drop(st);
                if had_failed {
                    self.tell_unsaved(false);
                }
                if is_bak_due {
                    let _ = (self.write_bak)(&self.dir, &s);
                }
                true
            }
            Err(e) => {
                let mut st = self.timer.state.lock();
                // A newer state saved meanwhile wins; otherwise this one is tried again.
                if st.pending.is_none() {
                    st.pending = Some(s);
                }
                st.failures += 1;
                if st.failures == 1 {
                    (self.log)(&format!("state save failed, retrying: {e}"));
                }
                st.deadline = Some(Instant::now() + retry_delay(st.failures));
                self.timer.wake.notify_all();
                drop(st);
                self.tell_unsaved(true);
                false
            }
        }
    }

    /// True while a state change is not on disk yet.
    pub fn has_pending(&self) -> bool {
        self.timer.state.lock().pending.is_some()
    }

    /// The last save at quit / session end: a failed save is tried again every `interval` while `timeout` lasts.
    pub fn flush_until_saved(&self, timeout: Duration, interval: Duration) -> bool {
        let start = Instant::now();
        self.flush();
        while self.has_pending() && start.elapsed() < timeout {
            thread::sleep(interval);
            self.flush();
        }
        !self.has_pending()
    }

    /// Tests: an hour has passed since the last .bak refresh.
    #[cfg(test)]
    fn bak_due_now(&self) {
        self.timer.state.lock().bak_due = Instant::now();
    }

    /// Stops the timer thread (after the final flush).
    pub fn stop(&self) {
        self.timer.state.lock().stopped = true;
        self.timer.wake.notify_all();
    }
}

impl Drop for Saver {
    /// A saver dropped without `stop` ends its timer thread too (it no longer wakes up on its own to notice).
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    //! Cases of test/store.test.ts, test/state-store.test.ts and test/state-sync-faults.test.ts (PORTING rows).
    use super::*;
    use crate::normalize::PassThrough;
    use std::sync::atomic::{AtomicU32, Ordering};

    fn load(dir: &Path) -> Value {
        load_state(dir, Platform::Win32, &PassThrough, &LoadOptions::default()).unwrap()
    }

    #[test]
    fn leftover_temp_names() {
        assert_eq!(leftover_temp("state.json.tmp"), Some(None));
        assert_eq!(leftover_temp("state.json.123.mhndk03f0.tmp"), Some(Some("123")));
        assert_eq!(leftover_temp("state.json.bak.123.abc.tmp"), Some(Some("123")));
        assert_eq!(leftover_temp("state.json.bak.tmp"), Some(None));
        assert_eq!(leftover_temp("state.json"), None);
        assert_eq!(leftover_temp("state.json.12a.x.tmp"), None);
        assert_eq!(leftover_temp("state.json.1.X.tmp"), None);
        assert_eq!(leftover_temp("other.json.tmp"), None);
    }

    #[test]
    fn missing_file_gives_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let s = load(dir.path());
        assert_eq!(s["version"], 1);
        assert!(!dir.path().join(FILE).exists());
    }

    #[test]
    fn a_good_file_loads_unchanged_and_refreshes_the_bak() {
        let dir = tempfile::tempdir().unwrap();
        let text = r#"{"version":1,"projects":[],"zzz":{"b":1,"a":2.5},"settings":{"fontSize":13}}"#;
        fs::write(dir.path().join(FILE), text).unwrap();
        let s = load(dir.path());
        assert_eq!(serialize_state(&s), text);
        assert_eq!(fs::read_to_string(dir.path().join("state.json.bak")).unwrap(), text);
    }

    #[test]
    fn a_bak_that_cannot_be_refreshed_does_not_stop_the_start() {
        let dir = tempfile::tempdir().unwrap();
        let text = r#"{"version":1,"projects":[],"name":"main"}"#;
        fs::write(dir.path().join(FILE), text).unwrap();
        // A .bak that cannot be replaced (here: a directory with content in its place).
        fs::create_dir_all(dir.path().join("state.json.bak").join("x")).unwrap();
        let lines = Mutex::new(Vec::<String>::new());
        let log = |line: &str| lines.lock().push(line.to_string());
        let s = load_state(dir.path(), Platform::Win32, &PassThrough, &LoadOptions { log: &log, seams: None }).unwrap();
        assert_eq!(s["name"], "main");
        assert!(lines.lock().iter().any(|l| l.contains("not refreshed")), "{:?}", lines.lock());
        assert_eq!(fs::read_to_string(dir.path().join(FILE)).unwrap(), text);
    }

    #[test]
    fn a_corrupt_file_is_kept_and_the_bak_is_used() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(FILE), "{not json").unwrap();
        fs::write(dir.path().join("state.json.bak"), r#"{"version":1,"projects":[],"from":"bak"}"#).unwrap();
        let s = load(dir.path());
        assert_eq!(s["from"], "bak");
        assert!(!dir.path().join(FILE).exists());
        let kept: Vec<String> = fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|n| n.starts_with("state.json.bak-"))
            .collect();
        assert_eq!(kept.len(), 1);
        assert_eq!(fs::read_to_string(dir.path().join(&kept[0])).unwrap(), "{not json");
    }

    #[test]
    fn a_damaged_file_is_told_and_the_lists_do_not_count_as_whole_while_its_copy_is_there() {
        let read = |dir: &Path| load_saved_state(dir, Platform::Win32, &PassThrough, &LoadOptions::default()).unwrap();
        for (bak, from_backup) in [(r#"{"version":1,"projects":[]}"#, true), ("\0\0", false)] {
            let dir = tempfile::tempdir().unwrap();
            let first = read(dir.path());
            assert!(first.is_whole && first.damage.is_none());
            fs::write(dir.path().join(FILE), "{not json").unwrap();
            fs::write(dir.path().join("state.json.bak"), bak).unwrap();
            let found = read(dir.path());
            let damage = found.damage.unwrap();
            let loss = if from_backup { StateLoss::FromBackup } else { StateLoss::Fresh };
            assert_eq!((found.is_whole, damage.loss), (false, loss));
            assert_eq!(fs::read_to_string(&damage.kept).unwrap(), "{not json");
            // The next start reads a good file, which may still lack what the damaged one had.
            write_state_now(dir.path(), &found.state).unwrap();
            let next = read(dir.path());
            assert!(!next.is_whole && next.damage.is_none());
            let kept_bak = newest_backup(&dir.path().join("state.json.bak"));
            assert_eq!(kept_bak.map(|p| fs::read_to_string(p).unwrap()), (!from_backup).then(|| bak.to_string()));
            fs::remove_file(&damage.kept).unwrap();
            assert!(read(dir.path()).is_whole);
        }
    }

    #[test]
    fn a_state_file_that_is_gone_counts_as_damaged_while_there_was_a_bak() {
        let read = |dir: &Path| load_saved_state(dir, Platform::Win32, &PassThrough, &LoadOptions::default()).unwrap();
        for (bak, loss) in
            [(r#"{"version":1,"projects":[],"from":"bak"}"#, StateLoss::GoneFromBackup), ("\0\0", StateLoss::Fresh)]
        {
            let dir = tempfile::tempdir().unwrap();
            let bak_file = dir.path().join("state.json.bak");
            fs::write(&bak_file, bak).unwrap();
            let found = read(dir.path());
            let damage = found.damage.unwrap();
            assert_eq!((found.is_whole, found.is_missing, damage.loss), (false, false, loss));
            assert_eq!(found.state.get("from").is_some(), loss == StateLoss::GoneFromBackup);
            assert_eq!(fs::read_to_string(&damage.kept).unwrap(), bak);
            // Nothing was saved since: the same again, without another copy or notice.
            let again = read(dir.path());
            assert!(!again.is_whole && again.damage.is_none());
            assert_eq!(again.is_missing, loss == StateLoss::Fresh, "the damaged .bak was moved away");
            write_state_now(dir.path(), &found.state).unwrap();
            let next = read(dir.path());
            assert!(!next.is_whole && next.damage.is_none());
            fs::remove_file(&damage.kept).unwrap();
            assert!(read(dir.path()).is_whole);
        }
        let first = read(tempfile::tempdir().unwrap().path());
        assert!(first.is_missing && first.is_whole && first.damage.is_none());
    }

    #[test]
    fn a_state_with_an_entry_that_cannot_be_read_is_kept_in_a_copy() {
        const ID: &str = "00000000-0000-4000-8000-00000000000";
        let connection = |n: u8, kind: &str| format!(r#"{{"id":"{ID}{n}","kind":"{kind}","name":"c","host":"h","user":"u"}}"#);
        let state = |second: &str| {
            let list = format!("{},{}", connection(1, "postgres"), connection(2, second));
            format!(r#"{{"version":1,"projects":[],"dbConnections":[{list}]}}"#)
        };
        let read = |dir: &Path| load_saved_state(dir, Platform::Win32, &crate::StateNormalizer, &LoadOptions::default()).unwrap();
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(FILE), state("mysql")).unwrap();
        let good = read(dir.path());
        assert!(good.is_whole && good.damage.is_none());

        let text = state("of a newer unimux");
        fs::write(dir.path().join(FILE), &text).unwrap();
        let found = read(dir.path());
        assert_eq!(found.state["dbConnections"].as_array().unwrap().len(), 1);
        let damage = found.damage.unwrap();
        assert_eq!((found.is_whole, damage.loss), (false, StateLoss::Partly));
        assert_eq!(fs::read_to_string(&damage.kept).unwrap(), text);
        let again = read(dir.path());
        assert!(!again.is_whole && again.damage.is_none(), "the same file is copied and told once");

        // The same in a .bak that is needed.
        fs::remove_file(&damage.kept).unwrap();
        fs::write(dir.path().join(FILE), "{half").unwrap();
        let found = read(dir.path());
        assert_eq!(found.damage.unwrap().loss, StateLoss::FromBackup);
        let kept = fs::read_dir(dir.path()).unwrap().flatten().filter(|e| fs::read_to_string(e.path()).unwrap() == text);
        assert_eq!(kept.count(), 2, "the .bak and its copy");
    }

    #[test]
    fn a_panicking_normalizer_counts_as_corrupt_and_the_bak_is_used() {
        struct Panics;
        impl Normalizer for Panics {
            fn normalize(&self, raw: Value, platform: Platform) -> Option<Value> {
                if raw.get("from").is_some() {
                    return PassThrough.normalize(raw, platform);
                }
                panic!("normalizer bug");
            }
            fn default_state(&self, platform: Platform) -> Value {
                PassThrough.default_state(platform)
            }
            fn after_edit(&self, merged: Value, previous: &Value) -> Result<Value, String> {
                PassThrough.after_edit(merged, previous)
            }
        }
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(FILE), r#"{"version":1,"projects":[]}"#).unwrap();
        fs::write(dir.path().join("state.json.bak"), r#"{"version":1,"projects":[],"from":"bak"}"#).unwrap();
        let s = load_state(dir.path(), Platform::Win32, &Panics, &LoadOptions::default()).unwrap();
        assert_eq!(s["from"], "bak");
    }

    #[test]
    fn a_lone_surrogate_written_by_1_1_x_loads_and_is_not_kept_as_corrupt() {
        let dir = tempfile::tempdir().unwrap();
        // JSON.stringify({ ..., name: 'Proj \ud83d' }) of 1.1.x; JSON.parse reads it back.
        let text = r#"{"version":1,"projects":[{"id":"p1","name":"Proj \ud83d","dir":"C:/x","tabs":[]}],"\udc00":1}"#;
        fs::write(dir.path().join(FILE), text).unwrap();
        let s = load(dir.path());
        assert_eq!(s["projects"][0]["name"], "Proj \u{fffd}");
        assert_eq!(s["\u{fffd}"], 1);
        assert_eq!(fs::read_to_string(dir.path().join(FILE)).unwrap(), text);
        let names: Vec<String> =
            fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert!(!names.iter().any(|n| n.starts_with("state.json.bak-")), "{names:?}");
    }

    #[test]
    fn a_wrong_version_counts_as_corrupt_and_falls_back_to_defaults() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(FILE), r#"{"version":2,"projects":[]}"#).unwrap();
        let s = load(dir.path());
        assert_eq!(s["version"], 1);
        assert!(s["profiles"].is_array());
    }

    #[test]
    fn an_unreadable_file_stops_the_start_and_nothing_is_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(FILE), r#"{"version":1,"projects":[]}"#).unwrap();
        let reads = AtomicU32::new(0);
        let read = |_: &Path| -> io::Result<Vec<u8>> {
            reads.fetch_add(1, Ordering::Relaxed);
            Err(io::Error::from(io::ErrorKind::PermissionDenied))
        };
        let slept = Mutex::new(Duration::ZERO);
        let sleep = |d: Duration| *slept.lock() += d;
        let opts = LoadOptions { log: &|_| {}, seams: Some(ReadSeams { read: &read, sleep: &sleep, wait: LOCKED_READ_WAIT }) };
        let err = load_state(dir.path(), Platform::Win32, &PassThrough, &opts).unwrap_err();
        assert!(err.path.ends_with(FILE));
        // Retried for about 4 s (25, 50 ... 500 ms steps) before giving up.
        assert!(*slept.lock() >= LOCKED_READ_WAIT, "{:?}", slept.lock());
        assert!(reads.load(Ordering::Relaxed) > 5);
        assert_eq!(fs::read_to_string(dir.path().join(FILE)).unwrap(), r#"{"version":1,"projects":[]}"#);
    }

    #[test]
    fn a_briefly_locked_file_is_read_again() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(FILE), r#"{"version":1,"projects":[],"x":1}"#).unwrap();
        let reads = AtomicU32::new(0);
        let read = |p: &Path| -> io::Result<Vec<u8>> {
            if reads.fetch_add(1, Ordering::Relaxed) < 2 {
                Err(io::Error::from(io::ErrorKind::PermissionDenied))
            } else {
                fs::read(p)
            }
        };
        let opts = LoadOptions { log: &|_| {}, seams: Some(ReadSeams { read: &read, sleep: &|_| {}, wait: LOCKED_READ_WAIT }) };
        assert_eq!(load_state(dir.path(), Platform::Win32, &PassThrough, &opts).unwrap()["x"], 1);
    }

    #[test]
    fn sweeps_temps_of_other_processes_only() {
        let dir = tempfile::tempdir().unwrap();
        let own = format!("state.json.{}.abc.tmp", std::process::id());
        for name in ["state.json.tmp", "state.json.99999999.abc.tmp", own.as_str(), "notes.json.1.a.tmp"] {
            fs::write(dir.path().join(name), "x").unwrap();
        }
        load(dir.path());
        assert!(!dir.path().join("state.json.tmp").exists());
        assert!(!dir.path().join("state.json.99999999.abc.tmp").exists());
        assert!(dir.path().join(&own).exists());
        assert!(dir.path().join("notes.json.1.a.tmp").exists());
    }

    #[test]
    fn retry_delays() {
        assert_eq!(retry_delay(1), Duration::from_secs(1));
        assert_eq!(retry_delay(2), Duration::from_secs(2));
        assert_eq!(retry_delay(5), Duration::from_secs(16));
        assert_eq!(retry_delay(6), Duration::from_secs(30));
        assert_eq!(retry_delay(60), Duration::from_secs(30));
    }

    fn saver_with(fail: Arc<AtomicU32>, written: Arc<Mutex<Vec<String>>>) -> Arc<Saver> {
        let w = written.clone();
        let write: WriteFn = Arc::new(move |_: &Path, s: &Value| {
            if fail.load(Ordering::SeqCst) > 0 {
                fail.fetch_sub(1, Ordering::SeqCst);
                return Err(io::Error::from(io::ErrorKind::PermissionDenied));
            }
            w.lock().push(serialize_state(s));
            Ok(())
        });
        Saver::with(
            PathBuf::from("."),
            Duration::from_millis(30),
            write,
            Arc::new(|_: &Path, _: &Value| Ok(())),
            Arc::new(|_| {}),
        )
    }

    #[test]
    fn debounces_and_the_newest_state_wins() {
        let written = Arc::new(Mutex::new(Vec::new()));
        let saver = saver_with(Arc::new(AtomicU32::new(0)), written.clone());
        for i in 0..5 {
            saver.save(Arc::new(serde_json::json!({ "i": i })));
        }
        thread::sleep(Duration::from_millis(400));
        assert_eq!(*written.lock(), vec![r#"{"i":4}"#.to_string()]);
        assert!(!saver.has_pending());
        saver.stop();
    }

    #[test]
    fn a_failed_save_stays_pending_and_flush_until_saved_retries() {
        let written = Arc::new(Mutex::new(Vec::new()));
        let fail = Arc::new(AtomicU32::new(2));
        let saver = saver_with(fail, written.clone());
        saver.save(Arc::new(serde_json::json!({ "a": 1 })));
        assert!(saver.flush_until_saved(Duration::from_secs(3), Duration::from_millis(20)));
        assert_eq!(*written.lock(), vec![r#"{"a":1}"#.to_string()]);
        saver.stop();
    }

    #[test]
    fn a_newer_state_saved_while_a_failed_one_waits_wins_and_flush_reports_instead_of_panicking() {
        let written = Arc::new(Mutex::new(Vec::new()));
        let fail = Arc::new(AtomicU32::new(u32::MAX));
        let saver = saver_with(fail.clone(), written.clone());
        saver.save(Arc::new(serde_json::json!({ "name": "old" })));
        assert!(!saver.flush());
        assert!(saver.has_pending());
        saver.save(Arc::new(serde_json::json!({ "name": "new" })));
        assert!(!saver.flush());
        fail.store(0, Ordering::SeqCst);
        assert!(saver.flush());
        assert_eq!(*written.lock(), vec![r#"{"name":"new"}"#.to_string()]);
        assert!(!saver.has_pending());
        saver.stop();
    }

    #[test]
    fn a_save_that_fails_is_told_until_the_state_is_saved_again() {
        let fail = Arc::new(AtomicU32::new(0));
        let saver = saver_with(fail.clone(), Arc::default());
        let told = Arc::new(Mutex::new(Vec::new()));
        let t = told.clone();
        saver.on_unsaved(move |is_unsaved| t.lock().push(is_unsaved));
        saver.save(Arc::new(serde_json::json!({ "a": 1 })));
        assert!(saver.flush());
        assert!(told.lock().is_empty());
        fail.store(2, Ordering::SeqCst);
        saver.save(Arc::new(serde_json::json!({ "a": 2 })));
        assert!(!saver.flush() && !saver.flush());
        assert_eq!(*told.lock(), [true, true]);
        assert!(saver.flush() && saver.flush());
        assert_eq!(*told.lock(), [true, true, false]);
        saver.stop();
    }

    #[test]
    fn refreshes_the_bak_with_a_save_at_most_once_an_hour() {
        let baks = Arc::new(Mutex::new(Vec::new()));
        let b = baks.clone();
        let saver = Saver::with(
            PathBuf::from("."),
            Duration::from_secs(60),
            Arc::new(|_: &Path, _: &Value| Ok(())),
            Arc::new(move |_: &Path, s: &Value| {
                b.lock().push(s["name"].as_str().unwrap_or_default().to_string());
                Ok(())
            }),
            Arc::new(|_| {}),
        );
        saver.save(Arc::new(serde_json::json!({ "name": "first" })));
        assert!(saver.flush());
        assert!(baks.lock().is_empty());
        saver.bak_due_now();
        saver.save(Arc::new(serde_json::json!({ "name": "second" })));
        assert!(saver.flush());
        saver.save(Arc::new(serde_json::json!({ "name": "third" })));
        assert!(saver.flush());
        assert_eq!(*baks.lock(), vec!["second".to_string()]);
        saver.stop();
    }

    #[test]
    fn writes_state_json_atomically() {
        let dir = tempfile::tempdir().unwrap();
        let saver = Saver::new(dir.path().to_path_buf(), Arc::new(|_| {}));
        saver.save(Arc::new(serde_json::json!({"version": 1, "projects": [], "n": 1.0})));
        assert!(saver.flush());
        assert_eq!(fs::read_to_string(dir.path().join(FILE)).unwrap(), r#"{"version":1,"projects":[],"n":1}"#);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        saver.stop();
    }

    #[test]
    fn a_key_that_an_older_version_dropped_is_read_back() {
        let dir = tempfile::tempdir().unwrap();
        let mut state = crate::StateNormalizer.default_state(Platform::Win32);
        state["settings"]["shortcuts"] = serde_json::json!({ "quick.ask": "Ctrl+Shift+J" });
        write_state_now(dir.path(), &state).unwrap();
        let mut saved: Value = serde_json::from_slice(&fs::read(dir.path().join(FILE)).unwrap()).unwrap();
        saved["settings"]["shortcuts"] = serde_json::json!({});
        fs::write(dir.path().join(FILE), saved.to_string()).unwrap();
        let read = load_state(dir.path(), Platform::Win32, &crate::StateNormalizer, &LoadOptions::default()).unwrap();
        assert_eq!(read["settings"]["shortcuts"]["quick.ask"], "Ctrl+Shift+J");
        assert!(read.get("newer").is_none(), "the copy is for the file only");
    }
}
