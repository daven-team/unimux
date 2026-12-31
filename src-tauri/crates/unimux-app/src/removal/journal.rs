//! A removal under way, on the disk: `<data>/chat/removals/<id>.json`. It is written before the first thing goes and deleted
//! after the last one.
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use unimux_core::atomic_write::{AtomicWriteOptions, atomic_write};

use super::plan::Plan;

const VERSION: u32 = 1;
/// A file that another program holds may be free at the next start; one that never is does not keep the list for ever.
const MAX_TRIES: u32 = 5;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Stage {
    /// Nothing went yet; the file of the agent goes next.
    Begun,
    /// It is gone, so everything else follows.
    Agreed,
    /// Only the chats are left.
    Chats,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    version: u32,
    stage: Stage,
    keep_chats: bool,
    #[serde(default)]
    tries: u32,
    plan: Plan,
}

#[derive(Debug)]
pub struct Journal {
    path: PathBuf,
    record: Record,
}

fn folder(data_dir: &Path) -> PathBuf {
    data_dir.join("chat").join("removals")
}

impl Journal {
    /// Written through to the disk when it is there. Without a file of an agent the first deletion follows at once.
    pub fn begin(data_dir: &Path, plan: Plan, keep_chats: bool) -> io::Result<Journal> {
        let dir = folder(data_dir);
        std::fs::create_dir_all(&dir)?;
        let stage = if plan.file.is_some() { Stage::Begun } else { Stage::Agreed };
        let record = Record { version: VERSION, stage, keep_chats, tries: 0, plan };
        let journal = Journal { path: dir.join(format!("{}.json", uuid::Uuid::new_v4())), record };
        journal.write()?;
        Ok(journal)
    }

    fn write(&self) -> io::Result<()> {
        atomic_write(&self.path, &serde_json::to_vec(&self.record)?, &AtomicWriteOptions::default())
    }

    fn files(data_dir: &Path) -> impl Iterator<Item = PathBuf> {
        let entries = std::fs::read_dir(folder(data_dir)).into_iter().flatten().flatten();
        entries.map(|entry| entry.path()).filter(|path| path.extension().is_some_and(|ext| ext == "json"))
    }

    pub fn is_any(data_dir: &Path) -> bool {
        Self::files(data_dir).next().is_some()
    }

    /// Those an earlier run left. One that cannot be read or is of a newer unimux stays where it is and does nothing.
    pub fn open_ones(data_dir: &Path) -> Vec<Journal> {
        let read = |path: PathBuf| {
            let record: Record = serde_json::from_slice(&std::fs::read(&path).ok()?).ok()?;
            (record.version == VERSION).then_some(Journal { path, record })
        };
        Self::files(data_dir).filter_map(read).collect()
    }

    pub fn plan(&self) -> &Plan {
        &self.record.plan
    }

    pub fn keeps_chats(&self) -> bool {
        self.record.keep_chats
    }

    pub fn stage(&self) -> Stage {
        self.record.stage
    }

    /// When it cannot be written, the next start does the last part again, which does no harm.
    pub fn reach(&mut self, stage: Stage) {
        self.record.stage = stage;
        let _ = self.write();
    }

    /// Whether the file of the agent went; `None` when nobody can say: its drive may be away.
    pub fn is_file_gone(&self) -> Option<bool> {
        let Some(file) = &self.record.plan.file else { return Some(true) };
        match file.path.try_exists() {
            Ok(false) if file.path.parent().is_some_and(Path::is_dir) => Some(true),
            Ok(true) => Some(false),
            _ => None,
        }
    }

    /// Files are left: the next start tries those once more. What a provider or Git was asked for is not asked again.
    pub fn try_again(mut self) {
        self.record.tries += 1;
        self.record.plan.chats.sessions.clear();
        self.record.plan.chats.worktrees.clear();
        if self.record.tries >= MAX_TRIES || self.write().is_err() {
            self.drop_it();
        }
    }

    pub fn drop_it(&self) {
        let _ = unimux_chat::store::retry_transient(|| std::fs::remove_file(&self.path));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use unimux_chat::RemovalTarget;

    fn plan(file: Option<&Path>) -> Plan {
        let file = file.map(|path| super::super::plan::AgentFile { path: path.into(), hash: "h".into() });
        Plan { target: RemovalTarget::AgentRef("unimux:a".into()), file, chats: Default::default(), rest: Default::default() }
    }

    #[test]
    fn it_is_there_until_it_is_dropped_and_not_for_ever() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!Journal::is_any(dir.path()));
        let mut journal = Journal::begin(dir.path(), plan(None), true).unwrap();
        assert_eq!(journal.stage(), Stage::Agreed, "no file of an agent goes first");
        journal.reach(Stage::Chats);
        for tries in 1..=MAX_TRIES {
            let mut found = Journal::open_ones(dir.path());
            assert_eq!(found.len(), 1, "{tries}");
            assert!(found[0].stage() == Stage::Chats && found[0].keeps_chats());
            found.remove(0).try_again();
        }
        assert!(!Journal::is_any(dir.path()));
    }

    #[test]
    fn a_file_on_a_drive_that_is_away_is_not_gone() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("agents").join("a.md");
        let journal = Journal::begin(dir.path(), plan(Some(&file)), false).unwrap();
        assert_eq!((journal.stage(), journal.is_file_gone()), (Stage::Begun, None));
        std::fs::create_dir(file.parent().unwrap()).unwrap();
        assert_eq!(journal.is_file_gone(), Some(true));
        std::fs::write(&file, "x").unwrap();
        assert_eq!(journal.is_file_gone(), Some(false));
    }

    #[test]
    fn one_of_a_newer_unimux_does_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let journal = Journal::begin(dir.path(), plan(None), false).unwrap();
        let text = std::fs::read_to_string(&journal.path).unwrap().replace("\"version\":1", "\"version\":2");
        std::fs::write(&journal.path, text).unwrap();
        assert!(Journal::open_ones(dir.path()).is_empty() && Journal::is_any(dir.path()));
    }
}
