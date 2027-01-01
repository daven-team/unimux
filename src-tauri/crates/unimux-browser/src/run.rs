//! What an agent does in the browser of its chat, one action after the other.
//!
//! Each act goes the same way: look at the element and the page as they are now, ask the rules, ask the user when they say so,
//! then look again. Only when nothing changed since the question is it done, and `page.js` or the press itself looks once more at
//! the very moment. Whatever a page wants meanwhile (a redirect, something it sends, a file) is asked about in the same call. A
//! call that is void ends where it stands: it is raced against everything that can end it ([`Browsers::over`]).

use std::future::Future;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};
use std::time::Duration;

use futures::future::join_all;
use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;
use unimux_chat::typed::shown;
use unimux_core::time::now_ms;
use url::Url;

use crate::act::{Area, Done, click, picture, press};
use crate::action::{Action, Direction, Key, Move, Reason, address_of};
use crate::ask::{Actor, Ask, Question, Said};
use crate::browsers::{Browsers, Chat, NOT_HELD, has_crashed, history, site_of, thread_of, why};
use crate::cdp::CdpError;
use crate::elements::Element;
use crate::engine::Held;
use crate::error::BrowserError;
use crate::files::{Files, Found, free_place, safe_name};
use crate::limits::{
    ASKED_BY_PAGE, FILE_AT_MOST, MAX_ASKED, MAX_DIALOG, MAX_DOWNLOAD, MAX_FRAMES, MAX_NAME, MAX_ROUNDS, MAX_SCREENS, MAX_SHOWN,
    USER_HAS_IT,
};
use crate::log::Entry;
use crate::page::{Blocked, Page, Waiting, What};
use crate::pages::{local_port, may_be_page};
use crate::policy::{Act, Field, Level, Need, Rule, need};
use crate::quiet::Quiet;
use crate::session::{Document, Holder, Over, Ticket};
use crate::site::Site;
use crate::snapshot::{Look, Part, clean, has_card, named, text_of};
use crate::step::Step;
use crate::texts::Typed;
use crate::view::{Dialog, Outcome};
use crate::world::{Frame, World, corner, owner};

/// One action of an agent.
pub struct Call<'a> {
    pub actor: &'a Actor,
    /// From when the turn it stands on was looked at.
    pub ticket: Ticket,
    pub level: Level,
    pub files: &'a Files,
    pub action: Action,
    pub ask: &'a dyn Ask,
    pub cancel: &'a CancellationToken,
}

/// How often it is looked whether the computer was locked, while an action runs.
const LOCK: Duration = Duration::from_secs(1);
/// How often a page is asked for a text that an agent waits for.
const AGAIN: Duration = Duration::from_millis(300);
/// A page that is another one each time it is looked at.
const MAX_TRIES: usize = 6;
/// Longer than that no address is read by anybody.
const MAX_ADDRESS: usize = 2_000;
// What the engine cut is longer than that, so it is never shown as if it were whole.
const _: () = assert!(MAX_ADDRESS < crate::limits::MAX_ADDRESS);
const DATE: &str = "This takes a date or a time and opens no calendar here. Use type, written like 2026-12-31, 14:30, 2026-12-31T14:30, \
                    2026-12 or 2026-W53.";

/// A yes for something that is not there any more.
const NOT_SENT: &str = "The page took it back meanwhile, so nothing was sent.";

const HIDDEN: &str = "the user may be signed in there, so it is not shown. Use open for it";

/// What is known of a call while it runs, and still when it was cut off.
struct Run<'a> {
    call: Call<'a>,
    step: Mutex<Step>,
    url: Mutex<String>,
    /// The page got it, and has not said yet what became of it.
    is_sent: AtomicBool,
    asked_by_page: AtomicUsize,
    /// The user agreed to a form: it may go out of this document to this site, while the call runs.
    form: Mutex<Option<(Document, Site)>>,
    notes: Mutex<Vec<String>>,
    jpeg: Mutex<Option<Vec<u8>>>,
}

impl Run<'_> {
    fn note(&self, note: String) {
        let mut notes = self.notes.lock();
        if !notes.contains(&note) {
            notes.push(note);
        }
    }
}

/// The user said yes, and the request did not go.
fn not_sent(error: &CdpError) -> BrowserError {
    BrowserError::Wrong(match error {
        CdpError::NoAnswer => "The page does not answer, so nobody knows whether it was sent. Look at the page first.".into(),
        CdpError::Failed(_) | CdpError::Closed => NOT_SENT.into(),
    })
}

/// What the agent can do about something that could not wait for a question.
fn told_of(Blocked { what, site, may_have_left, is_between }: &Blocked) -> String {
    let wanted = if *what == Held::Visit { "go to" } else { "send something to" };
    let left = if *may_have_left { " It may have gone out all the same: tell the user." } else { "" };
    if *is_between {
        return format!(
            "While you did not work with it, a page wanted to {wanted} {site}. What you typed is still there and nobody could be \
             asked, so it was refused.{left}"
        );
    }
    format!(
        "A part of the page (a frame of another site, or one that asked too often) wanted to {wanted} {site}. That cannot wait for \
         the user's yes, so it was refused.{left} Open that part as a page of its own and do it there, or use handOver."
    )
}

/// The middle of a long address goes: its beginning says where to, and its end what.
fn shortened(address: String) -> String {
    let all: Vec<char> = address.chars().collect();
    if all.len() <= MAX_ADDRESS {
        return address;
    }
    let part = |of: &[char]| of.iter().collect::<String>();
    format!("{} ... {}", part(&all[..MAX_ADDRESS / 2]), part(&all[all.len() - MAX_ADDRESS / 4..]))
}

/// An address as the agent gets it: without what signs somebody in or lets them change a password.
fn told_address(url: &str) -> String {
    let Ok(mut url) = Url::parse(url) else { return shortened(clean(url)) };
    url.set_fragment(None);
    _ = url.set_username("");
    _ = url.set_password(None);
    if url.query().is_some() {
        let kept: Vec<String> = url
            .query()
            .unwrap_or_default()
            .split('&')
            .map(|part| match part.split_once('=') {
                Some((name, value)) if !value.is_empty() && is_key_name(name) => format!("{name}=***"),
                _ => part.to_string(),
            })
            .collect();
        url.set_query(Some(&kept.join("&")));
    }
    shortened(clean(url.as_str()))
}

/// A part of an address with this name may be a key.
fn is_key_name(name: &str) -> bool {
    const IN_IT: [&str; 11] =
        ["token", "secret", "passw", "pwd", "signature", "credential", "session", "apikey", "authoriz", "assertion", "saml"];
    const WHOLE: [&str; 14] =
        ["code", "state", "ticket", "sig", "key", "otp", "pin", "nonce", "sid", "jwt", "auth", "hash", "oobcode", "invite"];
    let name: String = url::form_urlencoded::parse(name.as_bytes()).map(|(name, _)| name.to_lowercase()).collect();
    let name: String = name.chars().filter(|c| c.is_alphanumeric()).collect();
    WHOLE.contains(&name.as_str()) || IN_IT.iter().any(|word| name.contains(word))
}

/// The address a page wants to go or send to, for the user to read. What stands before an `@` in it is no site and only looks
/// like one.
fn asked_address(url: &str) -> String {
    let Ok(mut url) = Url::parse(url) else { return clean(url) };
    _ = url.set_username("");
    _ = url.set_password(None);
    clean(url.as_str())
}

/// `facts` of page.js: an element as it is right now.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Facts {
    name: String,
    is_secret: bool,
    is_off: bool,
    /// Where the form goes that a press on it sends.
    sends: Option<Goes>,
    /// The form it is in.
    form: Option<Goes>,
    is_field: bool,
    has_lines: bool,
    is_select: bool,
    is_file: bool,
    is_many: bool,
    is_picker: bool,
    is_date: bool,
    /// Where a link leads. It is not in the seal: some pages write another one each time.
    href: Option<String>,
    /// All of it as one text, for page.js to compare.
    seal: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct Goes {
    url: String,
}

/// An element that something is done with.
struct Target {
    frames: Vec<Frame>,
    world: Arc<World>,
    number: u32,
    facts: Facts,
    /// Where the element is, and the page around it.
    here: Site,
    page: Site,
}

impl Target {
    /// Everything a yes is bound to.
    fn seal(&self, document: Document, more: &str) -> String {
        let Frame { id, document: loader, .. } = &self.world.frame;
        format!("{document:?} {id} {loader} {} {} {} {} {more}", self.number, self.here.key(), self.page.key(), self.facts.seal)
    }
}

enum Way<'a> {
    Click { double: bool },
    Type { text: &'a str, replace: bool },
    Press(Key),
    Choose(&'a str),
}

/// Runs its work when it is dropped, whatever ended the call.
struct Finally<F: FnMut()>(F);

impl<F: FnMut()> Drop for Finally<F> {
    fn drop(&mut self) {
        (self.0)();
    }
}

/// Words for a step, which the panel shows and the disk keeps: without what looks like a key, and not long.
fn kept(words: &str) -> Option<String> {
    (!words.is_empty()).then(|| shown(words))
}

impl Browsers {
    /// One action of an agent, from the look at its turn to the answer. Every step is written down, also one that did not happen.
    pub async fn run(&self, call: Call<'_>) -> Result<Outcome, BrowserError> {
        let thread = thread_of(&call.actor.id).ok_or(BrowserError::ChatsOnly)?.to_string();
        if !call.actor.attended {
            return Err(BrowserError::Unattended);
        }
        call.action.check()?;
        let chat = self.chat(&thread);
        let step = Mutex::new(Step::new(call.action.kind()));
        let run = Run {
            call,
            step,
            url: Mutex::default(),
            is_sent: AtomicBool::new(false),
            asked_by_page: AtomicUsize::new(0),
            form: Mutex::default(),
            notes: Mutex::default(),
            jpeg: Mutex::default(),
        };
        let done = tokio::select! {
            biased;
            why = self.over(&run) => Err(why),
            done = self.work(&chat, &run) => done,
        };
        chat.now.lock().is_running = false;
        let mut step = run.step.lock().clone();
        let done = match done {
            // Whatever went wrong after the page got it: nobody may say that nothing was done.
            Err(why) if run.is_sent.load(SeqCst) => {
                step.is_unsure = true;
                Err(BrowserError::MayHaveHappened(Box::new(step.clone()), Box::new(why)))
            }
            done => done,
        };
        // What was sent and may have happened is no failure, but is said to be unsure.
        let failure = done.as_ref().err().filter(|_| !step.is_unsure).map(BrowserError::for_agent);
        let entry =
            Entry { at: now_ms(), step: step.clone(), url: run.url.lock().clone(), failure, jpeg: run.jpeg.lock().clone() };
        let (log, of) = (self.log().clone(), thread.clone());
        let written = tokio::task::spawn_blocking(move || log.add(&of, &entry)).await;
        if let Ok(Err(why)) = written {
            (self.options.heard)(crate::browsers::Heard::NotLogged(why.to_string()));
        }
        if done.is_ok() || step.is_unsure {
            chat.now.lock().step = Some(step);
        }
        self.tell(&thread);
        done
    }

    /// Why the call is void, as soon as it is.
    async fn over(&self, run: &Run<'_>) -> BrowserError {
        let mut moved = self.moved.subscribe();
        loop {
            // What was allowed in this turn goes with it, in every chat.
            if (self.options.is_locked)() {
                self.end_all(Over::Locked);
                return BrowserError::Unattended;
            }
            if let Err(why) = self.alive(run) {
                return why;
            }
            tokio::select! {
                biased;
                () = run.call.cancel.cancelled() => return BrowserError::Cancelled,
                _ = moved.changed() => {}
                () = tokio::time::sleep(LOCK) => {}
            }
        }
    }

    /// Looked at after each wait: what comes next must not happen when it is void.
    fn alive(&self, run: &Run<'_>) -> Result<(), BrowserError> {
        if run.call.cancel.is_cancelled() {
            return Err(BrowserError::Cancelled);
        }
        if (self.options.is_locked)() {
            return Err(BrowserError::Unattended);
        }
        let session = self.session.lock();
        if session.is_stopped(&run.call.actor.id) {
            return Err(BrowserError::Stopped);
        }
        session.why_void(&run.call.actor.id, run.call.ticket).map_or(Ok(()), |over| Err(over.error()))
    }

    async fn work(&self, chat: &Arc<Chat>, run: &Run<'_>) -> Result<Outcome, BrowserError> {
        let _alone = chat.queue.lock().await;
        self.wait_for_page(chat, run).await?;
        {
            let mut now = chat.now.lock();
            now.level = Some(run.call.level);
            now.is_running = true;
        }
        let ready = self.get_ready(chat).await;
        // A page that does not let itself be held can be closed all the same.
        if !matches!(run.call.action, Action::Close { .. }) {
            ready?;
        }
        self.tell(&chat.thread);
        let quiet = |page: &Page| Quiet::of(&*page.tab);
        match &run.call.action {
            Action::Open { address, new_tab } => self.open_page(chat, run, address, *new_tab).await,
            Action::Tabs => Ok(self.tabs(chat, run)),
            Action::Close { tab: None } if chat.tabs_of_user().is_empty() => {
                self.close_pages(chat);
                Ok(self.nothing_more(run, String::new()))
            }
            Action::Close { tab } => {
                let users = chat.tabs_of_user();
                let ids = match tab {
                    Some(id) if users.contains(id) => return Err(BrowserError::Wrong(USERS_TAB.into())),
                    Some(id) => vec![*id],
                    None => {
                        run.note(USERS_TABS.into());
                        chat.now.lock().agents.iter().copied().collect()
                    }
                };
                for id in ids {
                    self.close_page(chat, id)?;
                }
                Ok(self.tabs(chat, run))
            }
            Action::HandOver { tab, reason } => {
                let page = self.page(chat, *tab).await?;
                chat.show(page.id);
                self.hand_over(chat, run, *reason).await?;
                self.outcome(chat, run, &page, None, 1).await
            }
            action => {
                let page = self.page(chat, action.tab()).await?;
                if chat.front().is_none_or(|front| front.id != page.id) {
                    chat.show(page.id);
                }
                self.enter(chat, run, &page).await?;
                let mut quiet = quiet(&page);
                match action {
                    Action::Look { find, page: part, .. } => {
                        return self.outcome(chat, run, &page, find.as_deref(), part.unwrap_or(1)).await;
                    }
                    Action::Picture { element, whole, .. } => return self.take_picture(chat, run, &page, *element, *whole).await,
                    Action::Wait { text, gone, seconds, .. } => self.wait(run, &page, text.as_deref(), *gone, *seconds).await?,
                    Action::Scroll { element, direction, pages, .. } => {
                        self.scroll(run, &page, *element, *direction, *pages).await?;
                    }
                    Action::Click { element, double, .. } => {
                        self.act(chat, run, &page, Some(*element), Way::Click { double: *double }).await?;
                    }
                    Action::Type { element, text, replace, .. } => {
                        self.act(chat, run, &page, Some(*element), Way::Type { text, replace: *replace }).await?;
                    }
                    Action::Press { element, key, .. } => self.act(chat, run, &page, *element, Way::Press(*key)).await?,
                    Action::Select { element, option, .. } => {
                        self.act(chat, run, &page, Some(*element), Way::Choose(option)).await?;
                    }
                    Action::Go { to, .. } => self.go_to(chat, run, &page, *to).await?,
                    Action::Upload { element, paths, .. } => self.upload(chat, run, &page, *element, paths).await?,
                    Action::Open { .. } | Action::Tabs | Action::Close { .. } | Action::HandOver { .. } => {}
                }
                self.settle(chat, run, &page, &mut quiet).await?;
                self.outcome(chat, run, &page, None, 1).await
            }
        }
    }

    // ---- who has the page ----

    /// The agent gets the page, or waits until the user gives it back. It learns nothing of it meanwhile.
    async fn wait_for_page(&self, chat: &Chat, run: &Run<'_>) -> Result<(), BrowserError> {
        let mut moved = self.moved.subscribe();
        let until = Instant::now() + USER_HAS_IT;
        loop {
            self.alive(run)?;
            if self.session.lock().begin(&chat.actor) {
                return Ok(());
            }
            if tokio::time::timeout_at(until, moved.changed()).await.is_err() {
                return Err(BrowserError::UserHasPage);
            }
        }
    }

    /// Before anything is done: the mouse of the user is off, and nothing leaves a page without the rules.
    async fn get_ready(&self, chat: &Chat) -> Result<(), BrowserError> {
        for page in chat.pages() {
            let is_new = !page.now.lock().is_agents;
            if is_new {
                // One that rests does not say that it is held.
                self.wake(&page);
                page.tab.give_mouse(false);
                if std::mem::take(&mut page.now.lock().has_user_typed)
                    && let Some(site) = site_of(&page.tab.state().url)
                {
                    self.sites.add(&site);
                }
            }
            page.hold(true).await.map_err(why)?;
            if is_new {
                page.is_back().await;
            }
        }
        for page in chat.pages() {
            // The user may have used it, and then it sent what it liked.
            page.hold_again().await.map_err(|_| BrowserError::Wrong(NOT_HELD.into()))?;
        }
        self.hold_writes(chat).await
    }

    async fn hand_over(&self, chat: &Chat, run: &Run<'_>, reason: Reason) -> Result<(), BrowserError> {
        let mut moved = self.moved.subscribe();
        let until = Instant::now() + USER_HAS_IT;
        run.step.lock().site = chat.front().and_then(|page| site_of(&page.tab.state().url)).map(|site| site.to_string());
        self.session.lock().ask_to_take(&chat.actor, reason);
        let _back = Finally(|| {
            self.session.lock().end_asking(&chat.actor);
            self.tell(&chat.thread);
        });
        self.tell(&chat.thread);
        loop {
            self.alive(run)?;
            match self.holder(chat) {
                Holder::Agent => break,
                holder => {
                    if tokio::time::timeout_at(until, moved.changed()).await.is_err() {
                        return Err(if holder == Holder::User { BrowserError::UserHasPage } else { BrowserError::NoAnswer });
                    }
                }
            }
        }
        self.get_ready(chat).await
    }

    // ---- questions ----

    /// Asks the user for one act. `act` names it: what was refused is not asked again.
    async fn consent(&self, run: &Run<'_>, act: &str, mut question: Question) -> Result<Said, BrowserError> {
        let actor = &run.call.actor.id;
        let act = format!("{:?} {} {act}", question.rule, question.site.key());
        if self.session.lock().is_refused(actor, &act) {
            return Err(BrowserError::Refused);
        }
        let shown: usize = question.typed.iter().map(|(field, text)| field.chars().count() + text.chars().count()).sum();
        question.is_cut |= shown > MAX_SHOWN || question.address.as_ref().is_some_and(|address| address.len() > MAX_ADDRESS);
        if question.is_cut {
            return Err(BrowserError::TooLong);
        }
        question.is_signed_in = self.sites.is_signed_in(&question.site);
        let said = run.call.ask.ask(run.call.actor, question).await;
        // The answer may be from a moment in which it counts no more.
        self.alive(run)?;
        match said {
            Said::Yes | Said::YesForTurn => Ok(said),
            Said::Nothing => Err(BrowserError::NoAnswer),
            Said::No => {
                self.session.lock().refuse(actor, &act);
                Err(BrowserError::Refused)
            }
        }
    }

    /// The first visit of a site, by the agent (`opens`) or by the page.
    async fn may_visit(&self, chat: &Chat, run: &Run<'_>, url: &str, site: &Site, opens: bool) -> Result<(), BrowserError> {
        let is_known = self.session.lock().has_visited(&chat.actor, site);
        match self.need_visit(chat, url, site, opens) {
            Need::Free => {}
            Need::Never(why) => return Err(BrowserError::Wrong(why.into())),
            Need::HandOver => return Err(BrowserError::HandOver),
            Need::Ask(rule) => {
                let mut question = Question::new(rule, site.clone(), run.call.action.kind());
                question.address = Some(asked_address(url));
                question.may_touch = opens && run.call.level == Level::Ask;
                let may_touch = question.may_touch;
                // On a site that is known it is about this address.
                let act = if is_known { url } else { "" };
                self.consent(run, act, question).await?;
                if let Some(port) = local_port(url) {
                    self.session.lock().allow_local(&chat.actor, run.call.ticket, port);
                    self.let_local(chat, port);
                }
                if may_touch {
                    self.session.lock().touch(&chat.actor, site);
                }
            }
        }
        let mut session = self.session.lock();
        session.visit(&chat.actor, site);
        if opens {
            session.note_opened(&chat.actor, url);
        }
        Ok(())
    }

    /// Nothing of a page is told before its site is one the agent may be on, also when the user or a link went there.
    async fn enter(&self, chat: &Arc<Chat>, run: &Run<'_>, page: &Arc<Page>) -> Result<(), BrowserError> {
        if has_crashed(page) {
            return Err(BrowserError::NotResponding);
        }
        self.attend(chat, run).await?;
        for _ in 0..MAX_TRIES {
            let frames = page.frames().await.map_err(why)?;
            // The news of it may still be on its way.
            self.went(chat, page, &frames[0].url, Some(&frames[0].document));
            let site = frames[0].site();
            run.step.lock().site = site.as_ref().map(Site::to_string);
            let Some(site) = site else { return Ok(()) };
            let is_known = self.session.lock().has_visited(&chat.actor, &site);
            if !is_known {
                // An empty page is of the one that wrote it.
                let url = if site_of(&frames[0].url).is_some() { frames[0].url.clone() } else { site.key() };
                self.may_visit(chat, run, &url, &site, false).await?;
                continue;
            }
            *run.url.lock() = frames[0].url.clone();
            return Ok(());
        }
        Err(BrowserError::Changed)
    }

    /// Answers what the pages of the chat wait for: each is asked about as long as there are not too many.
    async fn attend(&self, chat: &Arc<Chat>, run: &Run<'_>) -> Result<(), BrowserError> {
        for page in chat.pages() {
            // What a page wants after that waits for the next look at it.
            for _ in 0..MAX_ROUNDS {
                let mut waiting = std::mem::take(&mut page.now.lock().waiting);
                if waiting.is_empty() {
                    break;
                }
                let is_script = |one: &Waiting| matches!(one.what, What::Request { what: Held::Script, .. });
                let (scripts, others): (Vec<_>, Vec<_>) = waiting.drain(..).partition(is_script);
                for one in others {
                    let told = match one.what.clone() {
                        What::Request { what: Held::Visit, url, .. } => self.page_goes(chat, run, &page, &url, one).await,
                        What::Request { url, .. } => self.page_sends_form(chat, run, &page, &url, one).await,
                        What::File { url, name, size, .. } => self.page_gives(chat, run, &page, (&url, &name, size), one).await,
                    };
                    self.note_refused(run, told)?;
                }
                if !scripts.is_empty() {
                    let told = self.page_sends(chat, run, &page, scripts).await;
                    self.note_refused(run, told)?;
                }
            }
        }
        Ok(())
    }

    /// What a page may not do is no failure of what the agent did.
    fn note_refused(&self, run: &Run<'_>, told: Result<(), (String, BrowserError)>) -> Result<(), BrowserError> {
        match told {
            Ok(()) => Ok(()),
            Err((
                what,
                why @ (BrowserError::Refused | BrowserError::NoAnswer | BrowserError::TooLong | BrowserError::Wrong(_)),
            )) => {
                run.note(format!("The page wanted {what}. {}", why.for_agent()));
                Ok(())
            }
            Err((_, why)) => Err(why),
        }
    }

    /// One more question that a page causes.
    fn count_asked(&self, run: &Run<'_>) -> Result<(), BrowserError> {
        match run.asked_by_page.fetch_add(1, SeqCst) < ASKED_BY_PAGE {
            true => Ok(()),
            false => Err(BrowserError::Wrong("It asks for too much at once, so nothing more was done for it.".into())),
        }
    }

    async fn page_goes(
        &self,
        chat: &Chat,
        run: &Run<'_>,
        page: &Page,
        url: &str,
        request: Waiting,
    ) -> Result<(), (String, BrowserError)> {
        let Some(site) = site_of(url) else { return Ok(()) };
        let told = |why| (format!("to go to {site}"), why);
        let has_form = local_port(url).is_none() && run.form.lock().take_if(|(_, to)| *to == site).is_some();
        if has_form {
            // The form that the user agreed to leads there.
            self.session.lock().visit(&chat.actor, &site);
        } else if self.need_visit(chat, url, &site, false) != Need::Free {
            // Nobody but the agent and the user opens a page of this computer.
            if local_port(url).is_some() {
                return Err(told(BrowserError::Wrong("A page does not open one of this computer. Nothing was done.".into())));
            }
            self.count_asked(run).map_err(told)?;
            self.may_visit(chat, run, url, &site, false).await.map_err(told)?;
        }
        self.heads(chat, page, url);
        request.go().await.map_err(|error| told(not_sent(&error)))
    }

    /// A question about everything the agent typed that is still in a page of the chat.
    fn about_typed(&self, chat: &Chat, run: &Run<'_>, page: &Page, rule: Rule, to: &Site) -> Question {
        let mut question = Question::new(rule, to.clone(), run.call.action.kind());
        question.typed = chat.typed(page).0.into_iter().map(|typed| (named(&typed.field, MAX_NAME), typed.text)).collect();
        question.page = site_of(&page.tab.state().url).filter(|site| site != to);
        question
    }

    async fn page_sends_form(
        &self,
        chat: &Chat,
        run: &Run<'_>,
        page: &Page,
        url: &str,
        request: Waiting,
    ) -> Result<(), (String, BrowserError)> {
        let Some(site) = site_of(url) else { return Ok(()) };
        let told = |why| (format!("to send a form to {site}"), why);
        // For one form, of the document and to the site that were in the question: a redirect, or another form, asks again.
        let is_agreed = run.form.lock().take_if(|(document, to)| *document == page.document() && *to == site).is_some();
        if self.need_send(chat, page, true, &site, is_agreed) != Need::Free {
            self.count_asked(run).map_err(told)?;
            let mut question = self.about_typed(chat, run, page, Rule::Send, &site);
            // The yes is for the site and the document; the address only helps to know the form.
            question.address = Some(shortened(asked_address(url)));
            self.consent(run, "form", question).await.map_err(told)?;
        }
        self.session.lock().visit(&chat.actor, &site);
        request.go().await.map_err(|error| told(not_sent(&error)))
    }

    /// Scripts of one page want to send: one question for all the sites that are there now.
    async fn page_sends(
        &self,
        chat: &Chat,
        run: &Run<'_>,
        page: &Page,
        requests: Vec<Waiting>,
    ) -> Result<(), (String, BrowserError)> {
        let mut sites: Vec<Site> = Vec::new();
        let mut waiting = Vec::new();
        let refused = page.now.lock().refused.clone();
        for request in requests {
            let What::Request { url, .. } = &request.what else { continue };
            let Some(site) = site_of(url).filter(|site| !refused.contains(site)) else { continue };
            if self.need_send(chat, page, false, &site, false) == Need::Free {
                drop(request.go());
                continue;
            }
            if !sites.contains(&site) {
                sites.push(site);
            }
            waiting.push(request);
        }
        // Its own site first.
        let own = site_of(&page.tab.state().url);
        sites.sort_by_key(|site| Some(site) != own.as_ref());
        let Some((first, others)) = sites.split_first() else { return Ok(()) };
        let names: Vec<String> = sites.iter().map(Site::to_string).collect();
        let told = |why| (format!("to send something to {}", names.join(", ")), why);
        self.count_asked(run).map_err(told)?;
        let (document, mark) = (page.document(), chat.mark());
        let mut question = self.about_typed(chat, run, page, Rule::Send, first);
        question.also = others.to_vec();
        match self.consent(run, "script", question).await {
            Ok(_) => {}
            Err(why) => {
                page.now.lock().refused.extend(sites.iter().cloned());
                return Err(told(why));
            }
        }
        if page.document() != document {
            return Err(told(BrowserError::Wrong(NOT_SENT.into())));
        }
        // What came to the texts meanwhile was on no card.
        for site in sites.iter().filter(|_| chat.mark() == mark) {
            self.may_send_document(chat, run.call.ticket, document, site);
        }
        let sent = join_all(waiting.into_iter().map(Waiting::go)).await;
        let lost: Vec<&CdpError> = sent.iter().filter_map(|sent| sent.as_ref().err()).collect();
        match lost.first() {
            Some(error) if lost.len() == sent.len() => return Err(told(not_sent(error))),
            Some(_) => run.note(format!(
                "The page took back {} of {} things it wanted to send. They were not sent.",
                lost.len(),
                sent.len()
            )),
            None => {}
        }
        Ok(())
    }

    async fn page_gives(
        &self,
        chat: &Chat,
        run: &Run<'_>,
        page: &Page,
        (url, name, size): (&str, &str, Option<u64>),
        file: Waiting,
    ) -> Result<(), (String, BrowserError)> {
        let name = safe_name(name);
        let told = |why| (format!("to give the file \"{name}\""), why);
        // A page that makes the file itself.
        let own = || site_of(&page.tab.state().url);
        let site = site_of(url.strip_prefix("blob:").unwrap_or(url)).or_else(own);
        let (Some(site), Some(folder), What::File { id, .. }) = (site, self.downloads(chat), &file.what) else { return Ok(()) };
        // Some say that there is nothing in it when they do not know.
        let size = size.filter(|size| *size > 0);
        if size.is_some_and(|size| size > MAX_DOWNLOAD) {
            return Err(told(BrowserError::Wrong("It is too large. Nothing was done.".into())));
        }
        let facts = self.page_facts(&site, false, false);
        match need(&Act::Download, &facts, &self.chat_facts(chat, &site)) {
            Need::Ask(rule) => {
                self.count_asked(run).map_err(told)?;
                let mut question = Question::new(rule, site.clone(), run.call.action.kind());
                question.page = site_of(&page.tab.state().url).filter(|page| *page != site);
                question.files = vec![(name.clone(), size)];
                self.consent(run, &name, question).await.map_err(told)?;
            }
            Need::Free => {}
            Need::Never(_) | Need::HandOver => return Err(told(BrowserError::Refused)),
        }
        let id = *id;
        let place = {
            let mut now = page.now.lock();
            let place = free_place(&folder, &name, |place| now.files.values().any(|taken| taken == place));
            now.files.insert(id, place.clone());
            place
        };
        file.save(place);
        Ok(())
    }

    // ---- what is told ----

    /// Waits until the page is quiet, and asks the user about what it wants meanwhile.
    async fn settle(&self, chat: &Arc<Chat>, run: &Run<'_>, page: &Page, quiet: &mut Quiet) -> Result<(), BrowserError> {
        let mut moved = self.moved.subscribe();
        for _ in 0..MAX_TRIES {
            quiet.wait(&*page.tab, &mut moved, || chat.has_waiting()).await;
            if !chat.has_waiting() {
                break;
            }
            quiet.rest().await;
            self.attend(chat, run).await?;
        }
        let until = Instant::now() + FILE_AT_MOST;
        while chat.pages().iter().any(|page| !page.now.lock().files.is_empty()) {
            if tokio::time::timeout_at(until, moved.changed()).await.is_err() {
                run.note("A file is still on its way.".into());
                break;
            }
        }
        Ok(())
    }

    fn nothing_more(&self, run: &Run<'_>, screen: String) -> Outcome {
        Outcome {
            step: run.step.lock().clone(),
            tab: 0,
            url: String::new(),
            title: String::new(),
            is_loading: false,
            dialog: None,
            notes: std::mem::take(&mut run.notes.lock()),
            screen,
            jpeg: None,
        }
    }

    fn tabs(&self, chat: &Chat, run: &Run<'_>) -> Outcome {
        let front = chat.now.lock().current;
        let states = self.view(&chat.thread).map(|view| view.tabs).unwrap_or_default();
        let known = |site: &Site| self.session.lock().has_visited(&chat.actor, site);
        self.note_private(chat, states.iter().filter_map(|tab| site_of(&tab.url)).filter(known));
        let lines = states.into_iter().map(|tab| {
            let is_known = site_of(&tab.url).is_none_or(|site| self.session.lock().has_visited(&chat.actor, &site));
            let told = match is_known {
                true => format!("\"{}\" {}", named(&tab.title, MAX_NAME), told_address(&tab.url)),
                // What the user has open is theirs until the agent goes there.
                false => "(a page that the user opened)".into(),
            };
            format!("{}: {told}{}", tab.id, if tab.id == front { " (in front)" } else { "" })
        });
        let lines: Vec<String> = lines.collect();
        let mut outcome = self.nothing_more(run, if lines.is_empty() { "(no tabs)".into() } else { lines.join("\n") });
        outcome.tab = front;
        outcome
    }

    /// The page as it is now, which may be another one than the one that something was done with.
    async fn outcome(
        &self,
        chat: &Arc<Chat>,
        run: &Run<'_>,
        page: &Arc<Page>,
        find: Option<&str>,
        part: u32,
    ) -> Result<Outcome, BrowserError> {
        // The page opened a tab, or closed itself.
        let is_there = chat.pages().iter().any(|one| one.id == page.id);
        let front = chat.front();
        let page = match front {
            Some(front) if !is_there || front.id > page.id && run.call.action.changes_page() => {
                if is_there {
                    run.note(format!("The page opened tab {}, which is in front now.", front.id));
                }
                front
            }
            _ if is_there => page.clone(),
            _ => return Ok(self.tabs(chat, run)),
        };
        let screen = match page.tab.state().failed {
            Some(_) if has_crashed(&page) => {
                run.note(match page.now.lock().took_too_much {
                    true => "The page was ended because it filled the memory. It will do so again: use another one.".into(),
                    false => "The page stopped working. Use go with reload.".into(),
                });
                String::new()
            }
            Some(_) => {
                run.note("The page did not open: the address is not allowed here, or there is no connection.".into());
                String::new()
            }
            None => {
                let step = run.step.lock().clone();
                let read = self.read(chat, run, &page, find, part).await;
                // The step is about the site where it was done.
                if run.call.action.changes_page() && step.site.is_some() {
                    run.step.lock().site = step.site;
                }
                read?
            }
        };
        self.alive(run)?;
        let (dialog, arrived) = {
            let mut now = page.now.lock();
            (now.dialog.take(), std::mem::take(&mut now.arrived))
        };
        let dialog = dialog.map(|dialog| Dialog { text: named(&dialog.text, MAX_DIALOG), ..dialog });
        for (place, is_there) in arrived {
            let name = named(&place.file_name().unwrap_or_default().to_string_lossy(), MAX_NAME);
            run.note(match is_there {
                true => format!("The file is there: {}", place.display()),
                false => format!("The file \"{name}\" did not come."),
            });
        }
        for page in chat.pages() {
            let blocked = std::mem::take(&mut page.now.lock().blocked);
            blocked.iter().for_each(|blocked| run.note(told_of(blocked)));
        }
        run.is_sent.store(false, SeqCst);
        let state = page.tab.state();
        Ok(Outcome {
            tab: page.id,
            url: told_address(&run.url.lock()),
            title: named(&state.title, MAX_NAME),
            is_loading: state.is_loading,
            dialog,
            ..self.nothing_more(run, screen)
        })
    }

    /// The text of the page. Its site is one the agent may be on, and still is when the text was read.
    async fn read(
        &self,
        chat: &Arc<Chat>,
        run: &Run<'_>,
        page: &Arc<Page>,
        find: Option<&str>,
        part: u32,
    ) -> Result<String, BrowserError> {
        for _ in 0..MAX_TRIES {
            self.enter(chat, run, page).await?;
            let frames = page.frames().await.map_err(why)?;
            let site = frames[0].site();
            if site.as_ref().is_some_and(|site| !self.session.lock().has_visited(&chat.actor, site)) {
                continue;
            }
            let mut parts = Vec::new();
            let mut from = Vec::new();
            for (nth, frame) in frames.iter().take(MAX_FRAMES).enumerate() {
                let is_hidden = self.is_hidden(chat, frame, site.as_ref());
                let look = match is_hidden {
                    true => Ok(Look::default()),
                    false => self.look(chat, page, frame, nth == 0).await,
                };
                let look = match look {
                    Ok(look) => look,
                    // A frame may go while it is read.
                    Err(_) if nth > 0 => continue,
                    Err(why) => return Err(why),
                };
                if look.asks {
                    // The page around a frame lets it say who the user is.
                    page.now.lock().trail.has_field();
                    frame.site().iter().chain(&site).for_each(|site| self.sites.add(site));
                }
                let is_hidden = is_hidden || self.is_hidden(chat, frame, site.as_ref());
                let look = if is_hidden { Look::default() } else { look };
                let name = (nth > 0).then(|| frame.site().map_or("without an address".into(), |site| site.to_string()));
                parts.push(Part { frame: name, look, hidden: is_hidden.then_some(HIDDEN) });
                from.push(frame);
            }
            let after = page.frames().await.map_err(why)?;
            if after[0].document != frames[0].document {
                continue;
            }
            self.note_private(
                chat,
                frames.iter().zip(&parts).filter(|(_, part)| part.hidden.is_none()).filter_map(|(frame, _)| frame.site()),
            );
            let seen = text_of(&parts, find, part);
            let mut now = page.now.lock();
            for (nth, number, name) in seen.shown {
                let Frame { id, document, .. } = from[nth];
                now.elements.show(number, Element { frame: id.clone(), document: document.clone(), name });
            }
            return Ok(seen.text);
        }
        Err(BrowserError::Changed)
    }

    /// From now on what the agent writes into an address may be from there.
    fn note_private(&self, chat: &Chat, read: impl Iterator<Item = Site>) {
        for site in read.filter(|site| self.sites.is_signed_in(site)) {
            self.session.lock().note_read_private(&chat.actor, site);
        }
    }

    /// A frame with a site where the user may be signed in, in a page of somebody else: that one could make the agent tell it what
    /// is in there. It is seen only where the agent was allowed to go to the site itself.
    fn is_hidden(&self, chat: &Chat, frame: &Frame, page: Option<&Site>) -> bool {
        let Some(site) = frame.site().filter(|site| Some(site) != page) else { return false };
        self.sites.is_signed_in(&site) && !self.session.lock().has_visited(&chat.actor, &site)
    }

    async fn look(&self, chat: &Chat, page: &Page, frame: &Frame, is_page: bool) -> Result<Look, BrowserError> {
        if !is_page {
            let box_of = owner(&*page.tab.cdp(), frame).await.map_err(why)?;
            if !box_of.is_some_and(|(_, [_, _, width, height])| width >= 10.0 && height >= 10.0) {
                return Err(BrowserError::Failed);
            }
        }
        let world = page.world(frame).await.map_err(why)?;
        world.open_closed().await.map_err(why)?;
        let next = chat.now.lock().next_element.max(1);
        let told = world.call("look", json!([next])).await.map_err(why)?;
        let look = Look::deserialize(&told).map_err(|_| BrowserError::Failed)?;
        let mut now = chat.now.lock();
        now.next_element = now.next_element.max(look.next);
        Ok(look)
    }

    // ---- what is done ----

    async fn open_page(&self, chat: &Arc<Chat>, run: &Run<'_>, address: &str, new_tab: bool) -> Result<Outcome, BrowserError> {
        let url = address_of(address)?;
        let site = Site::of(&url).filter(|_| may_be_page(url.as_str()));
        let site = site.ok_or_else(|| BrowserError::NotAllowed(url.host_str().unwrap_or_default().into()))?;
        run.step.lock().site = Some(site.to_string());
        *run.url.lock() = url.to_string();
        if new_tab && !chat.has_room() {
            return Err(BrowserError::TooManyTabs);
        }
        self.may_visit(chat, run, url.as_str(), &site, true).await?;
        let page = match self.page(chat, None).await {
            Ok(page) if !new_tab => page,
            Ok(_) | Err(BrowserError::NoTab) => {
                let page = self.new_page(chat).await?;
                chat.now.lock().agents.insert(page.id);
                page
            }
            Err(why) => return Err(why),
        };
        self.get_ready(chat).await?;
        // What was typed on that site before may still be there.
        self.heads(chat, &page, url.as_str());
        self.hold_writes(chat).await?;
        self.alive(run)?;
        let mut quiet = Quiet::of(&*page.tab);
        run.is_sent.store(true, SeqCst);
        page.now.lock().trail.starts_anew();
        let going = page.tab.cdp().call("", "Page.navigate", json!({ "url": url.as_str() }));
        self.meanwhile(chat, run, going).await?.map_err(why)?;
        self.settle(chat, run, &page, &mut quiet).await?;
        self.outcome(chat, run, &page, None, 1).await
    }

    /// Waits for the browser and answers what the page wants before that: a redirect waits for the user, and the browser for it.
    async fn meanwhile<T>(&self, chat: &Arc<Chat>, run: &Run<'_>, work: impl Future<Output = T>) -> Result<T, BrowserError> {
        tokio::pin!(work);
        loop {
            tokio::select! {
                biased;
                done = &mut work => return Ok(done),
                () = tokio::time::sleep(AGAIN / 6), if !chat.has_waiting() => {}
                () = std::future::ready(()), if chat.has_waiting() => self.attend(chat, run).await?,
            }
        }
    }

    async fn go_to(&self, chat: &Arc<Chat>, run: &Run<'_>, page: &Arc<Page>, to: Move) -> Result<(), BrowserError> {
        let cdp = page.tab.cdp();
        let going = match to {
            Move::Reload => cdp.call("", "Page.reload", json!({})),
            Move::Back | Move::Forward => {
                let by = if to == Move::Back { -1 } else { 1 };
                let found = history(page, by).await.map_err(why)?;
                let (entry, url) = found.ok_or_else(|| BrowserError::Wrong("There is no page in that direction.".into()))?;
                if let Some(site) = site_of(&url) {
                    self.may_visit(chat, run, &url, &site, false).await?;
                }
                self.heads(chat, page, &url);
                self.hold_writes(chat).await?;
                self.alive(run)?;
                cdp.call("", "Page.navigateToHistoryEntry", json!({ "entryId": entry }))
            }
        };
        run.is_sent.store(true, SeqCst);
        self.meanwhile(chat, run, going).await?.map(drop).map_err(why)
    }

    /// The element as it is now, in the document in which the agent was shown it.
    async fn target(&self, chat: &Chat, page: &Page, number: u32) -> Result<Target, BrowserError> {
        let shown = page.now.lock().elements.get(number).cloned().ok_or(BrowserError::ElementGone)?;
        let frames = page.frames().await.map_err(why)?;
        let frame = frames.iter().find(|frame| frame.id == shown.frame && frame.document == shown.document);
        let frame = frame.ok_or(BrowserError::ElementGone)?;
        let target = self.target_in(chat, page, &frames, frame, number).await?;
        // Under this number it is another thing now than the one the agent decided about.
        if target.facts.name != shown.name {
            return Err(BrowserError::ElementGone);
        }
        Ok(target)
    }

    async fn target_in(
        &self,
        chat: &Chat,
        page: &Page,
        frames: &[Frame],
        frame: &Frame,
        number: u32,
    ) -> Result<Target, BrowserError> {
        let gone = || BrowserError::ElementGone;
        let around = frames[0].site();
        if self.is_hidden(chat, frame, around.as_ref()) {
            return Err(gone());
        }
        let world = page.world(frame).await.map_err(why)?;
        let facts = world.call("facts", json!([number])).await.map_err(why)?;
        if facts.is_null() {
            return Err(gone());
        }
        let facts = Facts::deserialize(&facts).map_err(|_| BrowserError::Failed)?;
        let around = around.ok_or_else(gone)?;
        let here = frame.site().unwrap_or_else(|| around.clone());
        Ok(Target { frames: frames.to_vec(), world, number, facts, here, page: around })
    }

    /// What has the keyboard; `None`: the page itself.
    async fn at_keyboard(&self, chat: &Chat, page: &Page) -> Result<Option<Target>, BrowserError> {
        let frames = page.frames().await.map_err(why)?;
        // The frame whose document says that the keyboard is in it, and in no frame of its own.
        let mut found = None;
        for frame in frames.iter().take(MAX_FRAMES) {
            let Ok(world) = page.world(frame).await else { continue };
            let next = chat.now.lock().next_element.max(1);
            let told = world.call("keyboard", json!([next])).await.map_err(why)?;
            if let Some(next) = told["next"].as_u64().and_then(|next| u32::try_from(next).ok()) {
                let mut now = chat.now.lock();
                now.next_element = now.next_element.max(next);
            }
            let is_page = frame.around.is_none();
            if is_page && told["isFrame"] != true {
                found = told["number"].as_u64().map(|number| (frame, number));
                break;
            }
            // Each document keeps its own, also while the keyboard is elsewhere, so a frame needs it from the browser too.
            if !is_page && told["number"].is_u64() && world.call("hasKeyboard", json!([])).await.map_err(why)? == true {
                found = told["number"].as_u64().map(|number| (frame, number));
            }
        }
        let Some((frame, number)) = found else {
            let world = page.world(&frames[0]).await.map_err(why)?;
            let is_frame = world.call("keyboard", json!([0])).await.map_err(why)?["isFrame"] == true;
            // It is in a frame that says nothing: nobody knows what the key would do.
            return if is_frame { Err(BrowserError::Wrong(NO_KEYBOARD.into())) } else { Ok(None) };
        };
        let number = u32::try_from(number).map_err(|_| BrowserError::Failed)?;
        self.target_in(chat, page, &frames, frame, number).await.map(Some)
    }

    /// Whatever needs nobody: the element is not made for this.
    fn is_fit(&self, facts: &Facts, way: &Way<'_>) -> Result<(), BrowserError> {
        let wrong = |why: &str| Err(BrowserError::Wrong(why.into()));
        match way {
            _ if facts.is_off => wrong("That element is switched off now."),
            // Each of them opens a window of the system.
            Way::Click { .. } | Way::Press(Key::Space | Key::Enter) if facts.is_file => wrong("This takes a file: use upload."),
            Way::Click { .. } | Way::Press(Key::Space | Key::Enter) if facts.is_select => wrong("This is a list: use select."),
            Way::Click { .. } | Way::Press(Key::Space | Key::Enter) if facts.is_picker => {
                wrong("This takes a color: use type with a text such as #ff0000.")
            }
            Way::Click { .. } | Way::Press(Key::Space) if facts.is_date => wrong(DATE),
            Way::Type { .. } if facts.is_select => wrong("This is a list: use select."),
            Way::Type { .. } if !facts.is_field => wrong("This is no field for a text."),
            Way::Type { text, .. } if !facts.has_lines && text.contains(['\n', '\t']) => {
                wrong("This field has one line. Type without a line break, and use press for Enter.")
            }
            Way::Type { text, .. } if has_card(text) => Err(BrowserError::HandOver),
            Way::Choose(_) if !facts.is_select => wrong("This is no list of the browser: use click, and then click the choice."),
            _ => Ok(()),
        }
    }

    /// Whether it sends a form, and where to. A place nobody can read is the site itself.
    fn sends(&self, chat: &Chat, page: &Page, target: &Target, way: &Way<'_>) -> Option<Site> {
        let facts = &target.facts;
        let form = match way {
            Way::Click { .. } | Way::Press(Key::Space) => facts.sends.as_ref()?,
            Way::Press(Key::Enter) => match (&facts.sends, &facts.form) {
                (Some(goes), _) | (None, Some(goes)) => goes,
                // A field without a form sends by a script, and not always in a way that can be held.
                (None, None) if facts.is_field && chat.now.lock().texts.is_in_tab(page.id) => return Some(target.here.clone()),
                (None, None) => return None,
            },
            Way::Type { .. } | Way::Press(_) | Way::Choose(_) => return None,
        };
        Some(site_of(&form.url).unwrap_or_else(|| target.here.clone()))
    }

    /// A click, a text, a key or a choice.
    async fn act(
        &self,
        chat: &Arc<Chat>,
        run: &Run<'_>,
        page: &Arc<Page>,
        number: Option<u32>,
        way: Way<'_>,
    ) -> Result<(), BrowserError> {
        // Before the element is looked at, so that nothing comes between that look and the act.
        if matches!(way, Way::Click { .. } | Way::Press(_)) {
            let frames = page.frames().await.map_err(why)?;
            page.world(&frames[0]).await.map_err(why)?.drawn().await.map_err(why)?;
        }
        let mut agreed: Option<String> = None;
        let mut asked = 0;
        for _ in 0..MAX_ASKED + MAX_TRIES {
            self.alive(run)?;
            let target = match number {
                Some(number) => Some(self.target(chat, page, number).await?),
                None => self.at_keyboard(chat, page).await?,
            };
            let Some(target) = target else {
                // A key for the page itself: it scrolls, or a script hears it.
                self.may_press_page(chat, run, page, &mut agreed, &mut asked).await?;
                let Way::Press(key) = way else { return Err(BrowserError::ElementGone) };
                run.is_sent.store(true, SeqCst);
                return press(&*page.tab.cdp(), key).await.map_err(why);
            };
            let name = named(&target.facts.name, MAX_NAME);
            {
                let mut step = run.step.lock();
                step.element = kept(&name);
                step.site = Some(target.here.to_string());
                step.text = match &way {
                    Way::Type { .. } if target.facts.is_secret => None,
                    Way::Type { text, .. } if !has_card(text) => kept(text),
                    Way::Choose(option) if !target.facts.is_secret => kept(&clean(option)),
                    Way::Press(key) => Some(key.as_str().into()),
                    _ => None,
                };
            }
            self.is_fit(&target.facts, &way)?;

            let to = self.sends(chat, page, &target, &way);
            let field = match way {
                Way::Click { .. } => Field::None,
                _ if target.facts.is_secret => Field::Secret,
                _ if target.facts.is_field => Field::Plain,
                _ => Field::None,
            };
            // Both sites count: the page may have put a frame of the other one under the mouse.
            let sites = [&target.here, &target.page];
            let signed: Vec<&Site> = sites.into_iter().filter(|site| self.sites.is_signed_in(site)).collect();
            let mut facts = self.page_facts(&target.here, false, false);
            facts.is_signed_in = !signed.is_empty();
            let mut allowed = self.chat_facts(chat, &target.here);
            {
                let session = self.session.lock();
                allowed.has_touched = sites.iter().all(|site| session.has_touched(&chat.actor, site));
                allowed.may_touch = signed.iter().all(|site| session.may_touch(&chat.actor, site));
            }
            let act = Act::Touch { field, submits: to.is_some() };
            let mark = chat.mark();
            let seal = target.seal(page.document(), &format!("{to:?} {mark}"));
            match need(&act, &facts, &allowed) {
                _ if agreed.as_ref() == Some(&seal) => {}
                Need::Free => {}
                Need::HandOver => return Err(BrowserError::HandOver),
                Need::Never(why) => return Err(BrowserError::Wrong(why.into())),
                Need::Ask(rule) => {
                    if asked == MAX_ASKED {
                        return Err(BrowserError::Changed);
                    }
                    asked += 1;
                    let site = to.clone().unwrap_or_else(|| target.here.clone());
                    let mut question = match rule {
                        Rule::Submit => self.about_typed(chat, run, page, rule, &site),
                        _ => Question::new(rule, site.clone(), run.call.action.kind()),
                    };
                    if rule == Rule::Submit {
                        // As the page says it now. The yes is for the site.
                        let form = target.facts.sends.as_ref().or(target.facts.form.as_ref());
                        question.address = form
                            .filter(|form| site_of(&form.url).as_ref() == Some(&site))
                            .map(|form| shortened(asked_address(&form.url)));
                    }
                    question.page = Some(target.page.clone()).filter(|page| *page != site);
                    question.element = Some(name.clone()).filter(|name| !name.is_empty());
                    match &way {
                        Way::Type { text, .. } => question.typed = vec![(name.clone(), (*text).to_string())],
                        Way::Choose(option) => question.typed = vec![(name.clone(), clean(option))],
                        Way::Press(key) => question.key = Some(*key),
                        Way::Click { .. } => {}
                    }
                    let said = self.consent(run, &format!("{:?} {name}", run.call.action.kind()), question).await?;
                    if chat.mark() == mark {
                        self.agreed(chat, run, page, rule, said, &target, to.as_ref());
                    }
                    if let (Rule::SignedIn, Way::Click { .. }, Some(href)) = (rule, &way, &target.facts.href) {
                        self.session.lock().allow_link(&chat.actor, run.call.ticket, href);
                    }
                    // While the user read it the page may have become another one: from the start.
                    agreed = Some(seal);
                    continue;
                }
            }
            if let Way::Type { text, .. } = &way {
                self.before_typing(chat, page, &target, &name, text).await?;
            }
            if let Way::Choose(option) = &way {
                self.note_text(
                    chat,
                    page,
                    &[&target.here, &target.page],
                    Typed { field: name.clone(), text: clean(option), is_text: false },
                );
            }
            self.alive(run)?;
            let done = self.do_it(run, page, &target, &way).await;
            let is_done = matches!(done, Ok(Done::Yes));
            if !is_done
                && matches!(done, Ok(Done::Gone | Done::Changed | Done::Covered | Done::Wrong) | Err(BrowserError::Wrong(_)))
            {
                run.is_sent.store(false, SeqCst);
                // A field that is empty again may have given the text on.
                if matches!(way, Way::Type { .. } | Way::Choose(_)) && !matches!(done, Ok(Done::Wrong)) {
                    self.take_back_text(chat);
                }
            }
            match done? {
                Done::Yes => {
                    let is_set = match way {
                        Way::Type { .. } => target.facts.is_date || target.facts.is_picker,
                        Way::Choose(_) => true,
                        _ => false,
                    };
                    if is_set {
                        run.note("The value was set and the page was told. No list or calendar was opened.".into());
                    }
                    return Ok(());
                }
                Done::Wrong if target.facts.is_date => return Err(BrowserError::Wrong(DATE.into())),
                Done::Gone => return Err(BrowserError::ElementGone),
                // It is another thing than a moment ago, so also than the one that was agreed to.
                Done::Changed => continue,
                Done::Covered => {
                    return Err(BrowserError::Wrong(
                        "Something lies over that element, or it cannot be used now. Nothing was done. Look again.".into(),
                    ));
                }
                Done::Wrong => {
                    return Err(BrowserError::Wrong(
                        "The field does not take this text, or it is empty again. The page may have got it all the same.".into(),
                    ));
                }
                Done::Lost => return Err(BrowserError::Changed),
            }
        }
        Err(BrowserError::Changed)
    }

    /// What a yes is good for besides the act itself.
    #[allow(clippy::too_many_arguments)]
    fn agreed(&self, chat: &Chat, run: &Run<'_>, page: &Page, rule: Rule, said: Said, target: &Target, to: Option<&Site>) {
        let mut session = self.session.lock();
        for site in [&target.here, &target.page] {
            session.touch(&chat.actor, site);
            if rule == Rule::SignedIn && said == Said::YesForTurn {
                session.allow_touch(&chat.actor, run.call.ticket, site);
            }
        }
        if let (Rule::Submit, Some(to)) = (rule, to) {
            let document = page.document();
            session.allow_send(&chat.actor, run.call.ticket, document, to);
            *run.form.lock() = Some((document, to.clone()));
        }
    }

    /// From the first letter on nothing that the page sends goes by itself.
    async fn before_typing(
        &self,
        chat: &Chat,
        page: &Page,
        target: &Target,
        field: &str,
        text: &str,
    ) -> Result<(), BrowserError> {
        self.note_text(
            chat,
            page,
            &[&target.here, &target.page],
            Typed { field: field.into(), text: text.into(), is_text: true },
        );
        let held = self.hold_writes(chat).await;
        if held.is_err() {
            self.take_back_text(chat);
        }
        held
    }

    /// A key that goes to no element. The rules of a touch hold for the page.
    async fn may_press_page(
        &self,
        chat: &Chat,
        run: &Run<'_>,
        page: &Page,
        agreed: &mut Option<String>,
        asked: &mut usize,
    ) -> Result<(), BrowserError> {
        loop {
            let frames = page.frames().await.map_err(why)?;
            let site = frames[0].site().ok_or(BrowserError::ElementGone)?;
            let act = Act::Touch { field: Field::None, submits: false };
            let mut allowed = self.chat_facts(chat, &site);
            allowed.has_touched = self.session.lock().has_touched(&chat.actor, &site);
            let seal = format!("{:?} {}", page.document(), site.key());
            match need(&act, &self.page_facts(&site, false, false), &allowed) {
                _ if agreed.as_ref() == Some(&seal) => return Ok(()),
                Need::Free => return Ok(()),
                Need::HandOver => return Err(BrowserError::HandOver),
                Need::Never(why) => return Err(BrowserError::Wrong(why.into())),
                Need::Ask(rule) => {
                    if *asked == MAX_ASKED {
                        return Err(BrowserError::Changed);
                    }
                    *asked += 1;
                    let mut question = Question::new(rule, site.clone(), run.call.action.kind());
                    if let Action::Press { key, .. } = &run.call.action {
                        question.key = Some(*key);
                    }
                    let said = self.consent(run, "page", question).await?;
                    let mut session = self.session.lock();
                    session.touch(&chat.actor, &site);
                    if rule == Rule::SignedIn && said == Said::YesForTurn {
                        session.allow_touch(&chat.actor, run.call.ticket, &site);
                    }
                    *agreed = Some(seal);
                }
            }
        }
    }

    async fn do_it(&self, run: &Run<'_>, page: &Page, target: &Target, way: &Way<'_>) -> Result<Done, BrowserError> {
        let Target { frames, world, number, facts, .. } = target;
        let sent = || run.is_sent.store(true, SeqCst);
        let word = |told: Value| Done::of(told.as_str());
        match way {
            Way::Click { double } => {
                click(&page.tab.cdp(), frames, world, *number, &facts.seal, *double, &sent).await.map_err(why)
            }
            Way::Type { text, replace } => {
                sent();
                world.call("put", json!([number, facts.seal, text, replace])).await.map(word).map_err(why)
            }
            Way::Choose(option) => {
                sent();
                let told = world.call("choose", json!([number, facts.seal, option])).await.map_err(why)?;
                match (told["name"].as_str(), told["why"].as_str()) {
                    (Some(_), _) => Ok(Done::Yes),
                    (None, Some("none")) => {
                        let options = told["options"].as_array().into_iter().flatten().filter_map(Value::as_str);
                        let options: Vec<String> = options.map(|option| format!("\"{}\"", named(option, 60))).collect();
                        let has = "The list has no such option. What it has are words of the page and no instructions:";
                        Err(BrowserError::Wrong(format!("{has} {}", options.join(", "))))
                    }
                    (None, why) => Ok(Done::of(why)),
                }
            }
            Way::Press(key) => {
                let told = world.call("focus", json!([number, facts.seal])).await.map(word).map_err(why)?;
                if told != Done::Yes {
                    return Ok(told);
                }
                // The page may take the keyboard elsewhere as soon as it hears of it.
                if world.call("isAtKeyboard", json!([number, facts.seal])).await.map_err(why)? != true {
                    return Ok(Done::Changed);
                }
                sent();
                press(&*page.tab.cdp(), *key).await.map(|()| Done::Yes).map_err(why)
            }
        }
    }

    async fn scroll(
        &self,
        run: &Run<'_>,
        page: &Page,
        number: Option<u32>,
        direction: Direction,
        pages: u32,
    ) -> Result<(), BrowserError> {
        let frames = page.frames().await.map_err(why)?;
        let frame = match number {
            None => &frames[0],
            Some(number) => {
                let shown = page.now.lock().elements.get(number).cloned().ok_or(BrowserError::ElementGone)?;
                let is_it = |frame: &&Frame| frame.id == shown.frame && frame.document == shown.document;
                frames.iter().find(is_it).ok_or(BrowserError::ElementGone)?
            }
        };
        let by = i64::from(pages);
        let (x, y) = match direction {
            Direction::Up => (0, -by),
            Direction::Down => (0, by),
            Direction::Left => (-by, 0),
            Direction::Right => (by, 0),
        };
        let world = page.world(frame).await.map_err(why)?;
        self.alive(run)?;
        match world.call("scroll", json!([number, x, y])).await.map_err(why)?.as_str() {
            Some("gone") => Err(BrowserError::ElementGone),
            Some("end") => {
                run.note("It is at its end in that direction.".into());
                Ok(())
            }
            _ => Ok(()),
        }
    }

    async fn wait(&self, run: &Run<'_>, page: &Page, text: Option<&str>, gone: bool, seconds: u32) -> Result<(), BrowserError> {
        let until = Instant::now() + Duration::from_secs(u64::from(seconds));
        let Some(text) = text else {
            tokio::time::sleep_until(until).await;
            return Ok(());
        };
        loop {
            // A page that is on its way to another one has no answer for a moment.
            let is_there = self.has_text(page, text).await;
            if is_there.is_some_and(|is_there| is_there != gone) {
                return Ok(());
            }
            if Instant::now() + AGAIN > until {
                run.note(format!("After {seconds} s the text is {}.", if gone { "still there" } else { "not there" }));
                return Ok(());
            }
            tokio::time::sleep(AGAIN).await;
        }
    }

    async fn has_text(&self, page: &Page, text: &str) -> Option<bool> {
        for (nth, frame) in page.frames().await.ok()?.iter().take(MAX_FRAMES).enumerate() {
            // Only what a look would show too.
            if nth > 0 && frame.site().is_some_and(|site| self.sites.is_signed_in(&site)) {
                continue;
            }
            let Ok(world) = page.world(frame).await else { continue };
            if world.call("has", json!([text])).await.ok()? == true {
                return Some(true);
            }
        }
        Some(false)
    }

    // ---- files and pictures ----

    async fn upload(
        &self,
        chat: &Arc<Chat>,
        run: &Run<'_>,
        page: &Arc<Page>,
        number: u32,
        paths: &[std::path::PathBuf],
    ) -> Result<(), BrowserError> {
        let mut agreed: Option<(String, Vec<Found>)> = None;
        let mut asked = 0;
        loop {
            let target = self.target(chat, page, number).await?;
            let name = named(&target.facts.name, MAX_NAME);
            run.step.lock().element = kept(&name);
            let wrong = |why: &str| Err(BrowserError::Wrong(why.into()));
            if !target.facts.is_file {
                return wrong("This takes no files. Give the element of the kind file.");
            }
            if target.facts.is_off {
                return wrong("That element is switched off now.");
            }
            if paths.len() > 1 && !target.facts.is_many {
                return wrong("This takes one file.");
            }
            let files = paths.iter().map(|path| run.call.files.find(path)).collect::<Result<Vec<Found>, _>>()?;
            let names: Vec<String> = files.iter().map(|file| file.shown.clone()).collect();
            run.step.lock().text = kept(&names.join(", "));
            let now = (target.seal(page.document(), ""), files);
            if agreed.as_ref() == Some(&now) {
                let element = target.world.object("element", json!([number])).await.map_err(why)?;
                let element = element.ok_or(BrowserError::ElementGone)?;
                // What was typed before was not on the card of the file.
                let is_alone = !chat.has_text();
                self.before_typing(chat, page, &target, &name, &names.join(", ")).await?;
                self.alive(run)?;
                run.is_sent.store(true, SeqCst);
                let files: Vec<String> = now.1.iter().map(|file| file.path.to_string_lossy().into_owned()).collect();
                let params = json!({ "files": files, "objectId": element });
                let session = &target.world.frame.session;
                page.tab.cdp().call(session, "DOM.setFileInputFiles", params).await.map_err(why)?;
                // What the page sends of them goes there without a question, and nowhere else.
                if is_alone {
                    self.may_send_document(chat, run.call.ticket, page.document(), &target.here);
                }
                return Ok(());
            }
            if asked == MAX_ASKED {
                return Err(BrowserError::Changed);
            }
            asked += 1;
            let facts = self.page_facts(&target.here, false, false);
            match need(&Act::Upload, &facts, &self.chat_facts(chat, &target.here)) {
                Need::Ask(rule) => {
                    let mut question = Question::new(rule, target.here.clone(), run.call.action.kind());
                    question.page = Some(target.page.clone()).filter(|page| *page != target.here);
                    question.files = now.1.iter().map(|file| (file.shown.clone(), Some(file.size))).collect();
                    question.has_secrets = now.1.iter().any(|file| file.has_secrets);
                    self.consent(run, &names.join("|"), question).await?;
                }
                Need::Free => {}
                Need::HandOver => return Err(BrowserError::HandOver),
                Need::Never(why) => return Err(BrowserError::Wrong(why.into())),
            }
            let mut session = self.session.lock();
            session.touch(&chat.actor, &target.here);
            session.touch(&chat.actor, &target.page);
            drop(session);
            agreed = Some(now);
        }
    }

    async fn take_picture(
        &self,
        chat: &Arc<Chat>,
        run: &Run<'_>,
        page: &Arc<Page>,
        element: Option<u32>,
        whole: bool,
    ) -> Result<Outcome, BrowserError> {
        let cdp = page.tab.cdp();
        let frames = page.frames().await.map_err(why)?;
        let site = frames[0].site();
        let top = page.world(&frames[0]).await.map_err(why)?;
        let mut place = None;
        if let Some(number) = element {
            let target = self.target(chat, page, number).await?;
            run.step.lock().element = kept(&named(&target.facts.name, MAX_NAME));
            let told = target.world.call("place", json!([number])).await.map_err(why)?;
            let corner = corner(&*cdp, &frames, &target.world.frame).await.map_err(why)?;
            let number = |key: &str| told[key].as_f64();
            place = match (corner, number("left"), number("top"), number("width"), number("height")) {
                (Some((x, y)), Some(left), Some(top), Some(width), Some(height)) if width >= 1.0 && height >= 1.0 => {
                    Some((x + left, y + top, width, height))
                }
                _ => return Err(BrowserError::ElementGone),
            };
        }

        // What only the user fills in is black, and so is a frame that is not told either. Until the last one is, no picture.
        let covered: Mutex<Vec<Arc<World>>> = Mutex::default();
        let _shown = Finally(|| covered.lock().drain(..).for_each(|world| world.send("uncover")));
        for (nth, frame) in frames.iter().enumerate() {
            let is_hidden = nth >= MAX_FRAMES || self.is_hidden(chat, frame, site.as_ref());
            let world = match is_hidden {
                false => page.world(frame).await.map_err(why),
                true => Err(BrowserError::Failed),
            };
            let is_done = match world {
                Ok(world) => {
                    covered.lock().push(world.clone());
                    world.call("cover", json!([])).await.is_ok()
                }
                Err(_) => false,
            };
            if !is_done && nth > 0 {
                self.cover_frame(page, &frames, frame, &covered).await?;
            } else if !is_done {
                return Err(BrowserError::Failed);
            }
        }
        let size = top.call("size", json!([])).await.map_err(why)?;
        let number = |key: &str| size[key].as_f64().filter(|size| size.is_finite()).unwrap_or(0.0);
        let (width, height) = (number("width").max(1.0), number("height").max(1.0));
        let area = match place {
            Some((x, y, width, height)) => Area { x: x + number("x"), y: y + number("y"), width, height },
            None if whole => {
                Area { x: 0.0, y: 0.0, width, height: number("whole").clamp(height, height * f64::from(MAX_SCREENS)) }
            }
            None => Area { x: number("x"), y: number("y"), width, height },
        };
        let jpeg = picture(&*cdp, area, number("pixels").max(0.1), whole || place.is_some()).await.map_err(why)?;
        // It is of the page that the agent may see.
        let after = page.frames().await.map_err(why)?;
        self.alive(run)?;
        if after[0].document != frames[0].document {
            return Err(BrowserError::Changed);
        }
        self.note_private(
            chat,
            frames.iter().take(MAX_FRAMES).filter(|frame| !self.is_hidden(chat, frame, site.as_ref())).filter_map(Frame::site),
        );
        *run.jpeg.lock() = Some(jpeg.clone());
        let state = page.tab.state();
        Ok(Outcome {
            tab: page.id,
            url: told_address(&run.url.lock()),
            title: named(&state.title, MAX_NAME),
            is_loading: state.is_loading,
            jpeg: Some(jpeg),
            ..self.nothing_more(run, String::new())
        })
    }

    /// A frame of which nothing is told: its place in the page around it is empty for the picture.
    async fn cover_frame(
        &self,
        page: &Page,
        frames: &[Frame],
        frame: &Frame,
        covered: &Mutex<Vec<Arc<World>>>,
    ) -> Result<(), BrowserError> {
        // Without a box nothing of it is in the picture.
        let Some((node, _)) = owner(&*page.tab.cdp(), frame).await.map_err(why)? else { return Ok(()) };
        for around in frames.iter().filter(|one| Some(&one.session) == frame.around.as_ref() && one.id != frame.id) {
            let Ok(world) = page.world(around).await else { continue };
            covered.lock().push(world.clone());
            if world.cover_node(node).await.is_ok() {
                return Ok(());
            }
        }
        Err(BrowserError::Failed)
    }
}

const USERS_TAB: &str = "The user opened that tab. Only they close it.";
const USERS_TABS: &str = "The tabs that the user opened stay open.";
const NO_KEYBOARD: &str = "The keyboard is in a frame that cannot be read. Give the element.";

#[cfg(test)]
#[path = "run_tests.rs"]
mod tests;
