//! The main chat of an agent: one open chat for each project it was talked to in, the one a click on the agent opens. All its
//! other chats are threads. Whoever wants "the chat of an agent" asks here; the window has the same rules in
//! `src/shared/chatList.ts` (`mainChatIn`, `mainChatOf`).
use std::cmp::Reverse;
use std::collections::HashMap;

use crate::store::ThreadIndex;
use crate::thread::ChatThread;

/// The project an agent belongs to and works in, of `project:<id>:<name>`.
fn home_of(agent: &str) -> Option<&str> {
    agent.strip_prefix("project:")?.rsplit_once(':').map(|(project, _)| project)
}

fn is_main_of(t: &ChatThread, agent: &str) -> bool {
    t.is_main && !t.archived && t.agent_ref == agent
}

/// The main chat of `agent` in `project`; `None` while it has none there.
pub fn main_chat_in<'a>(threads: impl IntoIterator<Item = &'a ChatThread>, agent: &str, project: &str) -> Option<&'a ChatThread> {
    threads.into_iter().find(|t| is_main_of(t, agent) && t.project_id == project)
}

/// The main chat a click on `agent` opens: the one in its own project, else in the active one, else in the one its file
/// names (`home`), else the one used last.
pub fn main_chat_of<'a>(
    threads: impl IntoIterator<Item = &'a ChatThread>,
    agent: &str,
    active_project: Option<&str>,
    home: Option<&str>,
) -> Option<&'a ChatThread> {
    let mut mains: Vec<&ChatThread> = threads.into_iter().filter(|t| is_main_of(t, agent)).collect();
    if let Some(own) = home_of(agent) {
        return mains.into_iter().find(|t| t.project_id == own);
    }
    mains.sort_by(|a, b| b.ordered_at().cmp(&a.ordered_at()).then_with(|| a.id.cmp(&b.id)));
    let main_in = |project: Option<&str>| mains.iter().find(|t| Some(t.project_id.as_str()) == project);
    main_in(active_project).or_else(|| main_in(home)).or(mains.first()).copied()
}

/// Whether the user began the chat or went on with it, by themselves and not in a group or for an automation.
fn may_be_main(t: &ChatThread) -> bool {
    !t.archived && t.channel_id.is_none() && t.automation.is_none() && (t.spawn.is_none() || t.user_wrote)
}

/// Chats of builds that had no main chat, once: of each agent the newest open one in each project becomes it. Nothing else
/// changes, and what the user puts away later is not replaced behind their back.
pub(crate) fn settle_mains(index: &ThreadIndex) {
    if index.mains_settled() {
        return;
    }
    let threads = index.all();
    let mut newest: HashMap<(&str, &str), &ChatThread> = HashMap::new();
    for t in threads.iter().filter(|t| may_be_main(t)) {
        let place = newest.entry((&t.agent_ref, &t.project_id)).or_insert(t);
        let rank = |t: &ChatThread| (t.is_main, t.ordered_at(), Reverse(t.id.0.clone()));
        if rank(t) > rank(place) {
            *place = t;
        }
    }
    for t in newest.values().filter(|t| !t.is_main) {
        index.update(&t.id, |t| t.is_main = true);
    }
    index.set_mains_settled();
    if !threads.is_empty() {
        index.schedule_save();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ids::ThreadId;
    use crate::orchestration::AutomationOrigin;
    use crate::store::ChatDirs;
    use crate::store::test_support::{scratch, thread};
    use crate::thread::ThreadSpawn;

    fn chat(id: &str, agent: &str, project: &str, at: i64) -> ChatThread {
        ChatThread { agent_ref: agent.into(), project_id: project.into(), updated_at: at, is_main: false, ..thread(id) }
    }

    fn mains(dirs: &ChatDirs, index: &ThreadIndex) -> Vec<String> {
        index.flush().unwrap();
        let read = ThreadIndex::load(dirs);
        assert!(read.mains_settled());
        let mut ids: Vec<String> = read.all().into_iter().filter(|t| t.is_main).map(|t| t.id.0).collect();
        ids.sort();
        ids
    }

    #[test]
    fn of_the_chats_of_an_older_build_the_newest_of_each_agent_and_project_becomes_the_main_one_once() {
        let (dirs, _) = scratch();
        let index = ThreadIndex::load(&dirs);
        let spawned = |id: &str, wrote| ChatThread {
            spawn: Some(ThreadSpawn { by_thread_id: None, by_cell_id: None, depth: 1, at: 1 }),
            user_wrote: wrote,
            ..chat(id, "unimux:c", "p", 9)
        };
        for t in [
            chat("a1", "unimux:a", "p", 1),
            chat("a2", "unimux:a", "p", 3),
            chat("a3", "unimux:a", "p", 2),
            chat("a4", "unimux:a", "q", 1),
            ChatThread { archived: true, ..chat("b1", "unimux:b", "p", 5) },
            spawned("c1", false),
            ChatThread { updated_at: 4, ..spawned("c2", true) },
            ChatThread { channel_id: Some("g".into()), ..chat("d1", "unimux:d", "p", 1) },
            ChatThread {
                automation: Some(AutomationOrigin::Routine { routine_id: "r".into(), run_id: "u".into() }),
                ..chat("e1", "unimux:e", "p", 1)
            },
        ] {
            index.upsert(t);
        }
        let before = index.all();
        settle_mains(&index);
        assert_eq!(mains(&dirs, &index), ["a2", "a4", "c2"]);
        // Nothing else of them changed, and all are still there.
        let plain =
            |threads: Vec<ChatThread>| threads.into_iter().map(|t| ChatThread { is_main: false, ..t }).collect::<Vec<_>>();
        assert_eq!(plain(index.all()), plain(before));

        // The user put it away: the next start leaves it at that.
        index.update(&ThreadId("a2".into()), |t| (t.is_main, t.archived) = (false, true));
        index.flush().unwrap();
        let next = ThreadIndex::load(&dirs);
        settle_mains(&next);
        assert_eq!(mains(&dirs, &next), ["a4", "c2"]);
    }

    #[test]
    fn what_1_3_0_drops_comes_back_and_the_main_chat_stays_the_one_it_was() {
        let (dirs, _) = scratch();
        let index = ThreadIndex::load(&dirs);
        index.upsert(ChatThread { is_main: true, ..chat("main", "unimux:a", "p", 1) });
        index.upsert(ChatThread { account_group: Some("g".into()), adopted: true, ..chat("newer", "unimux:a", "p", 2) });
        index.set_mains_settled();
        index.flush().unwrap();
        let mut saved: serde_json::Value = serde_json::from_slice(&std::fs::read(dirs.threads_json()).unwrap()).unwrap();
        saved.as_object_mut().unwrap().remove("mainsSettled");
        for t in saved["threads"].as_array_mut().unwrap() {
            for field in ["isMain", "accountGroup", "adopted"] {
                t.as_object_mut().unwrap().remove(field);
            }
        }
        std::fs::write(dirs.threads_json(), saved.to_string()).unwrap();
        let back = ThreadIndex::load(&dirs);
        settle_mains(&back);
        assert_eq!(mains(&dirs, &back), ["main"]);
        let newer = back.get(&ThreadId("newer".into())).unwrap();
        assert_eq!((newer.account_group.as_deref(), newer.adopted), (Some("g"), true));
    }

    #[test]
    fn a_click_opens_the_main_chat_of_the_active_project_else_the_one_used_last() {
        let main = |id: &str, agent: &str, project: &str, at| ChatThread { is_main: true, ..chat(id, agent, project, at) };
        let own = "project:q:doc";
        let threads = [
            chat("newest", "unimux:a", "p", 99),
            main("p", "unimux:a", "p", 1),
            main("q", "unimux:a", "q", 5),
            ChatThread { archived: true, ..main("r", "unimux:a", "r", 50) },
            main("doc", own, "q", 1),
        ];
        let of = |agent: &str, active| main_chat_of(&threads, agent, active, None).map(|t| t.id.0.as_str());
        assert_eq!(
            [of("unimux:a", Some("p")), of("unimux:a", Some("r")), of("unimux:a", None)],
            [Some("p"), Some("q"), Some("q")]
        );
        let at_home = |active| main_chat_of(&threads, "unimux:a", active, Some("p")).map(|t| t.id.0.as_str());
        assert_eq!([at_home(None), at_home(Some("q"))], [Some("p"), Some("q")]);
        assert_eq!((of(own, Some("p")), of("unimux:b", Some("p"))), (Some("doc"), None));
        assert_eq!(main_chat_in(&threads, "unimux:a", "r").map(|t| &t.id), None);
    }
}
