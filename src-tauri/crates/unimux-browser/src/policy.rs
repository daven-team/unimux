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
    Visit,
    /// A click, a text, a key or a choice. `submits`: a button that sends a form, or Enter in one.
    Touch {
        field: Field,
        submits: bool,
    },
    /// The page sends something by itself, with another method than GET, HEAD and OPTIONS.
    Send,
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
    /// The user typed something on this site at some time, or nobody can tell.
    pub is_signed_in: bool,
    /// The agent typed something in this document.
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
    /// The user said yes to what this document sends.
    pub may_send: bool,
    /// The user allowed this address of this computer, until the chat closes.
    pub may_visit_local: bool,
}

/// Why the user is asked: one kind of question each.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Rule {
    /// S: a site for the first time in this chat.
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

/// The rules. Until they are written down here nothing is allowed.
pub fn need(_act: &Act, _page: &PageFacts, _chat: &ChatFacts) -> Need {
    Need::Never("The browser of unimux is not ready.")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_is_allowed_before_the_rules_are_there() {
        let page = PageFacts { site: None, is_signed_in: false, has_typed: false };
        let chat = ChatFacts {
            level: Level::Full,
            has_visited: true,
            has_touched: true,
            may_touch: true,
            may_send: true,
            may_visit_local: true,
        };
        for act in
            [Act::Look, Act::Visit, Act::Touch { field: Field::None, submits: false }, Act::Send, Act::Upload, Act::Download]
        {
            assert!(matches!(need(&act, &page, &chat), Need::Never(_)), "{act:?}");
        }
    }
}
