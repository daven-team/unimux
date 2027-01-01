//! Why something was not done, in the words the agent reads.

use crate::limits::MAX_ASKED;
use crate::step::Step;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BrowserError {
    /// Switched off in the settings, or in this build.
    Off,
    WindowsOnly,
    /// A terminal cell asks.
    ChatsOnly,
    /// Nobody watches: a routine, a workflow, or an agent that works for one.
    Unattended,
    /// No turn of the user runs, or it is over.
    NoTurn,
    /// The user stopped the browser and did not write since.
    Stopped,
    /// The user has the page, and kept it longer than a call waits.
    UserHasPage,
    /// The user said no.
    Refused,
    /// Nobody answered the question.
    NoAnswer,
    /// The question would not be shown whole.
    TooLong,
    /// The page was another one after each yes.
    Changed,
    /// No page may have this address, or none that an agent opens.
    NotAllowed(String),
    /// A field for a password, a code or a card.
    HandOver,
    NotResponding,
    ElementGone,
    NoTab,
    TooManyTabs,
    /// The way out of the browser does not answer, so it does not open.
    NoGate,
    /// The call says something wrong.
    Wrong(String),
    /// The call was withdrawn.
    Cancelled,
    /// The step went out and nobody knows whether it happened. With what went wrong after it.
    MayHaveHappened(Box<Step>, Box<BrowserError>),
    Failed,
}

impl BrowserError {
    pub fn for_agent(&self) -> String {
        match self {
            Self::Off => "The browser of unimux is off for agents. Only the user can switch it on: Settings > App behaviour > Agents may use the browser in unimux. Tell them so, in the language they write in.".into(),
            Self::WindowsOnly => "The browser of unimux works on Windows only.".into(),
            Self::ChatsOnly => "Only chats have the browser of unimux, not terminals.".into(),
            Self::Unattended => "Nobody watches this run, so it has no browser. Nothing was done.".into(),
            Self::NoTurn => "Nothing was done: the browser is used only in a turn that the user began. Ask the user to write to you here.".into(),
            Self::Stopped => "The user stopped the browser. Nothing was done. Do not try again before the user writes to you.".into(),
            Self::UserHasPage => "The user still has the page. Nothing was done.".into(),
            Self::Refused => "The user refused. Nothing was done. Do not ask again for the same.".into(),
            Self::NoAnswer => "The user did not answer, so nothing was done.".into(),
            Self::TooLong => "Nothing was done: the question for the user cannot be shown whole, and nobody agrees to what they cannot read. Everything counts that you typed in this chat on a site that is still open. Use handOver, type a shorter text, or close the tabs of that site.".into(),
            Self::Changed => format!("Nothing was done: the page changed each time while the user was asked ({MAX_ASKED} times)."),
            Self::NotAllowed(address) => format!("This address is not allowed: {address}"),
            Self::HandOver => "This is a field for a password, a code or a card. Only the user fills it in: use handOver.".into(),
            Self::NotResponding => "The page does not answer.".into(),
            Self::ElementGone => "That element is not there any more. Look again.".into(),
            Self::NoTab => "This chat has no such tab. Use open, or tabs.".into(),
            Self::TooManyTabs => "This chat has as many tabs as it may have. Close one first.".into(),
            Self::NoGate => "The browser does not open: other software or a policy of this computer changes where it connects. Tell the user.".into(),
            Self::Wrong(why) => why.clone(),
            Self::Cancelled => "The call was cancelled. Nothing was done.".into(),
            Self::MayHaveHappened(_, why) => {
                let after = match &**why {
                    // The words of these say that nothing was done, and that is about what came later.
                    Self::Refused => " The user refused what the page wanted next. Do not ask again for the same.".into(),
                    Self::NoAnswer => " The user did not answer what the page wanted next.".into(),
                    Self::Wrong(why) => format!(" After that: {why}"),
                    _ => String::new(),
                };
                format!("This was sent, and nobody knows whether it happened. Look at the page before you do anything else.{after}")
            }
            Self::Failed => "The browser could not do this.".into(),
        }
    }
}
