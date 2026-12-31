//! Removing an agent or a chat for good, with all that is its own. The order of the work: [`plan`] lists by name what goes and what
//! stays, the user sees it ([`Plan::facts`]) and agrees to that very list, and [`remove`] carries it out. When there is more by
//! then, nothing is removed and the question comes again. The list is on the disk while it is carried out ([`journal`]), so an
//! end of unimux in the middle leaves the agent whole or the next start finishes it ([`finish_left`]).
//!
//! What becomes of each kind of data is said in one place: `unimux_chat::removal::kinds`.
use std::sync::Arc;

use parking_lot::Mutex;
use unimux_catalog::{AgentScope, CatalogErrorCode, parse_agent_ref};
use unimux_chat::{
    ChatError, ChatErrorCode, ChatService, NamedRow, RemovalAnswer, RemovalChoice, RemovalFacts, RemovalLeft, RemovalTarget,
};
use unimux_core::features::FeatureId;

use crate::catalog_wiring::{emit_changed, ensure_catalog};
use crate::commands::catalog::with_bin;
use crate::context::AppContext;
use journal::{Journal, Stage};
use plan::{AgentFile, Plan};

mod journal;
mod plan;
mod steps;

/// How many questions may be open at once; the oldest one is asked again.
const MAX_ASKED: usize = 8;

/// The lists the user was asked about (`AppContext::removals`).
#[derive(Default)]
pub struct Removals {
    asked: Mutex<Vec<(String, Plan)>>,
    /// One removal at a time.
    one: tokio::sync::Mutex<()>,
}

impl Removals {
    /// Keeps the list until the user answers, and says what the question tells.
    fn ask(&self, plan: Plan) -> RemovalFacts {
        let name = uuid::Uuid::new_v4().to_string();
        let facts = RemovalFacts { plan: name.clone(), ..plan.facts() };
        let mut asked = self.asked.lock();
        if asked.len() == MAX_ASKED {
            asked.remove(0);
        }
        asked.push((name, plan));
        facts
    }

    fn asked(&self, name: &str) -> Option<Plan> {
        self.asked.lock().iter().find(|(of, _)| of == name).map(|(_, plan)| plan.clone())
    }

    fn forget(&self, name: &str) {
        self.asked.lock().retain(|(of, _)| of != name);
    }
}

fn failed(message: impl Into<String>) -> ChatError {
    ChatError::new(ChatErrorCode::Failed, message)
}

/// Runs `f`, which reads or writes files, on the blocking pool.
async fn on_disk<T: Send + 'static>(
    ctx: &Arc<AppContext>,
    f: impl FnOnce(&Arc<AppContext>) -> T + Send + 'static,
) -> Result<T, ChatError> {
    let ctx = ctx.clone();
    tokio::task::spawn_blocking(move || f(&ctx)).await.map_err(|_| failed("the removal stopped"))
}

/// What the question tells. Changes nothing.
pub async fn facts(ctx: &Arc<AppContext>, chat: &ChatService, target: &RemovalTarget) -> Result<RemovalFacts, ChatError> {
    Ok(ctx.removals.ask(Plan::make(ctx, chat, target).await?))
}

/// Removes what the user agreed to.
pub async fn remove(
    ctx: &Arc<AppContext>,
    chat: &ChatService,
    target: &RemovalTarget,
    choice: &RemovalChoice,
) -> Result<RemovalAnswer, ChatError> {
    remove_with(ctx, chat, target, choice, &|| {}).await
}

/// [`remove`]; `step` is called between any two things it does (tests).
async fn remove_with(
    ctx: &Arc<AppContext>,
    chat: &ChatService,
    target: &RemovalTarget,
    choice: &RemovalChoice,
    step: &(dyn Fn() + Sync),
) -> Result<RemovalAnswer, ChatError> {
    let _one = ctx.removals.one.lock().await;
    // From here on nothing new begins there.
    let _hold = chat.hold_for_removal(target)?;
    let now = Plan::make(ctx, chat, target).await?;
    let agreed = ctx.removals.asked(&choice.plan).filter(|agreed| agreed.target == *target);
    ctx.removals.forget(&choice.plan);
    if !agreed.as_ref().is_some_and(|agreed| !now.has_more_than(agreed)) {
        return Ok(RemovalAnswer::Changed(Box::new(ctx.removals.ask(now))));
    }
    chat.halt_chats(&now.chats).await;
    step();
    let keep_chats = choice.keep_chats || now.chats.only_archive;
    let (dir, plan) = (ctx.data_dir.clone(), now.clone());
    let mut journal = on_disk(ctx, move |_| Journal::begin(&dir, plan, keep_chats)).await?.map_err(|e| failed(e.to_string()))?;
    step();
    if let (RemovalTarget::AgentRef(agent), Some(file)) = (target, now.file.clone()) {
        let (agent, for_good) = (agent.clone(), choice.is_for_good);
        let path = file.path.clone();
        match on_disk(ctx, move |ctx| delete_file(ctx, &agent, &file, for_good)).await? {
            Ok(()) => step(),
            Err(code) => {
                journal.drop_it();
                return match code {
                    CatalogErrorCode::NoBin => {
                        // The same list, once the user agreed to that too.
                        ctx.removals.asked.lock().push((choice.plan.clone(), now));
                        Ok(RemovalAnswer::NoBin(path.to_string_lossy().into_owned()))
                    }
                    CatalogErrorCode::Conflict => {
                        let now = Plan::make(ctx, chat, target).await?;
                        Ok(RemovalAnswer::Changed(Box::new(ctx.removals.ask(now))))
                    }
                    code => Err(failed(format!("the file of the agent is still there: {code:?}"))),
                };
            }
        }
    }
    journal.reach(Stage::Agreed);
    step();
    Ok(RemovalAnswer::Left(finish(ctx, chat, journal, step).await))
}

/// The file of the agent goes to the bin, or for good once the user agreed to that. One that is gone already is fine.
fn delete_file(ctx: &Arc<AppContext>, agent: &str, file: &AgentFile, for_good: bool) -> Result<(), CatalogErrorCode> {
    let store = ensure_catalog(ctx);
    match with_bin(ctx, for_good, |bin| store.delete_agent(agent, &file.hash, bin)) {
        Err(e) if e.code != CatalogErrorCode::NotFound => Err(e.code),
        _ => {
            emit_changed(ctx);
            Ok(())
        }
    }
}

/// Everything after the file of the agent. Each part may run again. Answers what is still there.
async fn finish(ctx: &Arc<AppContext>, chat: &ChatService, mut journal: Journal, step: &(dyn Fn() + Sync)) -> Vec<RemovalLeft> {
    let (plan, keep_chats) = (journal.plan().clone(), journal.keeps_chats());
    let mut left = Vec::new();
    if journal.stage() != Stage::Chats {
        left.extend(steps::automations(ctx, &plan, keep_chats, step).await);
        left.extend(steps::leave_groups(ctx, chat, &plan, step).await);
        steps::settings(ctx, &plan, step).await;
        journal.reach(Stage::Chats);
        step();
    }
    if keep_chats {
        for known in &plan.chats.chats {
            // One that is not there any more is as good as put away.
            if chat.thread(&known.id).is_some_and(|t| !t.archived) && chat.archive(&known.id, true).await.is_err() {
                left.push(steps::left_file(known.id.0.clone()));
            }
            step();
        }
    } else {
        left.extend(chat.erase_chats(&plan.chats, step).await);
    }
    step();
    let is_file = |row: &RemovalLeft| row.kind == unimux_chat::removal::LeftKind::File;
    if !keep_chats && left.iter().any(is_file) {
        journal.try_again()
    } else {
        journal.drop_it()
    }
    left
}

/// The removals an earlier run of unimux did not finish. What they remove is held from here on.
pub struct LeftOver(Vec<(Journal, Option<unimux_chat::service::RemovalHold>)>);

/// Before the first turn of this run. Reads the folder of the journals.
pub fn hold_left(ctx: &AppContext, chat: &ChatService) -> LeftOver {
    let open = Journal::open_ones(&ctx.data_dir).into_iter().filter_map(|journal| {
        // The file of the agent is still there: nothing was removed.
        if journal.stage() == Stage::Begun && !journal.is_file_gone()? {
            journal.drop_it();
            return None;
        }
        let hold = chat.hold_for_removal(&journal.plan().target).ok();
        Some((journal, hold))
    });
    LeftOver(open.collect())
}

/// Finishes them.
pub fn finish_left(ctx: &Arc<AppContext>, chat: &Arc<ChatService>, left: LeftOver) {
    if left.0.is_empty() {
        return;
    }
    let (ctx, chat) = (ctx.clone(), chat.clone());
    tokio::spawn(async move {
        let _one = ctx.removals.one.lock().await;
        for (journal, _hold) in left.0 {
            let rows = finish(&ctx, &chat, journal, &|| {}).await;
            if !rows.is_empty() {
                ctx.crash.warn(&format!("removal: {} things are still there after an earlier removal", rows.len()));
            }
        }
    });
}

/// A removal that was cut off goes on with the start of unimux, not only when somebody looks at the chats.
pub fn wire(ctx: &Arc<AppContext>) {
    let weak = Arc::downgrade(ctx);
    ctx.startup_steps.on_accounts_ready("removal", move || {
        let weak = weak.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let is_due = |ctx: &Arc<AppContext>| ctx.features.on(FeatureId::AgentMode) && Journal::is_any(&ctx.data_dir);
            if let Some(ctx) = weak.upgrade().filter(is_due) {
                crate::chat_wiring::ensure_chat(&ctx);
            }
        });
    });
}

/// Whether the agent is one of a file: a built-in one has none and cannot go.
fn is_removable(agent: &str) -> bool {
    parse_agent_ref(agent).is_some_and(|(scope, ..)| scope != AgentScope::Builtin)
}

fn row(id: &str, name: &str) -> NamedRow {
    NamedRow { id: id.to_string(), name: name.to_string() }
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
