//! Saved data that could not be read: what the user hears about it, and what must not be deleted because of it.
//!
//! What is stored under the ids of state.json (secrets, command and query histories) goes when its host, connection or
//! server does. With a state.json that lost some of them, that would delete what the user never removed.

use std::collections::HashSet;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use parking_lot::Mutex;
use serde_json::Value;
use unimux_chat::ChatService;
use unimux_core::i18n::translate;
use unimux_state::StateController;
use unimux_state::store::StateDamage;

use crate::context::AppContext;

// Polish keys of `src/shared/savedDataMessages.ts`.
pub const STATE_FROM_BACKUP: &str =
    "Plik z projektami i ustawieniami był uszkodzony, więc unimux wczytał ostatnią kopię zapasową. Uszkodzony plik to {file}.";
pub const STATE_LOST: &str =
    "Plik z projektami i ustawieniami był uszkodzony, więc unimux zaczyna od nowa. Uszkodzony plik to {file}.";
pub const THREADS_LOST: &str =
    "Nie udało się odczytać listy wątków, więc jest pusta. Rozmowy zostały na dysku, a kopia listy to {file}.";
pub const THREADS_PARTLY_LOST: &str =
    "Nie udało się odczytać części listy wątków. Rozmowy zostały na dysku, a kopia listy to {file}.";
pub const DATA_PARTLY_LOST: &str = "Część zapisanych danych była uszkodzona i może jej brakować. Kopia pliku to {file}.";

/// The lists of state.json with something stored under their ids.
const LISTS: [&str; 4] = ["/sshHosts", "/sshIdentities", "/dbConnections", "/settings/mcpServers"];

/// Which ids of state.json are really gone.
#[derive(Default)]
pub struct SavedIds {
    /// state.json was damaged, now or at an earlier start (`SavedState::is_whole`).
    may_lack: AtomicBool,
    /// While `may_lack`: what was removed in this run.
    removed: Mutex<HashSet<String>>,
}

impl SavedIds {
    /// Follows the changes of the state. Before anything that asks [`SavedIds::may_forget`] in a hook of its own.
    pub fn following(state: &StateController) -> Arc<SavedIds> {
        let ids = Arc::new(SavedIds::default());
        let follower = ids.clone();
        state.on_change(move |change| {
            if follower.may_lack.load(Ordering::Relaxed) {
                let kept = ids_of(&change.snapshot.state);
                let gone = ids_of(change.previous).into_iter().filter(|id| !kept.contains(id)).map(str::to_string);
                follower.removed.lock().extend(gone);
            }
        });
        ids
    }

    /// state.json may lack what the user never removed.
    pub fn set_may_lack(&self) {
        self.may_lack.store(true, Ordering::Relaxed);
    }

    /// Whether what is stored for `id` may be deleted, now that the state does not have it.
    pub fn may_forget(&self, id: &str) -> bool {
        !self.may_lack.load(Ordering::Relaxed) || self.removed.lock().contains(id)
    }
}

fn ids_of(state: &Value) -> HashSet<&str> {
    let items = LISTS.iter().filter_map(|list| state.pointer(list)?.as_array()).flatten();
    items.filter_map(|item| item.get("id")?.as_str()).collect()
}

/// Tells the user in a toast, and the log, that saved data was damaged and where its copy is.
pub fn tell(ctx: &AppContext, key: &str, file: &Path) {
    let file = file.to_string_lossy();
    ctx.crash.warn(&format!("saved data could not be read; kept as {file}"));
    ctx.app_notice(&translate(&crate::lifecycle::language(ctx), key, &[("file", &file)]));
}

pub fn tell_state(ctx: &AppContext, damage: &StateDamage) {
    tell(ctx, if damage.from_backup { STATE_FROM_BACKUP } else { STATE_LOST }, &damage.kept);
}

pub fn tell_threads(ctx: &AppContext, chat: &ChatService) {
    if let Some(damage) = chat.index_damage() {
        tell(ctx, if damage.partial { THREADS_PARTLY_LOST } else { THREADS_LOST }, &damage.kept);
    }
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
        for file in ["threads.json", "channels.json", "routines.json", "workflows.json", "waits.json"] {
            assert_eq!(told.iter().filter(|text| text.contains(file)).count(), 1, "{file}: {told:?}");
        }
    }

    #[test]
    fn the_user_hears_of_damaged_data_and_where_its_copy_is() {
        let ctx = test_context_with(DevOverrides::default(), state([&[], &[], &[], &[]]));
        let kept = ctx.data_dir.join("state.json.bak-1");
        tell_state(&ctx, &StateDamage { kept: kept.clone(), from_backup: true });
        tell_partly(&ctx, None);
        tell_partly(&ctx, Some(&kept));
        let told = ctx.take_notices("main", 9);
        assert_eq!(told.len(), 2);
        assert!(told.iter().all(|text| text.contains(&*kept.to_string_lossy()) && !text.contains("uszkodz")), "{told:?}");
    }
}
