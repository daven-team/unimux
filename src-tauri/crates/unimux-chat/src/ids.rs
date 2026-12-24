//! Chat ids (contract 5.1). All of them are plain strings on the wire (`#[serde(transparent)]`).
use std::fmt;

use serde::{Deserialize, Serialize};

/// A thread: uuid v4, lowercase, hyphenated.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct ThreadId(pub String);

/// A turn of a thread: `<threadId>:<seq>`, `seq` a decimal u32 from 1.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct TurnId(pub String);

/// An item of a turn: the provider's own id when it has one, else `<turnId>:<n>` (`<turnId>:0` is the user message).
/// Adapters may hand out `local:<key>` ids that the thread actor rewrites.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct ItemId(pub String);

/// An approval request: uuid v4.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct RequestId(pub String);

/// A picture or a file of a chat: uuid v4.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct MediaId(pub String);

const LOCAL_PREFIX: &str = "local:";

fn new_uuid() -> String {
    uuid::Uuid::new_v4().hyphenated().to_string().to_ascii_lowercase()
}

impl ThreadId {
    #[allow(clippy::new_without_default)]
    pub fn new() -> ThreadId {
        ThreadId(new_uuid())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TurnId {
    pub fn of(thread: &ThreadId, seq: u32) -> TurnId {
        TurnId(format!("{}:{seq}", thread.0))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl ItemId {
    pub fn of(turn: &TurnId, n: u32) -> ItemId {
        ItemId(format!("{}:{n}", turn.0))
    }

    /// An adapter-local id (`local:<key>`) the thread actor still has to rewrite to `<turnId>:<n>`.
    pub fn is_local(&self) -> bool {
        self.0.starts_with(LOCAL_PREFIX)
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl RequestId {
    #[allow(clippy::new_without_default)]
    pub fn new() -> RequestId {
        RequestId(new_uuid())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl MediaId {
    #[allow(clippy::new_without_default)]
    pub fn new() -> MediaId {
        MediaId(new_uuid())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// Whether `text` is a uuid as this app writes them (lowercase, with hyphens): it can stand in a file name.
pub(crate) fn is_uuid(text: &str) -> bool {
    uuid::Uuid::parse_str(text).is_ok_and(|uuid| uuid.hyphenated().to_string() == text)
}

macro_rules! display_as_str {
    ($($t:ty),*) => {$(
        impl fmt::Display for $t {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(&self.0)
            }
        }
    )*};
}
display_as_str!(ThreadId, TurnId, ItemId, RequestId, MediaId);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_follow_the_contract_formats() {
        let t = ThreadId::new();
        assert!(uuid::Uuid::parse_str(&t.0).is_ok());
        assert_eq!(t.0, t.0.to_lowercase());
        let turn = TurnId::of(&t, 3);
        assert_eq!(turn.0, format!("{}:3", t.0));
        assert_eq!(ItemId::of(&turn, 0).0, format!("{}:3:0", t.0));
        assert!(ItemId("local:abc".into()).is_local());
    }

    #[test]
    fn request_ids_are_lowercase_v4_uuids() {
        let r = RequestId::new();
        let parsed = uuid::Uuid::parse_str(&r.0).unwrap();
        assert_eq!(parsed.get_version_num(), 4);
        assert_eq!(r.0.len(), 36);
        assert!(!ItemId::of(&TurnId::of(&ThreadId::new(), 1), 1).is_local());
    }
}
