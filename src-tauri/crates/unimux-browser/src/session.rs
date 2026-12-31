//! Who has the page of a chat: one at a time.

use crate::action::Reason;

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
}
