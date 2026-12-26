//! Saved data that could not be read: what the user hears about it, and what must not be deleted because of it.
//!
//! What is stored under the ids of state.json (secrets, command and query histories) goes when its host, connection or
//! server does. With a state.json that lost some of them, that would delete what the user never removed.

use std::collections::{BTreeSet, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use unimux_chat::store::IndexDamage;
use unimux_core::i18n::translate;
use unimux_core::json_file::{JsonRead, backups_of, newest_backup, read_json_file, write_private_file};
use unimux_state::StateController;
use unimux_state::store::{FILE, SavedState, StateDamage, StateLoss};

use crate::context::AppContext;

// Polish keys of `src/shared/savedDataMessages.ts`.
pub const STATE_FROM_BACKUP: &str =
    "Plik z projektami i ustawieniami był uszkodzony, więc unimux wczytał ostatnią kopię zapasową. Uszkodzony plik to {file}.";
pub const STATE_GONE: &str = "Brakowało pliku z projektami i ustawieniami, więc unimux wczytał ostatnią kopię zapasową. Najnowsze zmiany mogły zginąć. Wczytana kopia to {file}.";
pub const STATE_LOST: &str =
    "Plik z projektami i ustawieniami był uszkodzony, więc unimux zaczyna od nowa. Uszkodzony plik to {file}.";
pub const STATE_GONE_WHOLE: &str = "Brakowało pliku z projektami i ustawieniami, więc unimux zaczyna od nowa. Zapisane hasła i historia zostały w folderze danych.";
pub const STATE_GONE_BUT_COPY: &str = "Brakowało pliku z projektami i ustawieniami, więc unimux zaczyna od nowa. Starsza kopia, która może być uszkodzona, to {file}.";
pub const THREADS_LOST: &str =
    "Nie udało się odczytać listy czatów, więc jest pusta. Rozmowy zostały na dysku. Uszkodzony plik listy to {file}.";
pub const THREADS_LOST_BUT_BAK: &str =
    "Nie udało się odczytać listy czatów, więc jest pusta. Rozmowy zostały na dysku, a ostatnia dobra lista to {file}.";
pub const THREADS_PARTLY_LOST: &str =
    "Nie udało się odczytać części listy czatów. Rozmowy zostały na dysku. Uszkodzony plik listy to {file}.";
pub const THREADS_PARTLY_LOST_BUT_BAK: &str =
    "Nie udało się odczytać części listy czatów. Rozmowy zostały na dysku, a ostatnia dobra lista to {file}.";
pub const THREADS_GONE: &str =
    "Brakowało pliku z listą czatów, więc lista jest pusta. Rozmowy i czekające wiadomości zostały w folderze danych.";
/// Why it is not known who works in a worktree.
pub const THREADS_MAY_LACK: &str = "Na liście czatów może brakować czatu, który pracuje w tej kopii plików. Gdy przywrócisz listę albo zdecydujesz, że nie potrzebujesz brakujących czatów, usuń z folderu {folder} pliki, których nazwy zaczynają się od threads.json.unreadable, i uruchom unimux ponownie.";
pub const DATA_PARTLY_LOST: &str = "Część zapisanych danych była uszkodzona i może jej brakować. Kopia pliku to {file}.";

/// The lists of state.json with something stored under their ids.
const LISTS: [&str; 4] = ["/sshHosts", "/sshIdentities", "/dbConnections", "/settings/mcpServers"];

/// What only a unimux that had a state.json wrote.
const KEPT_FOR_IDS: [&str; 5] =
    ["ssh/vault.json", "ssh/command_history.json", "db/vault.json", "db/query_history.json", "mcp-servers/vault.json"];

/// [`Removed`] in the data folder.
const REMOVED_FILE: &str = "removed-ids.json";
const REMOVED_VERSION: u32 = 1;

/// What the user removed since the state may lack something. A deletion that did not go through is repeated at later starts,
/// which cannot tell a removed id from a lost one otherwise.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Removed {
    version: u32,
    /// state.json was gone with its .bak: no copy of what it had last lies there to tell the later starts.
    is_state_lost: bool,
    /// The user heard that the state begins anew, and no start found a saved one since.
    is_told: bool,
    ids: BTreeSet<String>,
}

/// Which ids of state.json are really gone.
#[derive(Default)]
pub struct SavedIds {
    /// state.json was damaged, now or at an earlier start (`SavedState::is_whole`).
    may_lack: AtomicBool,
    /// While `may_lack`, with its file once there is one.
    removed: Mutex<(Option<PathBuf>, Removed)>,
    /// While `may_lack`: the cells that were closed in this run.
    closed_cells: Mutex<HashSet<String>>,
}

impl SavedIds {
    /// Follows the changes of the state. Before anything that asks [`SavedIds::may_forget`] in a hook of its own.
    pub fn following(state: &StateController) -> Arc<SavedIds> {
        let ids = Arc::new(SavedIds::default());
        let follower = ids.clone();
        state.on_change(move |change| {
            if follower.may_lack.load(Ordering::Relaxed) {
                follower.follow(change.previous, &change.snapshot.state);
            }
        });
        ids
    }

    fn follow(&self, previous: &Value, next: &Value) {
        let cells = cells_of(next);
        let closed = cells_of(previous).into_iter().filter(|id| !cells.contains(id)).map(str::to_string);
        self.closed_cells.lock().extend(closed);

        let kept = ids_of(next);
        let gone: Vec<&str> = ids_of(previous).into_iter().filter(|id| !kept.contains(id)).collect();
        let mut removed = self.removed.lock();
        let (file, removed) = &mut *removed;
        let is_back = |id: &String| kept.contains(id.as_str());
        if gone.is_empty() && !removed.ids.iter().any(is_back) {
            return;
        }
        removed.ids.retain(|id| !is_back(id));
        removed.ids.extend(gone.into_iter().map(str::to_string));
        save(file.as_deref(), removed);
    }

    /// Once, before anything is deleted. `is_state_lost`: there was a state.json, and nothing is left of it. `begins_anew`: for
    /// that reason or a damaged file the state has only the defaults. Answers whether the user heard so at an earlier start.
    fn start(&self, data_dir: &Path, state: &Value, is_whole: bool, is_state_lost: bool, begins_anew: bool) -> bool {
        let file = data_dir.join(REMOVED_FILE);
        let read = match read_json_file(&file) {
            JsonRead::Value(raw) => Removed::deserialize(raw).ok(),
            JsonRead::Missing => Some(Removed::default()),
            JsonRead::Failed => None,
        };
        // Its being there says that something may be missing, and one that cannot be read may say that the state was lost.
        let mut removed = read.unwrap_or_else(|| Removed { is_state_lost: true, ..Removed::default() });
        removed.is_state_lost |= is_state_lost;
        if is_whole && !removed.is_state_lost {
            let _ = std::fs::remove_file(&file);
            return false;
        }
        let was_told = std::mem::replace(&mut removed.is_told, begins_anew);
        let kept = ids_of(state);
        // Put back with the file, or its removal was not saved.
        removed.ids.retain(|id| !kept.contains(id.as_str()));
        removed.version = REMOVED_VERSION;
        save(Some(&file), &removed);
        *self.removed.lock() = (Some(file), removed);
        self.may_lack.store(true, Ordering::Relaxed);
        was_told
    }

    #[cfg(test)]
    pub fn set_may_lack(&self) {
        self.may_lack.store(true, Ordering::Relaxed);
    }

    /// Whether what is stored for `id` may be deleted, now that the state does not have it.
    pub fn may_forget(&self, id: &str) -> bool {
        !self.may_lack.load(Ordering::Relaxed) || self.removed.lock().1.ids.contains(id)
    }

    /// Whether a cell that is in no open grid may come back with the damaged state.
    pub fn is_cell_lost(&self, state: &Value, id: &str) -> bool {
        self.may_lack.load(Ordering::Relaxed) && !self.closed_cells.lock().contains(id) && !cells_of(state).contains(id)
    }

    /// Whether a kept copy of state.json has `text` in it, as the folder of a cell that was lost. Reads the copies.
    pub fn is_in_a_copy(&self, data_dir: &Path, text: &str) -> bool {
        let has = |copy: PathBuf| std::fs::read(copy).is_ok_and(|raw| String::from_utf8_lossy(&raw).contains(text));
        self.may_lack.load(Ordering::Relaxed) && !text.is_empty() && backups_of(&data_dir.join(FILE)).any(has)
    }
}

/// One that cannot be written costs only the memory of the next run.
fn save(file: Option<&Path>, removed: &Removed) {
    if let (Some(file), Ok(text)) = (file, serde_json::to_string(removed)) {
        let _ = write_private_file(file, &text);
    }
}

fn ids_of(state: &Value) -> HashSet<&str> {
    let items = LISTS.iter().filter_map(|list| state.pointer(list)?.as_array()).flatten();
    items.filter_map(|item| item.get("id")?.as_str()).collect()
}

/// The cells of the open and of the closed grids.
fn cells_of(state: &Value) -> HashSet<&str> {
    let projects = state.get("projects").and_then(Value::as_array).into_iter().flatten();
    let grids = projects.flat_map(|p| ["tabs", "archive"].into_iter().filter_map(|key| p.get(key)?.as_array())).flatten();
    let cells = grids.filter_map(|grid| grid.get("cells")?.as_array()).flatten();
    cells.filter_map(|cell| cell.get("id")?.as_str()).collect()
}

/// What the start found of state.json: what must not be deleted, and what the user hears. Before anything asks for the ids.
pub fn state_loaded(ctx: &AppContext, saved: &Found) {
    // A copy of an earlier state.json says so too: without one a missing file counts as whole.
    let had_state = !saved.is_whole || KEPT_FOR_IDS.iter().any(|file| ctx.data_dir.join(file).exists());
    let is_lost = saved.is_missing && had_state;
    let begins_anew = is_lost || saved.damage.as_ref().is_some_and(|damage| damage.loss == StateLoss::Fresh);
    let was_told = ctx.saved_ids.start(&ctx.data_dir, &ctx.state.get(), saved.is_whole, is_lost, begins_anew);
    match &saved.damage {
        Some(damage) => tell_state(ctx, damage),
        None if is_lost && !was_told => {
            ctx.crash.warn("state.json and its backup are gone; what other files keep for it stays");
            let copy = newest_backup(&ctx.data_dir.join(FILE)).map(|copy| copy.to_string_lossy().into_owned());
            let key = if copy.is_some() { STATE_GONE_BUT_COPY } else { STATE_GONE_WHOLE };
            let vars = [("file", copy.as_deref().unwrap_or_default())];
            ctx.saved_data_notice(&translate(&crate::lifecycle::language(ctx), key, &vars));
        }
        None => {}
    }
}

/// [`SavedState`] without the state, which the context has.
pub struct Found {
    damage: Option<StateDamage>,
    is_whole: bool,
    is_missing: bool,
}

impl Found {
    pub fn split(saved: SavedState) -> (Value, Found) {
        let SavedState { state, damage, is_whole, is_missing } = saved;
        (state, Found { damage, is_whole, is_missing })
    }
}

/// Tells the user, until they close it, and the log that saved data was damaged and where its copy is.
fn tell(ctx: &AppContext, key: &str, file: &Path) {
    let file = file.to_string_lossy();
    ctx.crash.warn(&format!("saved data could not be read; kept as {file}"));
    ctx.saved_data_notice(&translate(&crate::lifecycle::language(ctx), key, &[("file", &file)]));
}

fn tell_state(ctx: &AppContext, damage: &StateDamage) {
    let key = match damage.loss {
        StateLoss::FromBackup => STATE_FROM_BACKUP,
        StateLoss::GoneFromBackup => STATE_GONE,
        StateLoss::Fresh => STATE_LOST,
        StateLoss::Partly => DATA_PARTLY_LOST,
    };
    tell(ctx, key, &damage.kept);
}

/// `damage`: of the index that was loaded now.
pub fn tell_threads(ctx: &AppContext, damage: Option<&IndexDamage>) {
    let Some(damage) = damage else { return };
    if damage.is_gone {
        ctx.crash.warn("threads.json and its last good version are gone; the files of the threads stay");
        ctx.saved_data_notice(&translate(&crate::lifecycle::language(ctx), THREADS_GONE, &[]));
        return;
    }
    let (key, file) = match (&damage.last_good, damage.partial) {
        (Some(good), false) => (THREADS_LOST_BUT_BAK, good),
        (Some(good), true) => (THREADS_PARTLY_LOST_BUT_BAK, good),
        (None, false) => (THREADS_LOST, &damage.kept),
        (None, true) => (THREADS_PARTLY_LOST, &damage.kept),
    };
    tell(ctx, key, file);
}

/// For a file whose store answers the copy it made at this start.
pub fn tell_partly(ctx: &AppContext, damaged_copy: Option<&Path>) {
    if let Some(copy) = damaged_copy {
        tell(ctx, DATA_PARTLY_LOST, copy);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat_wiring::tests::test_context_with;
    use serde_json::json;
    use unimux_core::dev_overrides::DevOverrides;

    fn state(ids: [&[&str]; 4]) -> Value {
        let [hosts, identities, connections, servers] =
            ids.map(|ids| ids.iter().map(|id| json!({ "id": id })).collect::<Vec<_>>());
        json!({ "version": 1, "projects": [], "sshHosts": hosts, "sshIdentities": identities, "dbConnections": connections,
            "settings": { "language": "en", "mcpServers": servers } })
    }

    #[test]
    fn only_what_was_removed_in_this_run_is_gone_after_a_damaged_state() {
        let all = StateController::new(state([&["h"], &["i"], &["c"], &["s"]]), Arc::new(unimux_state::PassThrough));
        let ids = SavedIds::following(&all);
        assert!(ids.may_forget("lost"), "a whole state knows them all");
        ids.set_may_lack();
        assert!(!ids.may_forget("lost"));
        all.change(|_| Ok(state([&[], &["i"], &[], &["s"]])), None, false).unwrap();
        assert_eq!(["h", "i", "c", "s", "lost"].map(|id| ids.may_forget(id)), [true, false, true, false, false]);
        all.change(|_| Ok(state([&[], &[], &[], &[]])), None, false).unwrap();
        assert_eq!(["h", "i", "c", "s", "lost"].map(|id| ids.may_forget(id)), [true, true, true, true, false]);
    }

    #[test]
    fn what_was_removed_is_still_known_after_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let start = |hosts: &[&str], is_whole: bool| {
            let all = StateController::new(state([hosts, &[], &[], &[]]), Arc::new(unimux_state::PassThrough));
            let ids = SavedIds::following(&all);
            ids.start(dir.path(), &all.get(), is_whole, false, false);
            (all, ids)
        };
        let (all, ids) = start(&["a", "b"], false);
        all.change(|_| Ok(state([&["b"], &[], &[], &[]])), None, false).unwrap();
        assert_eq!(["a", "b", "lost"].map(|id| ids.may_forget(id)), [true, false, false]);
        let (_, ids) = start(&["b"], false);
        assert_eq!(["a", "b", "lost"].map(|id| ids.may_forget(id)), [true, false, false]);
        // The user put a file back that has the host: from now on it can be lost again.
        start(&["a", "b"], false);
        let (_, ids) = start(&["b"], false);
        assert!(!ids.may_forget("a"));
        // The copy of the damaged file is gone.
        let (_, ids) = start(&["b"], true);
        assert!(ids.may_forget("a") && !dir.path().join(REMOVED_FILE).exists());
    }

    /// The history of a host is cleaned with the next command that is recorded, which may be in a later run.
    #[test]
    fn the_history_of_a_removed_host_goes_after_a_restart() {
        use crate::chat_wiring::tests::context_in;

        let ids = [1, 2, 3].map(|n| format!("00000000-0000-4000-8000-00000000000{n}"));
        let [removed, left, lost] = ids.each_ref().map(String::as_str);
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("ssh").join("command_history.json");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        let entries = json!([{ "command": "uptime", "count": 1, "lastUsed": 1 }]);
        let hosts: serde_json::Map<String, Value> = ids.iter().map(|id| (id.clone(), entries.clone())).collect();
        std::fs::write(&file, json!({ "version": 1, "hosts": hosts }).to_string()).unwrap();
        let run = |hosts: &[&str]| {
            let ctx = context_in(dir.path(), DevOverrides::default(), state([hosts, &[], &[], &[]]));
            state_loaded(&ctx, &Found { damage: None, is_whole: false, is_missing: false });
            ctx
        };
        let ctx = run(&[removed, left]);
        ctx.state.change(|_| Ok(state([&[left], &[], &[], &[]])), None, false).unwrap();
        ctx.saver.stop();
        let ctx = run(&[left]);
        assert!(ctx.ssh.history().record(&json!(left), &json!("ls")));
        ctx.ssh.history().flush();
        ctx.saver.stop();
        let saved: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        let has = |id: &str| saved["hosts"].get(id).is_some();
        assert_eq!([has(removed), has(left), has(lost)], [false, true, true]);
    }

    /// Without any state file the passwords and histories say that there was one.
    #[test]
    fn a_state_that_is_gone_without_a_backup_costs_no_secrets() {
        let new = || Found { damage: None, is_whole: true, is_missing: true };
        let ctx = test_context_with(DevOverrides::default(), state([&[], &[], &[], &[]]));
        state_loaded(&ctx, &new());
        assert!(ctx.saved_ids.may_forget("x") && ctx.take_notices("main", 9).is_empty(), "a first start");

        let vault = ctx.data_dir.join("db").join("vault.json");
        std::fs::create_dir_all(vault.parent().unwrap()).unwrap();
        std::fs::write(vault, "{}").unwrap();
        state_loaded(&ctx, &new());
        assert!(!ctx.saved_ids.may_forget("x"));
        let told = ctx.take_notices("main", 9);
        assert!(told.len() == 1 && told[0].contains("passwords"), "{told:?}");
        // Nothing was saved since.
        state_loaded(&ctx, &new());
        assert!(!ctx.saved_ids.may_forget("x") && ctx.take_notices("main", 9).is_empty());
        // The next start reads a good file and knows it all the same.
        state_loaded(&ctx, &Found { is_missing: false, ..new() });
        assert!(!ctx.saved_ids.may_forget("x") && ctx.take_notices("main", 9).is_empty());
        state_loaded(&ctx, &new());
        assert_eq!(ctx.take_notices("main", 9).len(), 1, "lost once more");
    }

    /// One start after another over the files of `dir`: what the user hears, and whether what is kept for a lost id may go.
    fn start_over(dir: &Path) -> (usize, bool) {
        let (told, may_forget) = told_at_start(dir);
        (told.len(), may_forget)
    }

    fn told_at_start(dir: &Path) -> (Vec<String>, bool) {
        use crate::chat_wiring::tests::context_in;
        use unimux_state::store::{LoadOptions, load_saved_state};

        let platform = unimux_state::Platform::current();
        let saved = load_saved_state(dir, platform, &unimux_state::StateNormalizer, &LoadOptions::default());
        let (state, found) = Found::split(saved.unwrap_or_else(|e| panic!("{e}")));
        let ctx = context_in(dir, DevOverrides::default(), state);
        state_loaded(&ctx, &found);
        ctx.saver.stop();
        (ctx.take_notices("main", 9), ctx.saved_ids.may_forget("x"))
    }

    #[test]
    fn a_state_that_is_gone_is_told_and_costs_nothing_beside_an_old_copy() {
        let dir = tempfile::tempdir().unwrap();
        let [file, copy] = [FILE, "state.json.bak-2026-11-01T10-00-00-000Z"].map(|name| dir.path().join(name));
        let empty = state([&[], &[], &[], &[]]).to_string();
        std::fs::write(&copy, &empty).unwrap();
        std::fs::write(dir.path().join("state.json.bak-2026-10-01T10-00-00-000Z"), &empty).unwrap();
        let (told, may_forget) = told_at_start(dir.path());
        assert!(told.len() == 1 && !may_forget);
        assert!(told[0].contains(&*copy.to_string_lossy()), "the newest copy is named: {told:?}");
        assert_eq!(start_over(dir.path()), (0, false), "nothing was saved since");
        // Without the copy the later starts still know.
        std::fs::write(&file, &empty).unwrap();
        backups_of(&file).for_each(|copy| std::fs::remove_file(copy).unwrap());
        assert_eq!(start_over(dir.path()), (0, false));

        // A damaged file is told by its own notice: the start after it finds no file, for it was moved away.
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(FILE), "{ half").unwrap();
        assert_eq!([start_over(dir.path()), start_over(dir.path())], [(1, false), (0, false)]);
    }

    #[test]
    fn what_was_removed_cannot_be_read_so_nothing_is_deleted() {
        for damaged in ["{ half", r#"{"isStateLost":1}"#] {
            let dir = tempfile::tempdir().unwrap();
            std::fs::write(dir.path().join(FILE), state([&[], &[], &[], &[]]).to_string()).unwrap();
            assert_eq!(start_over(dir.path()), (0, true));
            std::fs::write(dir.path().join(REMOVED_FILE), damaged).unwrap();
            assert_eq!([start_over(dir.path()), start_over(dir.path())], [(0, false); 2], "{damaged}");
        }
    }

    #[test]
    fn a_connection_this_build_cannot_read_keeps_its_password() {
        use unimux_state::store::{LoadOptions, load_saved_state};

        const ID: &str = "00000000-0000-4000-8000-000000000001";
        let dir = tempfile::tempdir().unwrap();
        let text = json!({ "version": 1, "projects": [], "dbConnections": [{ "id": ID, "kind": "of a newer unimux" }] });
        std::fs::write(dir.path().join(FILE), text.to_string()).unwrap();
        let platform = unimux_state::Platform::current();
        let saved = load_saved_state(dir.path(), platform, &unimux_state::StateNormalizer, &LoadOptions::default());
        let (state, found) = Found::split(saved.unwrap_or_else(|e| panic!("{e}")));
        let ctx = test_context_with(DevOverrides::default(), state);
        state_loaded(&ctx, &found);
        assert!(!ctx.saved_ids.may_forget(ID));
        assert_eq!(ctx.hand_over_notices("main", 9).iter().map(|n| n.saved_data).collect::<Vec<_>>(), [true]);
    }

    /// The damaged file in the place of the list would only be damaged again.
    #[tokio::test]
    async fn the_notice_of_a_damaged_thread_list_names_the_last_good_one() {
        for (damaged, has_good) in [("{ half", true), ("{ half", false), (r#"{"version":1,"threads":[{"id":"x"}]}"#, true)] {
            let ctx = test_context_with(DevOverrides::default(), state([&[], &[], &[], &[]]));
            let index = ctx.data_dir.join("chat").join("threads.json");
            std::fs::create_dir_all(index.parent().unwrap()).unwrap();
            std::fs::write(&index, damaged).unwrap();
            let good = r#"{"version":1,"threads":[]}"#;
            if has_good {
                std::fs::write(index.with_file_name("threads.json.bak"), good).unwrap();
            }
            let chat = crate::chat_wiring::ensure_chat(&ctx);
            let [told] = &ctx.take_notices("main", 9)[..] else { panic!("one notice") };
            let damage = chat.index_damage().unwrap();
            let (named, holds) = if has_good { (damage.last_good.as_ref().unwrap(), good) } else { (&damage.kept, damaged) };
            assert!(told.contains(&format!("{}.", named.display())), "{told}");
            assert_eq!(told.contains("last good list"), has_good, "{told}");
            assert_eq!(std::fs::read_to_string(named).unwrap(), holds);
        }
    }

    /// As after the first session, which leaves no last good list.
    #[tokio::test]
    async fn a_thread_list_that_is_gone_is_told_and_costs_no_waiting_message() {
        let ctx = test_context_with(DevOverrides::default(), state([&[], &[], &[], &[]]));
        let queue = ctx.data_dir.join("chat").join("queues").join("00000000-0000-4000-8000-000000000001.json");
        std::fs::create_dir_all(queue.parent().unwrap()).unwrap();
        std::fs::write(&queue, "{}").unwrap();
        crate::chat_wiring::ensure_chat(&ctx);
        let told = ctx.take_notices("main", 9);
        assert!(told.len() == 1 && told[0].contains("list of threads was missing"), "{told:?}");
        assert!(queue.exists());
    }

    #[test]
    fn the_histories_of_a_lost_host_and_connection_stay() {
        const ID: &str = "00000000-0000-4000-8000-000000000001";
        for may_lack in [false, true] {
            let ctx = test_context_with(DevOverrides::default(), state([&[], &[], &[], &[]]));
            let file = ctx.data_dir.join("ssh").join("command_history.json");
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            let entry = json!({ "command": "uptime", "count": 1, "lastUsed": 1 });
            std::fs::write(&file, json!({ "version": 1, "hosts": { ID: [entry] } }).to_string()).unwrap();
            if may_lack {
                ctx.saved_ids.set_may_lack();
            }
            let counts = ctx.ssh.history().counts();
            assert_eq!(counts.contains_key(ID), may_lack, "{counts:?}");
            assert_eq!(crate::commands::db::keeps_history(&ctx, ID), may_lack);
        }
    }

    #[tokio::test]
    async fn each_damaged_file_is_told_where_it_is_read() {
        let ctx = test_context_with(DevOverrides::default(), state([&[], &[], &[], &[]]));
        for file in [
            "chat/threads.json",
            "chat/channels.json",
            "chat/conductor.json",
            "automation/routines.json",
            "automation/workflows.json",
            "automation/waits.json",
        ] {
            let file = ctx.data_dir.join(file);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, "{ half").unwrap();
        }
        crate::chat_wiring::ensure_chat(&ctx);
        crate::commands::chat::channel_store(&ctx);
        crate::routines::waits::left_open(&ctx);
        crate::routines::RoutineService::ensure(&ctx);
        let told = ctx.take_notices("main", 9);
        for file in ["threads.json", "channels.json", "conductor.json", "routines.json", "workflows.json", "waits.json"] {
            assert_eq!(told.iter().filter(|text| text.contains(file)).count(), 1, "{file}: {told:?}");
        }
    }

    #[test]
    fn the_user_hears_of_damaged_data_and_where_its_copy_is() {
        let ctx = test_context_with(DevOverrides::default(), state([&[], &[], &[], &[]]));
        let kept = ctx.data_dir.join("state.json.bak-1");
        tell_state(&ctx, &StateDamage { kept: kept.clone(), loss: StateLoss::FromBackup });
        tell_partly(&ctx, None);
        tell_partly(&ctx, Some(&kept));
        let told = ctx.take_notices("main", 9);
        assert_eq!(told.len(), 2);
        assert!(told.iter().all(|text| text.contains(&*kept.to_string_lossy()) && !text.contains("uszkodz")), "{told:?}");
    }
}
