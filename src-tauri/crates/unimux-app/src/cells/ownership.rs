//! Who holds which provider session (contract 4.10): one conversation runs in one terminal cell or in one chat thread, never
//! in both. The chat service claims through [`SessionClaims`]; plan 06 claims for the cells.

use std::collections::HashMap;

use parking_lot::Mutex;
use unimux_chat::{SessionClaims, SessionOwner};

/// The owners of the provider sessions that run in this app (`AppContext::ownership`), by session id.
#[derive(Debug, Default)]
pub struct SessionOwnership {
    owners: Mutex<HashMap<String, SessionOwner>>,
}

impl SessionOwnership {
    /// The cell or thread that holds `session_id`.
    #[cfg_attr(not(test), allow(dead_code, reason = "plan 06: the hand-over between a cell and a thread"))]
    pub fn owner_of(&self, session_id: &str) -> Option<SessionOwner> {
        self.owners.lock().get(session_id).cloned()
    }
}

impl SessionClaims for SessionOwnership {
    fn claim(&self, session_id: &str, owner: SessionOwner) -> Result<(), SessionOwner> {
        let mut owners = self.owners.lock();
        match owners.get(session_id) {
            Some(holder) if *holder != owner => Err(holder.clone()),
            _ => {
                owners.insert(session_id.to_string(), owner);
                Ok(())
            }
        }
    }

    fn release(&self, session_id: &str, owner: &SessionOwner) {
        let mut owners = self.owners.lock();
        if owners.get(session_id) == Some(owner) {
            owners.remove(session_id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ownership_refuses_a_second_owner() {
        let o = SessionOwnership::default();
        o.claim("s1", SessionOwner::Cell("c1".into())).unwrap();
        assert_eq!(o.claim("s1", SessionOwner::Thread("t1".into())), Err(SessionOwner::Cell("c1".into())));
        // The holder may claim again (a resumed session).
        assert_eq!(o.claim("s1", SessionOwner::Cell("c1".into())), Ok(()));
        o.release("s1", &SessionOwner::Thread("t1".into()));
        assert_eq!(o.owner_of("s1"), Some(SessionOwner::Cell("c1".into())));
        o.release("s1", &SessionOwner::Cell("c1".into()));
        assert_eq!(o.owner_of("s1"), None);
        assert!(o.claim("s1", SessionOwner::Thread("t1".into())).is_ok());
    }
}
