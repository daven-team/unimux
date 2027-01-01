//! Who has the page of a chat, and what the user allowed, refused and stopped. Pure: nothing in here waits or is written down, so
//! no file can allow anything.
//!
//! What a chat may do ends with the turn that got it. A stop and a no last until the user writes, for the agent and for the ones
//! that work on the same.

use std::collections::{BTreeSet, HashMap, HashSet};

use crate::action::Reason;
use crate::error::BrowserError;
use crate::limits::MAX_REFUSED;
use crate::site::Site;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Holder {
    #[default]
    Nobody,
    Agent,
    User,
    /// The agent asked the user to take the page, and waits.
    Asked(Reason),
}

impl Holder {
    /// As the panel names it (`BrowserHolder` in src/shared/browser.ts).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Nobody => "nobody",
            Self::Agent => "agent",
            Self::User => "user",
            Self::Asked(_) => "asked",
        }
    }

    /// The mouse and the keys of the user reach the page.
    pub fn is_users(self) -> bool {
        matches!(self, Self::Nobody | Self::User)
    }
}

/// Why nothing that began before counts any more.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Over {
    /// The user stopped it.
    Stopped,
    /// The turn is over, or nobody watches it any more.
    Turn,
    /// The user took the page.
    Taken,
    /// Switched off or paused.
    Off,
    /// Nobody is at the computer.
    Locked,
}

impl Over {
    pub fn error(self) -> BrowserError {
        match self {
            Self::Stopped => BrowserError::Stopped,
            Self::Turn => BrowserError::NoTurn,
            Self::Taken => BrowserError::UserHasPage,
            Self::Off => BrowserError::Off,
            Self::Locked => BrowserError::Unattended,
        }
    }
}

/// What was true when a call began.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ticket {
    all: u64,
    own: u64,
}

/// One document of one tab: consents about what it sends are for it alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Document {
    pub tab: u32,
    pub number: u64,
}

#[derive(Default)]
struct Chat {
    /// How often everything of it ended, and why the last time.
    voided: Option<(u64, Over)>,
    holder: Holder,
    /// The agent did something in this turn, so it gets the page back from the user.
    is_at_it: bool,
    /// Until the chat closes.
    visited: HashSet<Site>,
    touched: HashSet<Site>,
    /// The addresses that `open` went to.
    opened: HashSet<String>,
    local: BTreeSet<u16>,
    /// Until the end of the turn.
    may_touch: HashSet<Site>,
    /// The addresses of links that the user agreed to click.
    links: HashSet<String>,
    /// Where the agent read a page while the user may be signed in there. The model has it for as long as the chat is there.
    read_private: HashSet<Site>,
    may_send: HashSet<(Document, Site)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum What {
    Everything,
    /// One act, by the words that name it.
    Act(String),
}

/// A no or a stop. It is about the work and not about one of the agents that do it: whoever works for one of `who` has it too.
struct No {
    /// The agent it was said to, and the one the user talks to.
    who: Vec<String>,
    what: What,
    /// Which one of all that the user said it was ([`Session::nos`]).
    at: u64,
}

/// By the ID of the agent, `thread:<id>`.
#[derive(Default)]
pub struct Session {
    chats: HashMap<String, Chat>,
    all_voided: Option<(u64, Over)>,
    /// Each agent that works for others, itself first, up to the one the user talks to.
    chains: HashMap<String, Vec<String>>,
    refused: Vec<No>,
    nos: u64,
}

fn once_more(voided: &mut Option<(u64, Over)>, why: Over) {
    *voided = Some((voided.map_or(1, |(count, _)| count + 1), why));
}

impl Session {
    fn chat(&mut self, actor: &str) -> &mut Chat {
        self.chats.entry(actor.to_string()).or_default()
    }

    pub fn ticket(&self, actor: &str) -> Ticket {
        let count = |voided: Option<(u64, Over)>| voided.map_or(0, |(count, _)| count);
        Ticket { all: count(self.all_voided), own: count(self.chats.get(actor).and_then(|chat| chat.voided)) }
    }

    /// Why nothing that began with `ticket` counts any more; `None` while it does.
    pub fn why_void(&self, actor: &str, ticket: Ticket) -> Option<Over> {
        let now = self.ticket(actor);
        let own = self.chats.get(actor).and_then(|chat| chat.voided).filter(|_| now.own != ticket.own);
        own.or(self.all_voided.filter(|_| now.all != ticket.all)).map(|(_, why)| why)
    }

    // ---- who has the page ----

    pub fn holder(&self, actor: &str) -> Holder {
        self.chats.get(actor).map(|chat| chat.holder).unwrap_or_default()
    }

    /// The agent begins something. False: the user has the page.
    pub fn begin(&mut self, actor: &str) -> bool {
        let chat = self.chat(actor);
        chat.is_at_it = true;
        if chat.holder == Holder::Nobody {
            chat.holder = Holder::Agent;
        }
        chat.holder != Holder::User
    }

    /// The agent asks the user to take the page. They may have taken it a moment ago.
    pub fn ask_to_take(&mut self, actor: &str, reason: Reason) {
        let chat = self.chat(actor);
        if chat.holder != Holder::User {
            chat.holder = Holder::Asked(reason);
        }
    }

    /// Nobody took it.
    pub fn end_asking(&mut self, actor: &str) {
        let chat = self.chat(actor);
        if matches!(chat.holder, Holder::Asked(_)) {
            chat.holder = if chat.is_at_it { Holder::Agent } else { Holder::Nobody };
        }
    }

    /// The user takes the page. What the agent does there right now ends, unless it waits for just that.
    pub fn take(&mut self, actor: &str) {
        let chat = self.chat(actor);
        if chat.holder == Holder::Agent {
            once_more(&mut chat.voided, Over::Taken);
        }
        chat.may_send.clear();
        chat.holder = Holder::User;
    }

    /// The user gives it back. False: they did not have it.
    pub fn give_back(&mut self, actor: &str) -> bool {
        let chat = self.chat(actor);
        let had_it = chat.holder == Holder::User;
        if had_it {
            chat.holder = if chat.is_at_it { Holder::Agent } else { Holder::Nobody };
        }
        had_it
    }

    // ---- what the user allowed ----

    pub fn has_visited(&self, actor: &str, site: &Site) -> bool {
        self.chats.get(actor).is_some_and(|chat| chat.visited.contains(site))
    }

    pub fn has_touched(&self, actor: &str, site: &Site) -> bool {
        self.chats.get(actor).is_some_and(|chat| chat.touched.contains(site))
    }

    pub fn may_touch(&self, actor: &str, site: &Site) -> bool {
        self.chats.get(actor).is_some_and(|chat| chat.may_touch.contains(site))
    }

    pub fn may_send(&self, actor: &str, document: Document, site: &Site) -> bool {
        self.chats.get(actor).is_some_and(|chat| chat.may_send.contains(&(document, site.clone())))
    }

    pub fn may_open(&self, actor: &str, url: &str) -> bool {
        self.chats.get(actor).is_some_and(|chat| chat.links.contains(url))
    }

    pub fn has_opened(&self, actor: &str, url: &str) -> bool {
        self.chats.get(actor).is_some_and(|chat| chat.opened.contains(url))
    }

    /// On another site than this one.
    pub fn has_read_private(&self, actor: &str, site: &Site) -> bool {
        self.chats.get(actor).is_some_and(|chat| chat.read_private.iter().any(|read| read != site))
    }

    pub fn may_visit_local(&self, actor: &str, port: u16) -> bool {
        self.chats.get(actor).is_some_and(|chat| chat.local.contains(&port))
    }

    pub fn visit(&mut self, actor: &str, site: &Site) {
        self.chat(actor).visited.insert(site.clone());
    }

    pub fn touch(&mut self, actor: &str, site: &Site) {
        self.chat(actor).touched.insert(site.clone());
    }

    /// The rest needs a turn that still runs: the answer to a question may come after its end.
    pub fn allow_touch(&mut self, actor: &str, ticket: Ticket, site: &Site) {
        if self.why_void(actor, ticket).is_none() {
            self.chat(actor).may_touch.insert(site.clone());
        }
    }

    pub fn allow_link(&mut self, actor: &str, ticket: Ticket, url: &str) {
        if self.why_void(actor, ticket).is_none() {
            self.chat(actor).links.insert(url.to_string());
        }
    }

    pub fn note_opened(&mut self, actor: &str, url: &str) {
        self.chat(actor).opened.insert(url.to_string());
    }

    pub fn note_read_private(&mut self, actor: &str, site: Site) {
        self.chat(actor).read_private.insert(site);
    }

    /// The data of the browser is cleared.
    pub fn forget_private(&mut self) {
        self.chats.values_mut().for_each(|chat| chat.read_private.clear());
    }

    pub fn allow_send(&mut self, actor: &str, ticket: Ticket, document: Document, site: &Site) {
        if self.why_void(actor, ticket).is_none() {
            self.chat(actor).may_send.insert((document, site.clone()));
        }
    }

    /// There is a text that no card showed.
    pub fn forget_sends(&mut self, actor: &str) {
        self.chat(actor).may_send.clear();
    }

    pub fn allow_local(&mut self, actor: &str, ticket: Ticket, port: u16) {
        if self.why_void(actor, ticket).is_none() {
            self.chat(actor).local.insert(port);
        }
    }

    // ---- what the user refused and stopped ----

    /// `actor` works for the others of `chain`, which begins with it and ends with the one the user talks to.
    pub fn stands_on(&mut self, actor: &str, chain: Vec<String>) {
        self.chains.insert(actor.to_string(), chain);
    }

    fn chain(&self, actor: &str) -> Vec<String> {
        self.chains.get(actor).filter(|chain| !chain.is_empty()).cloned().unwrap_or_else(|| vec![actor.to_string()])
    }

    /// What the user said no to for `actor`.
    fn nos_of(&self, actor: &str) -> impl Iterator<Item = &What> {
        let chain = self.chain(actor);
        self.refused.iter().filter(move |no| no.who.iter().any(|who| chain.contains(who))).map(|no| &no.what)
    }

    fn say_no(&mut self, who: Vec<String>, what: What) {
        self.nos += 1;
        self.refused.push(No { who, what, at: self.nos });
    }

    /// The agent and the one the user talks to.
    fn ends_of_chain(&self, actor: &str) -> Vec<String> {
        let mut who = self.chain(actor);
        who.drain(1..who.len().saturating_sub(1).max(1));
        who
    }

    pub fn is_stopped(&self, actor: &str) -> bool {
        self.nos_of(actor).any(|what| *what == What::Everything)
    }

    /// The stops and the refusals of the user so far, for [`Self::new_turn`].
    pub fn nos(&self) -> u64 {
        self.nos
    }

    /// The user said no to one act.
    pub fn refuse(&mut self, actor: &str, act: &str) {
        self.say_no(self.ends_of_chain(actor), What::Act(act.to_string()));
    }

    /// The same act is not asked about again, and after some of them nothing is.
    pub fn is_refused(&self, actor: &str, act: &str) -> bool {
        let acts = || self.nos_of(actor).filter_map(|what| if let What::Act(act) = what { Some(act) } else { None });
        acts().any(|refused| refused == act) || acts().count() >= MAX_REFUSED
    }

    /// The user stops what `actor` does: it, the one the user talks to and all that work for that one get nothing before the user
    /// writes to them.
    pub fn stop(&mut self, actor: &str) {
        self.say_no(self.ends_of_chain(actor), What::Everything);
        self.end_stopped();
    }

    /// Only this one and the ones that work for it (the Stop of the chat).
    pub fn stop_chat(&mut self, actor: &str) {
        self.say_no(vec![actor.to_string()], What::Everything);
        self.end_stopped();
    }

    fn end_stopped(&mut self) {
        let all: HashSet<String> = self.chains.keys().chain(self.chats.keys()).cloned().collect();
        for actor in all.iter().filter(|actor| self.is_stopped(actor)).cloned().collect::<Vec<_>>() {
            self.end(&actor, Over::Stopped);
        }
    }

    /// The turn of `actor` is over, or nobody watches it any more. What was refused or stopped stays so.
    pub fn withdraw(&mut self, actor: &str) {
        self.end(actor, Over::Turn);
    }

    fn end(&mut self, actor: &str, why: Over) {
        let chat = self.chat(actor);
        once_more(&mut chat.voided, why);
        chat.may_touch.clear();
        chat.may_send.clear();
        chat.links.clear();
        chat.is_at_it = false;
        // The user keeps what they took: no other turn gets the page before they give it back.
        if chat.holder != Holder::User {
            chat.holder = Holder::Nobody;
        }
    }

    /// Everything ends for everybody.
    pub fn end_all(&mut self, why: Over) {
        once_more(&mut self.all_voided, why);
        for actor in self.chats.keys().cloned().collect::<Vec<_>>() {
            self.end(&actor, why);
        }
    }

    /// The browser of the chat is closed: no site is known in it any more. A stop and a no are.
    pub fn forget_sites(&mut self, actor: &str) {
        let chat = self.chat(actor);
        chat.visited.clear();
        chat.touched.clear();
        chat.opened.clear();
        chat.local.clear();
        chat.may_touch.clear();
        chat.may_send.clear();
        chat.holder = if chat.is_at_it { Holder::Agent } else { Holder::Nobody };
    }

    /// The user closes it.
    pub fn close(&mut self, actor: &str) {
        self.end(actor, Over::Turn);
        self.forget_sites(actor);
    }

    /// The chat is gone for good.
    pub fn forget(&mut self, actor: &str) {
        self.close(actor);
        self.chat(actor).read_private.clear();
        self.new_turn(actor, self.nos);
        self.chains.remove(actor);
    }

    /// A message of the user began a turn: what was refused or stopped may be asked for again. `written_at`: [`Self::nos`] when
    /// they wrote it. What they said after that stays, also what they said to the ones `actor` works for. To write to a helper
    /// lifts it for this one alone, and to write to the one it works for lifts it for all.
    pub fn new_turn(&mut self, actor: &str, written_at: u64) {
        let chain = self.chain(actor);
        // It has the turn of the user itself now.
        self.chains.remove(actor);
        self.refused.retain_mut(|no| {
            if no.at > written_at {
                // From here on nothing else says that it is for this one too.
                if no.who.iter().any(|who| chain.contains(who)) && !no.who.iter().any(|who| who == actor) {
                    no.who.insert(0, actor.to_string());
                }
                return true;
            }
            let is_whole = no.who.last().is_none_or(|root| root == actor);
            no.who.retain(|who| who != actor);
            !is_whole && !no.who.is_empty()
        });
    }
}

#[cfg(test)]
mod tests {
    use url::Url;

    use super::*;

    const A: &str = "thread:a";
    const B: &str = "thread:b";
    const DOC: Document = Document { tab: 1, number: 1 };

    fn site(name: &str) -> Site {
        Site::of(&Url::parse(&format!("https://{name}.test")).unwrap()).unwrap()
    }

    #[test]
    fn one_has_the_page_at_a_time() {
        let mut session = Session::default();
        assert_eq!(session.holder(A), Holder::Nobody);
        assert!(session.begin(A));
        assert_eq!((session.holder(A), session.holder(B)), (Holder::Agent, Holder::Nobody));
        let ticket = session.ticket(A);
        session.take(A);
        assert_eq!((session.holder(A), session.why_void(A, ticket)), (Holder::User, Some(Over::Taken)));
        // Another call does not take it back.
        assert!(!session.begin(A));
        assert_eq!(session.holder(A), Holder::User);
        assert!(session.give_back(A));
        assert_eq!(session.holder(A), Holder::Agent);
        assert!(!session.give_back(A));

        // Whoever asked for it waits, and its call goes on.
        session.ask_to_take(A, Reason::SignIn);
        let ticket = session.ticket(A);
        session.take(A);
        assert!(session.give_back(A));
        assert_eq!((session.holder(A), session.why_void(A, ticket)), (Holder::Agent, None));
        session.take(A);
        session.ask_to_take(A, Reason::Code);
        assert_eq!(session.holder(A), Holder::User);
        session.give_back(A);
        session.ask_to_take(A, Reason::Code);
        session.end_asking(A);
        assert_eq!(session.holder(A), Holder::Agent);
    }

    #[test]
    fn the_end_of_a_turn_leaves_the_page_to_the_user_and_the_next_one_waits_for_it() {
        let mut session = Session::default();
        session.begin(A);
        session.withdraw(A);
        assert_eq!(session.holder(A), Holder::Nobody);
        session.begin(A);
        session.take(A);
        session.withdraw(A);
        assert_eq!(session.holder(A), Holder::User);
        // Nobody would do anything with it.
        assert!(session.give_back(A));
        assert_eq!(session.holder(A), Holder::Nobody);
        session.take(A);
        assert!(!session.begin(A));
        assert!(session.give_back(A));
        assert_eq!(session.holder(A), Holder::Agent);
    }

    #[test]
    fn a_consent_of_a_turn_goes_with_it_and_one_that_comes_later_is_none() {
        for end in [Session::withdraw, Session::stop, Session::stop_chat, Session::close, |session: &mut Session, _: &str| {
            session.end_all(Over::Off)
        }] {
            let mut session = Session::default();
            let (ticket, shop) = (session.ticket(A), site("shop"));
            session.allow_touch(A, ticket, &shop);
            session.allow_send(A, ticket, DOC, &shop);
            assert!(session.may_touch(A, &shop) && session.may_send(A, DOC, &shop));
            end(&mut session, A);
            assert!(session.why_void(A, ticket).is_some());
            assert!(!session.may_touch(A, &shop) && !session.may_send(A, DOC, &shop));
            // The answer to a question that the turn left behind.
            session.allow_touch(A, ticket, &shop);
            session.allow_send(A, ticket, DOC, &shop);
            session.allow_local(A, ticket, 3000);
            assert!(!session.may_touch(A, &shop) && !session.may_send(A, DOC, &shop) && !session.may_visit_local(A, 3000));
        }
    }

    #[test]
    fn a_consent_is_for_one_chat_one_site_and_one_document() {
        let mut session = Session::default();
        let (ticket, shop) = (session.ticket(A), site("shop"));
        session.visit(A, &shop);
        session.touch(A, &shop);
        session.allow_touch(A, ticket, &shop);
        session.allow_send(A, ticket, DOC, &shop);
        session.allow_local(A, ticket, 3000);
        for (actor, site) in [(B, &shop), (A, &site("evil"))] {
            assert!(!session.has_visited(actor, site) && !session.has_touched(actor, site), "{actor}");
            assert!(!session.may_touch(actor, site) && !session.may_send(actor, DOC, site), "{actor}");
        }
        for other in [Document { number: 2, ..DOC }, Document { tab: 2, ..DOC }] {
            assert!(!session.may_send(A, other, &shop));
        }
        assert!(session.may_visit_local(A, 3000) && !session.may_visit_local(A, 3001) && !session.may_visit_local(B, 3000));
        // The site stays known in the chat, and nothing of it once the browser is closed.
        session.withdraw(A);
        assert!(session.has_visited(A, &shop) && session.may_visit_local(A, 3000));
        session.close(A);
        assert!(!session.has_visited(A, &shop) && !session.has_touched(A, &shop) && !session.may_visit_local(A, 3000));
    }

    #[test]
    fn what_the_user_did_on_the_page_goes_out_with_no_older_yes() {
        let mut session = Session::default();
        let ticket = session.ticket(A);
        session.begin(A);
        session.allow_send(A, ticket, DOC, &site("shop"));
        session.take(A);
        session.give_back(A);
        assert!(!session.may_send(A, DOC, &site("shop")));
    }

    #[test]
    fn a_stop_holds_until_the_user_writes_after_it() {
        let mut session = Session::default();
        let written_before = session.nos();
        session.stop(A);
        assert!(session.is_stopped(A) && !session.is_stopped(B));
        // A new turn of a message from before the stop.
        session.new_turn(A, written_before);
        assert!(session.is_stopped(A));
        session.new_turn(A, session.nos());
        assert!(!session.is_stopped(A));
        // Closing the browser is no word of the user to the agent.
        session.stop(A);
        session.close(A);
        assert!(session.is_stopped(A));
        session.forget(A);
        assert!(!session.is_stopped(A));
    }

    #[test]
    fn who_works_for_a_stopped_agent_is_stopped_too() {
        let mut session = Session::default();
        session.stands_on("thread:helper", vec!["thread:helper".into(), A.into()]);
        let ticket = session.ticket("thread:helper");
        session.stop_chat(A);
        assert!(session.is_stopped("thread:helper"));
        assert_eq!(session.why_void("thread:helper", ticket), Some(Over::Stopped));
        session.new_turn(A, session.nos());
        assert!(!session.is_stopped("thread:helper"));
        // The helper alone.
        session.stop_chat("thread:helper");
        assert!(!session.is_stopped(A));
        // With the button of its browser the work it is for.
        session.stop("thread:helper");
        assert!(session.is_stopped(A));
    }

    #[test]
    fn a_refused_act_is_not_asked_again_and_three_are_enough() {
        let mut session = Session::default();
        session.stands_on("thread:helper", vec!["thread:helper".into(), A.into()]);
        session.refuse(A, "send shop");
        assert!(session.is_refused(A, "send shop") && session.is_refused("thread:helper", "send shop"));
        assert!(!session.is_refused(A, "send other") && !session.is_refused(B, "send shop"));
        session.withdraw(A);
        assert!(session.is_refused(A, "send shop"));
        session.refuse(A, "2");
        session.refuse(A, "3");
        assert!(session.is_refused(A, "anything"));
        session.new_turn(A, session.nos());
        assert!(!session.is_refused(A, "send shop"));
    }
}
