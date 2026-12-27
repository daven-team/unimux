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

use crate::helper::{Asked as Wanted, Asks, Found, HELPER_FLAG, Link, Numbers, Reply, Request, Row, Scope, Start};
use crate::model::{About, Action, Actor, ControlError, Outcome, Step, StepKind};
use crate::policy::{Group, place_of_key};
use crate::session::{ControlState, Ended, IDLE, Phase, Session, Ticket, Use};

/// A question for the user. The app puts it into words, names the chat, and never shows the reason of the agent as a fact.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Question {
    /// The first use of a program in this chat.
    Program {
        program: String,
        only_look: bool,
        /// It would be started.
        starts: bool,
        is_browser: bool,
        /// The file of the program, when its name does not say it: a file may call itself anything.
        file: Option<String>,
        /// The folder of the program, when it is none where programs are installed for everybody.
        folder: Option<String>,
        /// The entry of the Start menu, when it has another name.
        detail: Option<String>,
        /// The title of the window of a program that only runs others (`python.exe`).
        window: Option<String>,
        /// The entry does more than to start the program: its name, and what the user is asked about it. One yes is for both.
        entry: Option<(String, About)>,
        /// What tells it from others is not whole here: the app offers no yes.
        is_cut: bool,
    },
    /// A press, or a text, that sends, pays, buys, transfers, deletes, publishes, signs or agrees. Asked every time. `button`
    /// is the name as it is drawn; with [`About::is_cut`] the app offers no yes.
    Final { program: String, button: String, about: About },
    /// A new text in place of one somebody wrote: its format and the way back would be lost. Asked every time.
    Rewrite { program: String, field: String, about: About },
    /// An entry of the Start menu that does more than to start its program, or something final. Asked every time.
    Start { program: String, entry: String, about: About },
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
type IsLocked = Arc<dyn Fn() -> bool + Send + Sync>;
type Typed = Arc<dyn Fn() -> Vec<String> + Send + Sync>;

/// How often one act is asked about when the window changes while the user thinks about it.
const MAX_ASKED_AGAIN: usize = 3;
/// How often a control, a consent and the helper are looked after while there are any.
const TICK: Duration = Duration::from_secs(1);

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
    /// Whether the user locked the computer: Windows is asked.
    pub is_locked: IsLocked,
    /// What agents typed and may be a code: the app hides it in every text, and no picture may show it.
    pub typed: Typed,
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
            #[cfg(windows)]
            is_locked: Arc::new(crate::win::is_locked),
            #[cfg(not(windows))]
            is_locked: Arc::new(|| false),
            typed: Arc::new(Vec::new),
        }
    }
}

struct Inner {
    options: ControlOptions,
    session: Mutex<Session>,
    is_on: Mutex<bool>,
    link: Mutex<Option<Arc<Link>>>,
    /// What the helpers gave so far.
    numbers: Arc<Mutex<Numbers>>,
    /// Whether the clock runs. It does while somebody uses a program, a consent holds, or a helper is there.
    is_ticking: Mutex<bool>,
    /// Counts what makes running calls void; everybody who waits looks at its ticket again.
    voided: watch::Sender<u64>,
    /// Calls of one chat go one after the other, so two of them never ask for the same program at once.
    queues: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    last_call: Mutex<Instant>,
    /// The helper answers one after the other. Who waits here waits for another agent and not for a program, so their time does not
    /// count, and one slow answer never ends what somebody else does.
    calls: tokio::sync::Mutex<()>,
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
            numbers: Arc::default(),
            is_ticking: Mutex::default(),
            voided: watch::Sender::new(0),
            queues: Mutex::default(),
            last_call: Mutex::new(Instant::now()),
            calls: tokio::sync::Mutex::default(),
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

    /// The open questions of everybody, the oldest first.
    pub fn asking(&self) -> Vec<ControlState> {
        self.0.session.lock().questions().to_vec()
    }

    /// `actor` works for the others of `chain`: itself first, the one the user talks to last. What the user refuses or stops is
    /// said to all of them.
    pub fn stands_on(&self, actor: &str, chain: Vec<String>) {
        self.0.session.lock().stands_on(actor, chain);
    }

    /// The user stops the control (the pill, the key): of everybody who has a consent. The turns go on without it. Whether there
    /// was anybody.
    pub fn stop(&self) -> bool {
        let (was_there, state) = self.0.session.lock().stop_all();
        self.0.over(state);
        was_there
    }

    /// What a call of `actor` begins with. Taken before anything else is looked at, everything that ends later ends the call.
    pub fn ticket(&self, actor: &str) -> Ticket {
        self.0.session.lock().ticket(actor)
    }

    /// Nobody watches the turn of `actor`, or it is over: what it was allowed goes, a stop and a no stay.
    pub fn withdraw(&self, actor: &str) {
        self.0.end(|session| session.withdraw(actor));
    }

    /// The user stops what `actor` does, and with it whoever works on the same.
    pub fn stop_actor(&self, actor: &str) {
        self.0.end(|session| session.stop(actor));
    }

    /// Only this chat, also while it only waits for a consent, and the ones that work for it (the Stop of the chat).
    pub fn stop_chat(&self, actor: &str) {
        self.0.end(|session| session.stop_chat(actor));
    }

    /// The user stopped `actor` and did not write to it since.
    pub fn is_stopped(&self, actor: &str) -> bool {
        self.0.session.lock().is_stopped(actor)
    }

    /// The computer was locked. The control sees it by itself within a second; who hears it sooner may say so.
    pub fn lock(&self) {
        self.0.end_all(Ended::Locked);
    }

    /// The stops and the refusals of the user so far: what they write to an agent now may take back these, for
    /// [`Self::turn_began`].
    pub fn nos(&self) -> u64 {
        self.0.session.lock().nos()
    }

    /// The turn of a message of the user began: what was refused or stopped before they wrote it (`written_at`, see
    /// [`Self::nos`]) may be asked for again.
    pub fn turn_began(&self, actor: &str, written_at: u64) {
        self.0.session.lock().new_turn(actor, written_at);
    }

    /// The turn is over: the frame and the pill go, an open question is withdrawn, and so are the consents.
    pub fn turn_ended(&self, actor: &str) {
        let state = self.0.session.lock().withdraw(actor);
        self.0.void();
        self.0.rest(state);
    }

    /// The chat or the cell is closed.
    pub fn closed(&self, actor: &str) {
        self.0.end(|session| session.close(actor));
        self.0.queues.lock().remove(actor);
    }

    /// One action of an agent, from the question to the result. Dropped or cancelled, nothing happens that has not begun.
    /// `ticket` is the one of [`Self::ticket`].
    pub async fn run(
        &self,
        actor: &Actor,
        ticket: Ticket,
        action: Action,
        ask: &dyn Ask,
        cancel: &CancellationToken,
    ) -> Result<Outcome, ControlError> {
        if !cfg!(windows) {
            return Err(ControlError::NotAvailable);
        }
        self.0.check(actor)?;
        action.check()?;
        if (self.0.options.is_locked)() {
            self.0.end_all(Ended::Locked);
            return Err(ControlError::Locked);
        }
        let sent = Mutex::new(None);
        let run = async {
            let queue = self.0.queues.lock().entry(actor.id.clone()).or_default().clone();
            let _turn = queue.lock().await;
            self.0.check(actor)?;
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
                done = self.0.run(actor, action, ask, ticket, &sent) => done,
            }
        };
        let done = tokio::select! {
            biased;
            _ = cancel.cancelled() => Err(ControlError::Cancelled),
            done = run => done,
        };
        let sent = sent.into_inner();
        done.map_err(|why| match sent {
            Some(step) => may_have_happened(step, why),
            None => why,
        })
    }
}

/// `why` a call ended whose act went out and never came back: nobody knows whether it happened.
fn may_have_happened(step: Step, why: ControlError) -> ControlError {
    let why = match why {
        // These say that nothing was done, or to try again.
        ControlError::Failed
        | ControlError::NotResponding { .. }
        | ControlError::Cancelled
        | ControlError::Locked
        | ControlError::NoAnswer => None,
        why => Some(why),
    };
    // Which field it went into was never told, so it may be one for a code.
    let may_be_secret = step.may_be_secret || step.kind == StepKind::Typed;
    ControlError::MayHaveHappened { step: Box::new(Step { is_unsure: true, may_be_secret, ..step }), why: why.map(Box::new) }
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
        sent: &Mutex<Option<Step>>,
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
        let Reply::Found(found) = self.call(Request::Find { target, open }, self.options.limit, None).await? else {
            return Err(ControlError::Failed);
        };
        if let Group::Never(why) = found.group {
            return Err(ControlError::Barred { program: found.name, why });
        }
        if found.group == Group::OnlyLook && action.acts() && !open {
            return Err(ControlError::OnlyLook { program: found.name });
        }
        let wanted = match found.group {
            Group::OnlyLook if open => Use::Start,
            Group::OnlyLook => Use::Look,
            _ => Use::All,
        };
        let asked = self.consent(actor, &found, (wanted, open), ask, ticket).await?;
        self.enter(actor, &found, ticket)?;
        // The control follows the question at once: in between nothing ended.
        let mut agreed = None;
        if let Some((asked, start)) = asked {
            asked.forget();
            agreed = start;
        }

        let limit = match &action {
            Action::Wait { seconds, .. } => self.options.limit + Duration::from_secs(u64::from(*seconds)),
            _ => self.options.limit,
        };
        // An act is watched on its way, so it is not tried again after a helper that broke.
        // With its text: nobody may ever hear back from it, and what may be a code is hidden from then on.
        let text = if let Action::Type { text, .. } = &action { Some(text.clone()) } else { None };
        let step = act_of(&action).map(|kind| Step { text, ..Step::new(kind, Some(&found.name)) });
        let watched = step.clone().map(|step| (sent, step));
        let typed = if matches!(action, Action::Picture { .. }) { (self.options.typed)() } else { Vec::new() };
        let act = |agreed: Option<String>| {
            let (act, key, typed) = (action.clone(), found.key.clone(), typed.clone());
            Request::Act { act, key, agreed, color: actor.color, typed }
        };
        let mut reply = self.call(act(agreed), limit, watched.clone()).await;
        let mut count = 0;
        while let Ok(Reply::Final(wanted)) = reply {
            let Wanted { button, about, asks, digest } = *wanted;
            let program = found.name.clone();
            if self.session.lock().is_act_refused(&actor.id, &found.key, &button) {
                return Err(ControlError::Refused { program });
            }
            // The window is another one after each yes: nobody can agree to that.
            if count == MAX_ASKED_AGAIN {
                return Err(ControlError::Changed);
            }
            count += 1;
            let is_cut = about.is_cut;
            let question = match asks {
                Asks::Press => Question::Final { program, button: button.clone(), about },
                Asks::Rewrite => Question::Rewrite { program, field: button.clone(), about },
                Asks::Start => Question::Start { program, entry: button.clone(), about },
            };
            let asked = self.asks(actor, &found.name, ticket);
            let said = ask.ask(actor, question).await;
            drop(asked);
            self.enter(actor, &found, ticket)?;
            reply = match said {
                // Nobody agrees to what is not shown whole.
                Said::Yes if !is_cut => self.call(act(Some(digest)), limit, watched.clone()).await,
                Said::Yes => return Err(ControlError::NoAnswer),
                Said::No => {
                    self.session.lock().refuse_act(&actor.id, &found.key, &button);
                    return Err(ControlError::Refused { program: found.name.clone() });
                }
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
        // It needs the helper of the one who is at it, and may end it.
        self.session.lock().check_free(&actor.id, Instant::now())?;
        let Reply::Programs { rows } = self.call(Request::Programs, self.options.limit, None).await? else {
            return Err(ControlError::Failed);
        };
        let session = self.session.lock();
        let text = list(&rows, |key| session.is_allowed(&actor.id, key));
        Ok(Outcome { text, picture: None, step: Step::new(StepKind::Programs, None) })
    }

    /// Asks the user, unless this chat has the consent for what is `wanted`. The question counts as open until the caller lets it
    /// go. With it comes what the user agreed to about the entry of the Start menu, which was asked in the same question.
    async fn consent<'a>(
        &'a self,
        actor: &'a Actor,
        found: &'a Found,
        (wanted, starts): (Use, bool),
        ask: &dyn Ask,
        ticket: Ticket,
    ) -> Result<Option<(Asked<'a>, Option<String>)>, ControlError> {
        let refused = || ControlError::Refused { program: found.name.clone() };
        {
            let mut session = self.session.lock();
            // Before the clock looks: a computer that slept is just awake again.
            session.drop_idle(Instant::now(), self.options.idle);
            if session.is_enough(&actor.id, &found.key, wanted) {
                return Ok(None);
            }
            if session.is_refused(&actor.id, &found.key) {
                return Err(refused());
            }
        }
        let question = Question::Program {
            program: found.name.clone(),
            only_look: found.group == Group::OnlyLook,
            starts,
            is_browser: found.is_browser,
            file: found.file.clone(),
            folder: found.folder.clone(),
            detail: found.detail.clone(),
            window: found.window.clone(),
            entry: found.starts.as_ref().map(|entry| (entry.button.clone(), entry.about.clone())),
            is_cut: found.is_cut,
        };
        let is_cut = found.is_cut || found.starts.as_ref().is_some_and(|entry| entry.about.is_cut);
        let asked = self.asks(actor, &found.name, ticket);
        match ask.ask(actor, question).await {
            // Nobody agrees to what is not shown whole.
            Said::Yes if is_cut => Err(ControlError::NoAnswer),
            Said::Yes => {
                let is_allowed = self.session.lock().allow(&actor.id, &found.key, wanted, ticket, Instant::now());
                let start = found.starts.as_ref().map(|entry| entry.digest.clone());
                if is_allowed { Ok(Some((asked, start))) } else { Err(ControlError::Cancelled) }
            }
            Said::No => {
                self.session.lock().refuse(&actor.id, &found.key);
                Err(refused())
            }
            Said::Nothing => Err(ControlError::NoAnswer),
        }
    }

    fn enter(self: &Arc<Self>, actor: &Actor, found: &Found, ticket: Ticket) -> Result<(), ControlError> {
        let state = {
            let mut session = self.session.lock();
            if session.why_void(&actor.id, ticket).is_some() {
                return Err(ControlError::Cancelled);
            }
            session.enter(actor, &found.name, Instant::now(), now_ms())?
        };
        self.start_clock();
        self.say(state);
        Ok(())
    }

    /// One answer of the helper, which is started when none runs. `sent` belongs to an act: its step stands there while nobody
    /// knows what came of it. Everything else is tried again after a helper that broke.
    async fn call(
        self: &Arc<Self>,
        request: Request,
        limit: Duration,
        sent: Option<(&Mutex<Option<Step>>, Step)>,
    ) -> Result<Reply, ControlError> {
        let _alone = self.calls.lock().await;
        let link = self.link()?;
        let is_act = sent.is_some();
        let sent = sent.map(|(sent, step)| {
            *sent.lock() = Some(step);
            sent
        });
        let answer = link.call(request.clone(), limit).await;
        *self.last_call.lock() = Instant::now();
        let answer = match answer {
            Some(Err(ControlError::Failed)) if link.is_dead() => {
                if is_act {
                    return Err(ControlError::Failed);
                }
                self.link()?.call(request, limit).await.unwrap_or(Err(ControlError::Failed))
            }
            Some(answer) => answer,
            None => {
                // It hangs in a program. The next call gets a new one.
                self.drop_link();
                return Err(ControlError::NotResponding { program: String::new() });
            }
        };
        // The helper came back: what it says is what happened.
        if let Some(sent) = sent {
            *sent.lock() = None;
        }
        if answer == Err(ControlError::Locked) {
            self.end_all(Ended::Locked);
        }
        answer
    }

    fn link(self: &Arc<Self>) -> Result<Arc<Link>, ControlError> {
        let link = {
            let mut link = self.link.lock();
            *self.last_call.lock() = Instant::now();
            if let Some(link) = link.as_ref().filter(|link| !link.is_dead()) {
                return Ok(link.clone());
            }
            let numbers = self.numbers.lock().clone();
            let start = Start { scope: self.options.scope.clone(), app: std::process::id(), numbers };
            let new = Link::start(&self.options.program, &self.options.args, start, self.numbers.clone())?;
            link.insert(Arc::new(new)).clone()
        };
        self.start_clock();
        Ok(link)
    }

    /// Starts the clock, unless it runs.
    fn start_clock(self: &Arc<Self>) {
        let mut is_ticking = self.is_ticking.lock();
        if !std::mem::replace(&mut *is_ticking, true) {
            tokio::spawn(clock(Arc::downgrade(self)));
        }
    }

    /// One look of the clock: ends an idle control, everything when the computer is locked, and the helper some time after the
    /// last control. When to look again; None when there is nothing left to look after.
    fn look_after(&self) -> Option<Duration> {
        let now = Instant::now();
        let is_held = {
            let session = self.session.lock();
            session.is_busy() || session.has_consents()
        };
        if is_held && (self.options.is_locked)() {
            self.end_all(Ended::Locked);
        }
        let state = {
            let mut session = self.session.lock();
            let state = session.end_idle(now, self.options.idle);
            session.drop_idle(now, self.options.idle);
            state
        };
        if state.is_some() {
            self.void();
            self.rest(state);
        }
        let (left, wait) = {
            // Held until the end: who starts something after this look finds that the clock stopped, and starts it.
            let mut is_ticking = self.is_ticking.lock();
            let (is_busy, has_consents) = {
                let session = self.session.lock();
                (session.is_busy(), session.has_consents())
            };
            let mut link = self.link.lock();
            let quiet = now.saturating_duration_since(*self.last_call.lock());
            let is_over = |link: &mut Arc<Link>| link.is_dead() || !is_busy && !link.is_busy() && quiet >= self.options.linger;
            let left = link.take_if(is_over);
            let is_needed = is_busy || has_consents || link.is_some();
            *is_ticking = is_needed;
            let next = TICK.min(self.options.idle).min(self.options.linger).max(Duration::from_millis(10));
            (left, is_needed.then_some(next))
        };
        if let Some(link) = left {
            link.kill();
        }
        wait
    }

    fn drop_link(&self) {
        let link = self.link.lock().take();
        if let Some(link) = link {
            link.kill();
        }
    }

    /// Ends the control of one chat, or of some. The helper goes at once when one of them was using it.
    fn end(&self, end: impl FnOnce(&mut Session) -> Option<ControlState>) {
        let state = end(&mut self.session.lock());
        // Before the helper goes: who waits for it hears why, and not that it broke.
        self.void();
        if let Some(state) = state {
            self.drop_link();
            self.say(state);
        }
    }

    fn end_all(&self, why: Ended) {
        let state = self.session.lock().end_all(why);
        self.over(state);
    }

    /// Everything ended for everybody: the helper goes at once.
    fn over(&self, state: Option<ControlState>) {
        self.void();
        self.drop_link();
        if let Some(state) = state {
            self.say(state);
        }
    }

    fn finish(&self, actor: &str) {
        let state = self.session.lock().finish(actor);
        self.rest(state);
    }

    /// Lets everybody who waits look at its ticket again.
    fn void(&self) {
        self.voided.send_modify(|count| *count += 1);
    }

    /// The frame of a control that ended goes, and the app hears it.
    fn rest(&self, ended: Option<ControlState>) {
        let Some(state) = ended else { return };
        if let Some(link) = self.link.lock().as_ref() {
            link.rest();
        }
        self.say(state);
    }

    /// Shows that `actor` waits for an answer until the question is over.
    fn asks<'a>(&'a self, actor: &'a Actor, program: &'a str, ticket: Ticket) -> Asked<'a> {
        let (state, was_holder) = {
            let mut session = self.session.lock();
            (session.asked(actor, program, now_ms()), session.holder() == Some(actor.id.as_str()))
        };
        self.say(state);
        Asked { inner: self, actor, program, ticket, was_holder, is_told: false }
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
    is_told: bool,
}

impl Asked<'_> {
    /// Something else told the app already what is true now.
    fn forget(mut self) {
        self.is_told = true;
    }
}

impl Drop for Asked<'_> {
    fn drop(&mut self) {
        let state = {
            let mut session = self.inner.session.lock();
            session.answered(&self.actor.id, Instant::now());
            match session.state() {
                _ if self.is_told => return,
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

/// Looks after the control as long as there is something to look after. It belongs to the control and not to one helper: a
/// control outlives a helper that broke, and a consent outlives the control.
async fn clock(inner: Weak<Inner>) {
    while let Some(wait) = inner.upgrade().and_then(|inner| inner.look_after()) {
        tokio::time::sleep(wait).await;
    }
}

/// The step of an action that changes something in a program.
fn act_of(action: &Action) -> Option<StepKind> {
    match action {
        Action::Open { .. } => Some(StepKind::Opened),
        Action::Click { .. } => Some(StepKind::Pressed),
        Action::Type { .. } => Some(StepKind::Typed),
        Action::Scroll { .. } => Some(StepKind::Scrolled),
        _ => None,
    }
}

/// The running programs for the agent, each on a line. Of two with one name each has its file: that is how to ask for it.
fn list(rows: &[Row], is_allowed: impl Fn(&str) -> bool) -> String {
    if rows.is_empty() {
        return "No program has a window right now.".into();
    }
    let line = |row: &Row| {
        let what = match row.group {
            Group::Never(_) => " (never used by agents)",
            _ if is_allowed(&row.key) => " (allowed in this turn)",
            Group::OnlyLook => " (only to look at, the user is asked first)",
            Group::MayUse => " (the user is asked first)",
        };
        let name = crate::text::one_line(&row.name, 60);
        let is_same = |other: &&Row| other.name.to_lowercase() == row.name.to_lowercase();
        let place =
            if rows.iter().filter(is_same).count() > 1 { format!(" ({})", place_of_key(&row.key)) } else { String::new() };
        format!("{name}{place}{what}")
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
        let done = control.run(&actor, control.ticket("a"), Action::Programs, &Nobody, &CancellationToken::new()).await;
        assert_eq!(done, Err(ControlError::NotAvailable));
    }
}

#[cfg(test)]
mod sent_tests {
    use super::*;

    /// Nobody heard which field a text went into, so it is kept as one that may be a code.
    #[test]
    fn a_text_nobody_heard_back_from_may_be_a_code() {
        for (kind, is_code) in [(StepKind::Typed, true), (StepKind::Pressed, false)] {
            let why = may_have_happened(Step::new(kind, Some("Notepad")), ControlError::Cancelled);
            let ControlError::MayHaveHappened { step, .. } = why else { panic!("{why:?}") };
            assert_eq!((step.is_unsure, step.may_be_secret), (true, is_code));
        }
    }
}
