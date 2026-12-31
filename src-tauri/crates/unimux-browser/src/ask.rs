//! How the user is asked. The words and the cards are the app's; here is what a question has to say.

use futures::future::BoxFuture;

use crate::policy::Rule;
use crate::site::Site;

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
    pub site: Site,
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
    /// It does not hold everything that the act does. Then nobody is asked and nothing is done
    /// ([`crate::BrowserError::TooLong`]).
    pub is_cut: bool,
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
