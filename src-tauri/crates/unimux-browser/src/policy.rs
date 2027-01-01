//! What needs the user, and what never happens: pure, so the whole table of the rules is a test.

use crate::site::Site;

/// The level of the chat.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Level {
    Ask,
    Auto,
    Full,
}

/// The kind of a field, by what the page says of it now or ever said in this document.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Field {
    #[default]
    None,
    Plain,
    /// A password, a code sent once, or a card.
    Secret,
}

/// What is about to happen.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Act {
    /// Nothing changes: a look, a picture, a wait, a scroll, the list of the tabs, a closed tab, the page handed to the user.
    Look,
    /// The main frame goes to another address: opened, a link, a redirect, back and forward. The page of the facts is the new one.
    /// `opens`: by an address that the agent wrote. What it read elsewhere may be in it, and it may be one that does something.
    Visit {
        opens: bool,
    },
    /// A click, a text, a key or a choice. `submits`: a button that sends a form, or Enter in one.
    Touch {
        field: Field,
        submits: bool,
    },
    /// The page sends something by itself, with another method than GET, HEAD and OPTIONS. `is_form`: as a form, the way a button
    /// that sends does it. The page of the facts is where it goes.
    Send {
        is_form: bool,
    },
    Upload,
    Download,
    /// A file that was fetched is opened, or a script is run in the page.
    Run,
}

/// The page it is about.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PageFacts {
    /// `None`: an empty page.
    pub site: Option<Site>,
    /// It is one of this computer.
    pub is_local: bool,
    /// The user typed something on this site at some time, or nobody can tell.
    pub is_signed_in: bool,
    /// The agent typed something that a page of the chat may have.
    pub has_typed: bool,
}

/// What the chat has of the user already, in this turn unless it says something else.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChatFacts {
    pub level: Level,
    /// The site was open in this chat before, in any turn.
    pub has_visited: bool,
    /// The agent clicked or typed on this site before, in any turn, or was allowed to.
    pub has_touched: bool,
    /// The user said yes to the end of the turn for this site ([`Rule::SignedIn`]).
    pub may_touch: bool,
    /// The user said yes to what this document sends there.
    pub may_send: bool,
    /// The user allowed this address of this computer, until the chat closes.
    pub may_visit_local: bool,
    /// The user agreed to click a link with this very address.
    pub may_open: bool,
    /// This very address was opened in this chat before.
    pub has_opened: bool,
    /// The agent read a page of another site where the user may be signed in, in any turn: an address can carry that away.
    pub has_read_private: bool,
}

/// Why the user is asked: one kind of question each.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Rule {
    /// S: a site for the first time in this chat, and an address of the agent where or after the user may be signed in.
    Visit,
    /// A: the first click or text on a site in this chat.
    Touch,
    /// I: every click, text, key and choice where the user may be signed in. The only one with "until the end of this turn".
    SignedIn,
    /// E1: a form is sent.
    Submit,
    /// E2: the page sends something after the agent typed there.
    Send,
    /// L: a page of this computer.
    Local,
    /// U
    Upload,
    /// D
    Download,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Need {
    Free,
    Ask(Rule),
    /// Whatever the user would say, with the reason for the agent.
    Never(&'static str),
    /// Only the user does this.
    HandOver,
}

/// Whatever the user would say.
const NO_RUN: &str = "Scripts are not run in a page, and files from the web are not opened.";
const NO_PAGE: &str = "There is no page in this tab. Use open.";

/// The rules, a row of the table for each: what is not named here does not happen without the user.
pub fn need(act: &Act, page: &PageFacts, chat: &ChatFacts) -> Need {
    let ask_unless = |is_allowed: bool, rule| if is_allowed { Need::Free } else { Need::Ask(rule) };
    match act {
        Act::Look => Need::Free,
        Act::Run => Need::Never(NO_RUN),
        _ if page.site.is_none() => Need::Never(NO_PAGE),
        Act::Visit { opens: true } if chat.has_read_private && !(chat.has_opened || chat.may_open) => {
            Need::Ask(if page.is_local { Rule::Local } else { Rule::Visit })
        }
        Act::Visit { .. } if page.is_local => ask_unless(chat.may_visit_local, Rule::Local),
        Act::Visit { opens: true } if page.is_signed_in => ask_unless(chat.may_touch || chat.may_open, Rule::Visit),
        Act::Visit { .. } => {
            let is_strange = chat.level == Level::Ask || page.is_signed_in;
            ask_unless(chat.has_visited || !is_strange, Rule::Visit)
        }
        Act::Touch { field: Field::Secret, .. } => Need::HandOver,
        Act::Touch { submits: true, .. } => Need::Ask(Rule::Submit),
        Act::Touch { .. } if page.is_signed_in => ask_unless(chat.may_touch, Rule::SignedIn),
        Act::Touch { .. } => ask_unless(chat.has_touched || chat.level != Level::Ask, Rule::Touch),
        Act::Send { is_form } => ask_unless(chat.may_send || !is_form && !page.has_typed, Rule::Send),
        Act::Upload => Need::Ask(Rule::Upload),
        Act::Download => Need::Ask(Rule::Download),
    }
}

#[cfg(test)]
mod tests {
    use url::Url;

    use super::*;

    const LEVELS: [Level; 3] = [Level::Ask, Level::Auto, Level::Full];
    const TOUCH: Act = Act::Touch { field: Field::None, submits: false };

    fn page() -> PageFacts {
        let site = Site::of(&Url::parse("https://shop.test/").unwrap());
        PageFacts { site, is_local: false, is_signed_in: false, has_typed: false }
    }

    fn chat(level: Level) -> ChatFacts {
        let no = false;
        ChatFacts {
            level,
            has_visited: no,
            has_touched: no,
            may_touch: no,
            may_send: no,
            may_visit_local: no,
            may_open: no,
            has_opened: no,
            has_read_private: no,
        }
    }

    /// Everything the user can have said already.
    fn trusted(level: Level) -> ChatFacts {
        ChatFacts {
            level,
            has_visited: true,
            has_touched: true,
            may_touch: true,
            may_send: true,
            may_visit_local: true,
            may_open: true,
            has_opened: true,
            has_read_private: false,
        }
    }

    fn signed_in() -> PageFacts {
        PageFacts { is_signed_in: true, ..page() }
    }

    #[test]
    fn a_look_is_free_everywhere() {
        for level in LEVELS {
            assert_eq!(need(&Act::Look, &signed_in(), &chat(level)), Need::Free);
            assert_eq!(need(&Act::Look, &PageFacts { site: None, ..page() }, &chat(level)), Need::Free);
        }
    }

    /// Rule S.
    #[test]
    fn the_first_visit_of_a_site_asks_or_only_of_one_with_a_sign_in() {
        let visit = |page: &PageFacts, chat: &ChatFacts| need(&Act::Visit { opens: false }, page, chat);
        assert_eq!(visit(&page(), &chat(Level::Ask)), Need::Ask(Rule::Visit));
        for level in [Level::Auto, Level::Full] {
            assert_eq!(visit(&page(), &chat(level)), Need::Free);
        }
        for level in LEVELS {
            assert_eq!(visit(&signed_in(), &chat(level)), Need::Ask(Rule::Visit));
            assert_eq!(visit(&signed_in(), &ChatFacts { has_visited: true, ..chat(level) }), Need::Free);
            // What was allowed for something else is no visit.
            assert_eq!(visit(&signed_in(), &ChatFacts { has_visited: false, ..trusted(level) }), Need::Ask(Rule::Visit));
        }
    }

    /// Rule A.
    #[test]
    fn the_first_touch_of_a_site_asks_only_a_chat_that_asks() {
        for field in [Field::None, Field::Plain] {
            let touch = Act::Touch { field, submits: false };
            assert_eq!(need(&touch, &page(), &chat(Level::Ask)), Need::Ask(Rule::Touch));
            assert_eq!(need(&touch, &page(), &ChatFacts { has_visited: true, ..chat(Level::Ask) }), Need::Ask(Rule::Touch));
            assert_eq!(need(&touch, &page(), &ChatFacts { has_touched: true, ..chat(Level::Ask) }), Need::Free);
            for level in [Level::Auto, Level::Full] {
                assert_eq!(need(&touch, &page(), &chat(level)), Need::Free);
            }
        }
    }

    /// Rule I.
    #[test]
    fn where_the_user_is_signed_in_every_touch_asks_at_every_level() {
        for level in LEVELS {
            assert_eq!(need(&TOUCH, &signed_in(), &chat(level)), Need::Ask(Rule::SignedIn));
            let touched = ChatFacts { may_touch: false, ..trusted(level) };
            assert_eq!(need(&TOUCH, &signed_in(), &touched), Need::Ask(Rule::SignedIn));
            assert_eq!(need(&TOUCH, &signed_in(), &ChatFacts { may_touch: true, ..chat(level) }), Need::Free);
        }
    }

    /// Rule E1.
    #[test]
    fn a_form_asks_each_time_whatever_was_allowed() {
        for level in LEVELS {
            for page in [page(), signed_in()] {
                for field in [Field::None, Field::Plain] {
                    assert_eq!(need(&Act::Touch { field, submits: true }, &page, &trusted(level)), Need::Ask(Rule::Submit));
                }
            }
        }
    }

    /// Rule E2.
    #[test]
    fn what_a_page_sends_after_the_agent_typed_asks_once() {
        for level in LEVELS {
            let (script, form) = (Act::Send { is_form: false }, Act::Send { is_form: true });
            let typed = PageFacts { has_typed: true, ..page() };
            assert_eq!(need(&script, &typed, &ChatFacts { may_send: false, ..trusted(level) }), Need::Ask(Rule::Send));
            assert_eq!(need(&script, &typed, &ChatFacts { may_send: true, ..chat(level) }), Need::Free);
            assert_eq!(need(&script, &page(), &chat(level)), Need::Free);
            // A form always, also one that nobody typed in.
            assert_eq!(need(&form, &page(), &chat(level)), Need::Ask(Rule::Send));
            assert_eq!(need(&form, &typed, &ChatFacts { may_send: true, ..chat(level) }), Need::Free);
        }
    }

    /// Rule L.
    #[test]
    fn a_page_of_this_computer_asks_at_every_level() {
        let local = PageFacts { is_local: true, ..page() };
        for level in LEVELS {
            assert_eq!(
                need(&Act::Visit { opens: false }, &local, &ChatFacts { may_visit_local: false, ..trusted(level) }),
                Need::Ask(Rule::Local)
            );
            assert_eq!(
                need(&Act::Visit { opens: false }, &local, &ChatFacts { may_visit_local: true, ..chat(level) }),
                Need::Free
            );
        }
    }

    /// Rules U and D.
    #[test]
    fn a_file_asks_each_time_in_both_directions() {
        for level in LEVELS {
            assert_eq!(need(&Act::Upload, &page(), &trusted(level)), Need::Ask(Rule::Upload));
            assert_eq!(need(&Act::Download, &page(), &trusted(level)), Need::Ask(Rule::Download));
        }
    }

    /// Rule N.
    #[test]
    fn a_secret_is_for_the_user_and_nothing_is_run_whatever_was_allowed() {
        for level in LEVELS {
            for submits in [false, true] {
                let secret = Act::Touch { field: Field::Secret, submits };
                assert_eq!(need(&secret, &page(), &trusted(level)), Need::HandOver);
            }
            assert_eq!(need(&Act::Run, &page(), &trusted(level)), Need::Never(NO_RUN));
        }
    }

    #[test]
    fn nothing_but_a_look_happens_to_a_page_without_a_site() {
        let empty = PageFacts { site: None, ..page() };
        for act in [
            Act::Visit { opens: true },
            Act::Visit { opens: false },
            TOUCH,
            Act::Send { is_form: true },
            Act::Send { is_form: false },
            Act::Upload,
            Act::Download,
        ] {
            assert_eq!(need(&act, &empty, &trusted(Level::Full)), Need::Never(NO_PAGE), "{act:?}");
        }
    }

    #[test]
    fn an_address_of_the_agent_is_asked_about_where_the_user_is_signed_in_and_after_a_look_at_such_a_page() {
        let opens = |page: &PageFacts, chat: &ChatFacts| need(&Act::Visit { opens: true }, page, chat);
        for level in LEVELS {
            let known = ChatFacts { has_visited: true, has_touched: true, ..chat(level) };
            // The page goes there by itself, back and forward.
            assert_eq!(need(&Act::Visit { opens: false }, &signed_in(), &known), Need::Free);
            assert_eq!(opens(&signed_in(), &known), Need::Ask(Rule::Visit));
            for allowed in [ChatFacts { may_touch: true, ..known }, ChatFacts { may_open: true, ..known }] {
                assert_eq!(opens(&signed_in(), &allowed), Need::Free);
            }
            // After that every address of another site asks, also where the chat was before: all but the very same one.
            let local = PageFacts { is_local: true, ..page() };
            for chat in [chat(level), ChatFacts { may_visit_local: true, may_touch: true, ..known }] {
                let read = ChatFacts { has_read_private: true, ..chat };
                for (page, rule) in [(page(), Rule::Visit), (signed_in(), Rule::Visit), (local.clone(), Rule::Local)] {
                    assert_eq!(opens(&page, &read), Need::Ask(rule));
                }
            }
            let read = ChatFacts { has_read_private: true, ..known };
            assert_eq!(need(&Act::Visit { opens: false }, &page(), &read), Need::Free);
            for same in [ChatFacts { has_opened: true, ..read }, ChatFacts { may_open: true, ..read }] {
                assert_eq!(opens(&page(), &same), Need::Free);
            }
            // The same address is no yes of its own.
            assert_eq!(opens(&signed_in(), &ChatFacts { has_opened: true, ..read }), Need::Ask(Rule::Visit));
            assert_eq!(opens(&local, &ChatFacts { has_opened: true, ..read }), Need::Ask(Rule::Local));
            assert_eq!(opens(&page(), &known), Need::Free);
        }
        assert_eq!(opens(&page(), &chat(Level::Full)), Need::Free);
    }
}
