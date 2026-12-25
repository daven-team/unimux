//! What archiving a thread leaves on disk, by hand and by the daily pass.
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use unimux_chat::testing::{FakeDeps, ScriptedFactory, input, pid};
use unimux_chat::{AdapterCaps, ChatService, SendMode, StartThreadRequest, ThreadFilter, ThreadId, ThreadStatus};

const DAY: Duration = Duration::from_secs(86_400);

struct Harness {
    service: Arc<ChatService>,
    data_dir: tempfile::TempDir,
}

impl Harness {
    fn new(archive_after_days: u32) -> Harness {
        let data_dir = tempfile::tempdir().unwrap();
        let deps = FakeDeps::default().with_settings(|s| s.archive_after_days = archive_after_days);
        let factory = ScriptedFactory::new(AdapterCaps::all());
        let service = ChatService::with_factory(Arc::new(deps), data_dir.path().to_path_buf(), factory);
        Harness { service, data_dir }
    }

    /// A thread that finished one turn, with the files its session left.
    async fn start_and_send(&self) -> ThreadId {
        let request = StartThreadRequest { project_id: "p1".into(), provider: Some(pid("claude")), ..Default::default() };
        let thread = self.service.start(request).await.unwrap().id;
        self.service.send(&thread, input("hi"), SendMode::Queue).await.unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        for file in self.files(&thread) {
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, "x").unwrap();
        }
        thread
    }

    fn files(&self, thread: &ThreadId) -> [PathBuf; 2] {
        let chat = self.data_dir.path().join("chat");
        [chat.join("mcp").join(format!("{thread}.json")), chat.join("prompts").join(format!("{thread}.md"))]
    }

    fn has_files(&self, thread: &ThreadId) -> bool {
        self.files(thread).iter().any(|f| f.exists())
    }

    fn open_threads(&self) -> Vec<ThreadId> {
        self.service.list(&ThreadFilter::default()).into_iter().map(|t| t.id).collect()
    }
}

#[tokio::test(start_paused = true)]
async fn archive_removes_the_mcp_config_and_prompt_files() {
    let h = Harness::new(14);
    let thread = h.start_and_send().await;
    assert!(h.has_files(&thread));
    h.service.archive(&thread, true).await.unwrap();
    assert!(!h.has_files(&thread));
}

#[tokio::test(start_paused = true)]
async fn the_daily_pass_archives_threads_that_went_idle_while_the_app_ran() {
    let h = Harness::new(1);
    h.service.startup_sweep();
    h.service.draft_threads("main", Vec::new());
    let old = h.start_and_send().await;
    tokio::time::sleep(DAY + DAY / 2).await;
    let fresh = h.start_and_send().await;
    assert_eq!(h.open_threads().len(), 2);
    tokio::time::sleep(DAY).await;
    assert_eq!(h.open_threads(), std::slice::from_ref(&fresh));
    assert!(!h.has_files(&old) && h.has_files(&fresh));
    let all = h.service.list(&ThreadFilter { include_archived: true, ..Default::default() });
    let archived = all.iter().find(|t| t.id == old).unwrap();
    assert_eq!((archived.archived, archived.status), (true, ThreadStatus::Stopped));
}
