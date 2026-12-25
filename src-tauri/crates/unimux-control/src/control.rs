//! What the app talks to: every action of every agent goes through [`Control::run`]. It asks the user where the rules want it,
//! lets one agent at a time act, and ends the helper the moment somebody says stop.

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use futures::future::BoxFuture;
use parking_lot::Mutex;
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

use crate::helper::{Found, HELPER_FLAG, Link, Reply, Request, Row, Scope, Start};
use crate::model::{Action, Actor, ControlError, Outcome, Step, StepKind};
use crate::policy::Group;
use crate::session::{ControlState, Ended, IDLE, Phase, Session, Ticket};

/// A question for the user. The app puts it into words, names the chat, and never shows the reason of the agent as a fact.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Question {
    /// The first use of a program in this chat.
    Program { program: String, only_look: bool, is_browser: bool },
    /// A press that sends, pays, buys, transfers, deletes, publishes, signs or agrees. Asked every time.
    Final { program: String, button: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Said {
    Yes,
    No,
    /// Nobody answered in time.
    Nothing,
}

/// How the app asks. The question is withdrawn when the future is dropped.
pub trait Ask: Send + Sync {
    fn ask<'a>(&'a self, actor: &'a Actor, question: Question) -> BoxFuture<'a, Said>;
}

type OnState = Arc<dyn Fn(ControlState) + Send + Sync>;

pub struct ControlOptions {
    /// The program that is the helper: unimux itself.
    pub program: PathBuf,
    pub args: Vec<OsString>,
    pub scope: Scope,
    /// Hears every change of who uses what: the pill and the chat follow it.
    pub on_state: OnState,
    /// Without a step for this long the control ends.
    pub idle: Duration,
    /// How long the helper stays after the control.
    pub linger: Duration,
    /// How long one answer of the helper may take.
    pub limit: Duration,
}

impl ControlOptions {
    pub fn new(program: PathBuf, scope: Scope, on_state: impl Fn(ControlState) + Send + Sync + 'static) -> Self {
        Self {
            program,
            args: vec![HELPER_FLAG.into()],
            scope,
            on_state: Arc::new(on_state),
            idle: IDLE,
            linger: Duration::from_secs(60),
            limit: Duration::from_secs(20),
        }
    }
}

struct Inner {
    options: ControlOptions,
    session: Mutex<Session>,
    is_on: Mutex<bool>,
    link: Mutex<Option<Arc<Link>>>,
    /// Counts what makes running calls void; everybody who waits looks at its ticket again.
    voided: watch::Sender<u64>,
    /// Calls of one chat go one after the other, so two of them never ask for the same program at once.
    queues: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    last_call: Mutex<Instant>,
}

/// Cheap to clone.
#[derive(Clone)]
pub struct Control(Arc<Inner>);

impl Control {
    pub fn new(options: ControlOptions) -> Self {
        Self(Arc::new(Inner {
            options,
            session: Mutex::default(),
            is_on: Mutex::new(true),
            link: Mutex::default(),
            voided: watch::Sender::new(0),
            queues: Mutex::default(),
            last_call: Mutex::new(Instant::now()),
        }))
    }

    /// The switch in the settings. Off ends everything at once.
    pub fn set_on(&self, is_on: bool) {
        *self.0.is_on.lock() = is_on;
        if !is_on {
            self.0.end_all(Ended::Off);
        }
    }

    /// Who uses what right now.
    pub fn state(&self) -> Option<ControlState> {
        self.0.session.lock().state()
    }

    /// The user stops the agent that uses a program (the pill, the key). Its turn goes on without the control.
    pub fn stop(&self) {
        let actor = self.0.session.lock().holder().map(String::from);
        if let Some(actor) = actor {
            self.stop_actor(&actor);
        }
    }

    /// The same for one chat, also while it only waits for a consent (the Stop of the chat).
    pub fn stop_actor(&self, actor: &str) {
        self.0.end(actor, |session| session.stop(actor));
    }

    /// The computer was locked. The helper sees it by itself as well.
    pub fn lock(&self) {
        self.0.end_all(Ended::Locked);
    }

    /// The user wrote to the agent: what was refused or stopped may be asked for again.
    pub fn turn_began(&self, actor: &str) {
        self.0.session.lock().new_turn(actor);
    }

    /// The turn is over: the frame and the pill go, the consents of the chat stay.
    pub fn turn_ended(&self, actor: &str) {
        self.0.finish(actor);
    }

    /// The chat or the cell is closed.
    pub fn closed(&self, actor: &str) {
        self.0.end(actor, |session| session.close(actor));
        self.0.queues.lock().remove(actor);
    }

    /// One action of an agent, from the question to the result. Dropped or cancelled, nothing happens that has not begun.
    pub async fn run(
        &self,
        actor: &Actor,
        action: Action,
        ask: &dyn Ask,
        cancel: &CancellationToken,
    ) -> Result<Outcome, ControlError> {
        if !cfg!(windows) {
            return Err(ControlError::NotAvailable);
        }
        self.0.check(actor)?;
        action.check()?;
        let run = async {
            let queue = self.0.queues.lock().entry(actor.id.clone()).or_default().clone();
            let _turn = queue.lock().await;
            // What happened while this call waited counts as well.
            self.0.check(actor)?;
            let ticket = self.0.session.lock().ticket(&actor.id);
            let mut voided = self.0.voided.subscribe();
            tokio::select! {
                biased;
                why = async {
                    loop {
                        if let Some(why) = self.0.why_void(actor, ticket) {
                            return why;
                        }
                        if voided.changed().await.is_err() {
                            return ControlError::Cancelled;
                        }
                    }
                } => Err(why),
                done = self.0.run(actor, action, ask, ticket) => done,
            }
        };
        tokio::select! {
            biased;
            _ = cancel.cancelled() => Err(ControlError::Cancelled),
            done = run => done,
        }
    }
}

impl Drop for Inner {
    /// Without the control there is no helper, not even for the seconds until its clock looks.
    fn drop(&mut self) {
        self.drop_link();
    }
}

impl Inner {
    fn check(&self, actor: &Actor) -> Result<(), ControlError> {
        if !*self.is_on.lock() {
            return Err(ControlError::Off);
        }
        if !actor.attended {
            return Err(ControlError::Unattended);
        }
        if self.session.lock().is_stopped(&actor.id) { Err(ControlError::Stopped) } else { Ok(()) }
    }

    /// Why a running call is over: somebody stopped it, or everything ended.
    fn why_void(&self, actor: &Actor, ticket: Ticket) -> Option<ControlError> {
        self.session.lock().why_void(&actor.id, ticket).map(|why| match why {
            Ended::Stopped => ControlError::Stopped,
            Ended::Locked => ControlError::Locked,
            Ended::Off => ControlError::Off,
            Ended::Idle => ControlError::NoAnswer,
            Ended::Done | Ended::Closed => ControlError::Cancelled,
        })
    }

    async fn run(
        self: &Arc<Self>,
        actor: &Actor,
        action: Action,
        ask: &dyn Ask,
        ticket: Ticket,
    ) -> Result<Outcome, ControlError> {
        let Some(target) = action.target() else {
            return match action {
                Action::Programs => self.programs(actor).await,
                _ => {
                    self.finish(&actor.id);
                    let step = Step::new(StepKind::Done, None);
                    Ok(Outcome { text: "The control is over.".into(), picture: None, step })
                }
            };
        };
        self.session.lock().check_free(&actor.id, Instant::now())?;
        let open = matches!(action, Action::Open { .. });
        let Reply::Found(found) = self.call(Request::Find { target, open }, self.options.limit, true).await? else {
            return Err(ControlError::Failed);
        };
        if let Group::Never(why) = found.group {
            return Err(ControlError::Barred { program: found.name, why });
        }
        if found.group == Group::OnlyLook && action.acts() && !open {
            return Err(ControlError::OnlyLook { program: found.name });
        }
        let asked = self.consent(actor, &found, ask, ticket).await?;
        self.enter(actor, &found, ticket)?;
        // The control follows the question at once: in between nothing ended.
        if let Some(asked) = asked {
            asked.forget();
        }

        let limit = match &action {
            Action::Wait { seconds, .. } => self.options.limit + Duration::from_secs(u64::from(*seconds)),
            _ => self.options.limit,
        };
        // After a helper that broke, only what changes nothing is tried again.
        let again = !action.acts();
        let act =
            |agreed: Option<String>| Request::Act { act: action.clone(), key: found.key.clone(), agreed, color: actor.color };
        let mut reply = self.call(act(None), limit, again).await;
        if let Ok(Reply::Final { button }) = reply {
            let question = Question::Final { program: found.name.clone(), button: button.clone() };
            let asked = self.asks(actor, &found.name, ticket);
            let said = ask.ask(actor, question).await;
            drop(asked);
            self.enter(actor, &found, ticket)?;
            reply = match said {
                Said::Yes => self.call(act(Some(button)), limit, false).await,
                Said::No => return Err(ControlError::Refused { program: found.name.clone() }),
                Said::Nothing => return Err(ControlError::NoAnswer),
            };
        }
        let reply = reply.map_err(|why| match why {
            // The clock of the app is the last one: the program let nobody through.
            ControlError::NotResponding { program } if program.is_empty() => {
                ControlError::NotResponding { program: found.name.clone() }
            }
            why => why,
        })?;
        let Reply::Done(outcome) = reply else { return Err(ControlError::Failed) };
        let state = self.session.lock().step(&actor.id, Instant::now());
        if let Some(state) = state {
            self.say(state);
        }
        Ok(outcome)
    }

    async fn programs(self: &Arc<Self>, actor: &Actor) -> Result<Outcome, ControlError> {
        let Reply::Programs { rows } = self.call(Request::Programs, self.options.limit, true).await? else {
            return Err(ControlError::Failed);
        };
        let session = self.session.lock();
        let text = list(&rows, |key| session.is_allowed(&actor.id, key));
        Ok(Outcome { text, picture: None, step: Step::new(StepKind::Programs, None) })
    }

    /// Asks the user, unless this chat has the consent. The question counts as open until the caller lets it go.
    async fn consent<'a>(
        &'a self,
        actor: &'a Actor,
        found: &'a Found,
        ask: &dyn Ask,
        ticket: Ticket,
    ) -> Result<Option<Asked<'a>>, ControlError> {
        let refused = || ControlError::Refused { program: found.name.clone() };
        {
            let session = self.session.lock();
            if session.is_allowed(&actor.id, &found.key) {
                return Ok(None);
            }
            if session.is_refused(&actor.id, &found.key) {
                return Err(refused());
            }
        }
        let question = Question::Program {
            program: found.name.clone(),
            only_look: found.group == Group::OnlyLook,
            is_browser: found.is_browser,
        };
        let asked = self.asks(actor, &found.name, ticket);
        match ask.ask(actor, question).await {
            Said::Yes => {
                let is_allowed = self.session.lock().allow(&actor.id, &found.key, ticket);
                if is_allowed { Ok(Some(asked)) } else { Err(ControlError::Cancelled) }
            }
            Said::No => {
                self.session.lock().refuse(&actor.id, &found.key);
                Err(refused())
            }
            Said::Nothing => Err(ControlError::NoAnswer),
        }
    }

    fn enter(&self, actor: &Actor, found: &Found, ticket: Ticket) -> Result<(), ControlError> {
        let state = {
            let mut session = self.session.lock();
            if session.why_void(&actor.id, ticket).is_some() {
                return Err(ControlError::Cancelled);
            }
            session.enter(actor, &found.name, Instant::now(), now_ms())?
        };
        self.say(state);
        Ok(())
    }

    /// One answer of the helper, which is started when none runs.
    async fn call(self: &Arc<Self>, request: Request, limit: Duration, again: bool) -> Result<Reply, ControlError> {
        let link = self.link()?;
        let answer = link.call(request.clone(), limit).await;
        *self.last_call.lock() = Instant::now();
        match answer {
            Some(Err(ControlError::Failed)) if again && link.is_dead() => {
                self.link()?.call(request, limit).await.unwrap_or(Err(ControlError::Failed))
            }
            Some(answer) => answer,
            None => {
                // It hangs in a program. The next call gets a new one.
                self.drop_link();
                Err(ControlError::NotResponding { program: String::new() })
            }
        }
    }

    fn link(self: &Arc<Self>) -> Result<Arc<Link>, ControlError> {
        let mut link = self.link.lock();
        *self.last_call.lock() = Instant::now();
        if let Some(link) = link.as_ref().filter(|link| !link.is_dead()) {
            return Ok(link.clone());
        }
        let weak = Arc::downgrade(self);
        let start = Start { scope: self.options.scope.clone(), app: std::process::id() };
        let on_locked = {
            let weak = weak.clone();
            move || {
                if let Some(inner) = weak.upgrade() {
                    inner.end_all(Ended::Locked);
                }
            }
        };
        let new = Arc::new(Link::start(&self.options.program, &self.options.args, start, on_locked)?);
        *link = Some(new.clone());
        tokio::spawn(clock(weak, new.clone()));
        Ok(new)
    }

    fn drop_link(&self) {
        let link = self.link.lock().take();
        if let Some(link) = link {
            link.kill();
        }
    }

    /// Ends the control of one chat. The helper goes at once when this chat was the one using it.
    fn end(&self, actor: &str, end: impl FnOnce(&mut Session) -> Option<ControlState>) {
        let state = end(&mut self.session.lock());
        if state.is_some() {
            self.drop_link();
        }
        self.voided.send_modify(|count| *count += 1);
        if let Some(state) = state {
            debug_assert_eq!(state.actor, actor);
            self.say(state);
        }
    }

    fn end_all(&self, why: Ended) {
        let state = self.session.lock().end_all(why);
        self.drop_link();
        self.voided.send_modify(|count| *count += 1);
        if let Some(state) = state {
            self.say(state);
        }
    }

    fn finish(&self, actor: &str) {
        let state = self.session.lock().finish(actor);
        if let Some(state) = state {
            if let Some(link) = self.link.lock().as_ref() {
                link.rest();
            }
            self.say(state);
        }
    }

    /// Shows that `actor` waits for an answer until the question is over.
    fn asks<'a>(&'a self, actor: &'a Actor, program: &'a str, ticket: Ticket) -> Asked<'a> {
        let (state, was_holder) = {
            let session = self.session.lock();
            (session.asking(actor, program, now_ms()), session.holder() == Some(actor.id.as_str()))
        };
        self.say(state);
        Asked { inner: self, actor, program, ticket, was_holder }
    }

    fn say(&self, state: ControlState) {
        (self.options.on_state)(state);
    }
}

/// A question that is over, answered or not, shows what is true then.
struct Asked<'a> {
    inner: &'a Inner,
    actor: &'a Actor,
    program: &'a str,
    ticket: Ticket,
    was_holder: bool,
}

impl Asked<'_> {
    /// Something else told the app already what is true now.
    fn forget(self) {
        std::mem::forget(self);
    }
}

impl Drop for Asked<'_> {
    fn drop(&mut self) {
        let state = {
            let session = self.inner.session.lock();
            match session.state() {
                Some(state) => state,
                // The end of its own control was told already.
                None if self.was_holder => return,
                None => ControlState {
                    phase: Phase::Ended,
                    ended: Some(session.why_void(&self.actor.id, self.ticket).unwrap_or(Ended::Done)),
                    ..session.asking(self.actor, self.program, now_ms())
                },
            }
        };
        self.inner.say(state);
    }
}

/// Ends the idle control, and the helper some time after the last control.
async fn clock(inner: Weak<Inner>, link: Arc<Link>) {
    loop {
        let wait = {
            let Some(inner) = inner.upgrade() else { break };
            if link.is_dead() {
                break;
            }
            let now = Instant::now();
            let state = inner.session.lock().end_idle(now, inner.options.idle);
            if let Some(state) = state {
                inner.voided.send_modify(|count| *count += 1);
                link.rest();
                inner.say(state);
            }
            let is_held = inner.session.lock().holder().is_some();
            let mut current = inner.link.lock();
            let quiet = now.saturating_duration_since(*inner.last_call.lock());
            if !is_held && quiet >= inner.options.linger {
                if current.as_ref().is_some_and(|current| Arc::ptr_eq(current, &link)) {
                    *current = None;
                }
                break;
            }
            let next = if is_held { inner.options.idle } else { inner.options.linger - quiet };
            next.min(Duration::from_secs(5)).max(Duration::from_millis(10))
        };
        tokio::time::sleep(wait).await;
    }
    link.kill();
}

/// The running programs for the agent, each on a line.
fn list(rows: &[Row], is_allowed: impl Fn(&str) -> bool) -> String {
    if rows.is_empty() {
        return "No program has a window right now.".into();
    }
    let line = |row: &Row| {
        let what = match row.group {
            Group::Never(_) => " (never used by agents)",
            _ if is_allowed(&row.key) => " (allowed in this chat)",
            Group::OnlyLook => " (only to look at, the user is asked first)",
            Group::MayUse => " (the user is asked first)",
        };
        format!("{}{what}", crate::text::one_line(&row.name, 60))
    };
    let lines: Vec<String> = rows.iter().map(line).collect();
    format!("Programs with a window:\n{}", lines.join("\n"))
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

#[cfg(all(test, not(windows)))]
mod tests {
    use super::*;

    struct Nobody;

    impl Ask for Nobody {
        fn ask<'a>(&'a self, _: &'a Actor, _: Question) -> BoxFuture<'a, Said> {
            unreachable!("nothing is asked where nothing can be done")
        }
    }

    #[tokio::test]
    async fn only_windows_has_it() {
        let control = Control::new(ControlOptions::new(PathBuf::new(), Scope::All, |_| {}));
        let actor = Actor { id: "a".into(), name: "A".into(), color: None, attended: true };
        let done = control.run(&actor, Action::Programs, &Nobody, &CancellationToken::new()).await;
        assert_eq!(done, Err(ControlError::NotAvailable));
    }
}
