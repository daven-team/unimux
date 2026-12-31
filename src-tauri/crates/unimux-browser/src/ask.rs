//! How the user is asked. The words and the cards are the app's; here is what a question has to say.

use futures::future::BoxFuture;

use crate::action::Key;
use crate::policy::Rule;
use crate::site::Site;
use crate::step::StepKind;

/// The agent of a chat.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Actor {
    /// `thread:<id>`. Consents belong to it.
    pub id: String,
    pub name: String,
    /// Somebody can answer and watch. False for routines, workflows and whoever works for one: they have no browser.
    pub attended: bool,
}

/// One act that needs a yes. Whatever a page says in it are the words of a stranger.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Question {
    pub rule: Rule,
    /// Where it happens; of what is sent where it goes, and of a file where it comes from.
    pub site: Site,
    /// The site of the page in front, when that is another one.
    pub page: Option<Site>,
    /// The other sites that the page sends to with the same yes ([`Rule::Send`]).
    pub also: Vec<Site>,
    /// What the agent does there.
    pub kind: StepKind,
    pub key: Option<Key>,
    /// The yes is for clicking and typing there too ([`Rule::Visit`] of an address that the agent opens).
    pub may_touch: bool,
    /// The whole address, for a visit.
    pub address: Option<String>,
    /// The shown name of the element.
    pub element: Option<String>,
    /// The site is opened or used where the user may be signed in.
    pub is_signed_in: bool,
    /// What the agent typed in this document and what goes out with the yes, whole: the field and the text.
    pub typed: Vec<(String, String)>,
    /// The files, with their size when it is known.
    pub files: Vec<(String, Option<u64>)>,
    /// Passwords or keys may be in one of them ([`crate::files::may_hold_secrets`]).
    pub has_secrets: bool,
    /// It does not hold everything that the act does. Then nobody is asked and nothing is done
    /// ([`crate::BrowserError::TooLong`]).
    pub is_cut: bool,
}

impl Question {
    pub fn new(rule: Rule, site: Site, kind: StepKind) -> Self {
        Self {
            rule,
            site,
            page: None,
            also: Vec::new(),
            kind,
            key: None,
            may_touch: false,
            address: None,
            element: None,
            is_signed_in: false,
            typed: Vec::new(),
            files: Vec::new(),
            has_secrets: false,
            is_cut: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Said {
    Yes,
    /// Yes to all of the same on this site in this turn. Only [`Rule::SignedIn`] has it.
    YesForTurn,
    No,
    /// Nobody answered in time.
    Nothing,
}

/// The question is withdrawn when the future is dropped.
pub trait Ask: Send + Sync {
    fn ask<'a>(&'a self, actor: &'a Actor, question: Question) -> BoxFuture<'a, Said>;
}
