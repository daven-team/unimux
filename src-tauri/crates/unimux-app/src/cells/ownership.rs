//! Who holds which provider session (contract 4.10): one conversation runs in one terminal cell or in one chat thread, never
//! in both. The chat service claims through [`SessionClaims`], a cell when it resumes a conversation (`cell:spawn`); a cell
//! lets go once its agent or its terminal ended ([`wire`]). Several cells may resume one conversation (as in 1.2.8): they
//! hold it together, and a thread can have it once the last of them let go.

use std::collections::HashMap;
use std::sync::Arc;

use parking_lot::Mutex;
use unimux_chat::{SessionClaims, SessionOwner};

use crate::commands::pty::CellEvent;
use crate::context::AppContext;

/// The owners of the provider sessions that run in this app (`AppContext::ownership`), by session id: one thread, or every
/// cell that resumed the session. No list is empty.
#[derive(Debug, Default)]
pub struct SessionOwnership {
    owners: Mutex<HashMap<String, Vec<SessionOwner>>>,
}

impl SessionOwnership {
    /// The thread or the first cell that holds `session_id`.
    #[cfg(test)]
    pub fn owner_of(&self, session_id: &str) -> Option<SessionOwner> {
        self.owners.lock().get(session_id).and_then(|holders| holders.first().cloned())
    }

    /// Whether a cell holds `session_id`.
    pub fn is_of_a_cell(&self, session_id: &str) -> bool {
        self.owners.lock().get(session_id).is_some_and(|all| all.iter().any(|holder| matches!(holder, SessionOwner::Cell(_))))
    }

    /// Drops every claim of the cell.
    pub fn release_cell(&self, cell_id: &str) {
        self.owners.lock().retain(|_, holders| {
            holders.retain(|holder| !matches!(holder, SessionOwner::Cell(id) if id == cell_id));
            !holders.is_empty()
        });
    }
}

/// Frees the conversations of the cells whose agent is gone. The end of a terminal comes from the pty service: by the time a
/// window reports it as `exited`, the cell no longer runs and its report reaches nobody. An agent that ends in a shell that
/// goes on is known only from the reports.
pub fn wire(ctx: &Arc<AppContext>) {
    let owners = Arc::downgrade(&ctx.ownership);
    let release = move |cell: &str| {
        if let Some(owners) = owners.upgrade() {
            owners.release_cell(cell);
        }
    };
    ctx.cells.on_forget("sessionOwnership", release.clone());
    let ended = release.clone();
    ctx.cells.on_runtime("sessionOwnership", move |report| {
        if report.cli_ended || report.status == "exited" {
            ended(&report.cell);
        }
    });
    crate::commands::pty::host().on_cell("sessionOwnership", move |event| match event {
        CellEvent::Exited { cell, .. }
        | CellEvent::SpawnFailed { cell }
        | CellEvent::Killed { cell }
        | CellEvent::Lost { cell } => release(cell),
        CellEvent::Spawning { .. } | CellEvent::Started { .. } => {}
    });
}

impl SessionClaims for SessionOwnership {
    fn claim(&self, session_id: &str, owner: SessionOwner) -> Result<(), SessionOwner> {
        let is_cell = |o: &SessionOwner| matches!(o, SessionOwner::Cell(_));
        let mut owners = self.owners.lock();
        let holders = owners.entry(session_id.to_string()).or_default();
        if holders.contains(&owner) {
            return Ok(());
        }
        if let Some(other) = holders.iter().find(|holder| !(is_cell(holder) && is_cell(&owner))) {
            return Err(other.clone());
        }
        holders.push(owner);
        Ok(())
    }

    fn release(&self, session_id: &str, owner: &SessionOwner) {
        let mut owners = self.owners.lock();
        if let Some(holders) = owners.get_mut(session_id) {
            holders.retain(|holder| holder != owner);
            if holders.is_empty() {
                owners.remove(session_id);
            }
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

    #[test]
    fn release_cell_frees_every_session_of_the_cell() {
        let o = SessionOwnership::default();
        o.claim("s1", SessionOwner::Cell("c1".into())).unwrap();
        o.claim("s2", SessionOwner::Cell("c1".into())).unwrap();
        o.claim("s3", SessionOwner::Thread("t1".into())).unwrap();
        o.release_cell("c1");
        assert!(o.claim("s1", SessionOwner::Thread("t2".into())).is_ok());
        assert!(o.claim("s2", SessionOwner::Thread("t2".into())).is_ok());
        assert!(o.claim("s3", SessionOwner::Cell("c9".into())).is_err());
    }

    #[test]
    fn a_session_of_two_cells_is_free_once_both_let_go() {
        let o = SessionOwnership::default();
        let (c1, c2, thread) =
            (SessionOwner::Cell("c1".into()), SessionOwner::Cell("c2".into()), SessionOwner::Thread("t1".into()));
        o.claim("s1", c1.clone()).unwrap();
        o.claim("s1", c2.clone()).unwrap();
        o.release_cell("c1");
        assert_eq!(o.claim("s1", thread.clone()), Err(c2.clone()));
        o.claim("s1", c1.clone()).unwrap();
        o.release("s1", &c2);
        assert_eq!(o.claim("s1", thread.clone()), Err(c1.clone()));
        o.release_cell("c1");
        assert_eq!(o.claim("s1", thread.clone()), Ok(()));
        assert_eq!(o.claim("s1", c2), Err(thread));
    }

    #[test]
    fn a_cell_lets_go_when_its_agent_or_its_terminal_ends_or_it_is_closed() {
        let cell = |id: &str| serde_json::json!({ "id": id, "profileId": "cl" });
        let state = |cells: serde_json::Value| {
            serde_json::json!({
                "version": 1,
                "profiles": [{ "id": "cl", "cli": "claude" }],
                "projects": [{ "id": "p1", "tabs": [{ "id": "t1", "cells": cells }], "archive": [] }],
            })
        };
        let (_dir, ctx, _router) =
            crate::cells::test_ctx(state(serde_json::json!([cell("own-cli"), cell("own-term"), cell("own-closed")])));
        for id in ["own-cli", "own-term", "own-closed"] {
            ctx.cells.set_alive(id, true);
            ctx.ownership.claim(&format!("s-{id}"), SessionOwner::Cell(id.into())).unwrap();
        }
        let held = |id: &str| ctx.ownership.owner_of(&format!("s-{id}")).is_some();
        let report = |status: &str, cli_ended: bool| {
            let args = serde_json::json!(["own-cli", status, null, false, cli_ended]);
            crate::commands::cells::runtime(&ctx, "main", args.as_array().unwrap());
        };
        report("working", false);
        assert!(held("own-cli"));
        report("idle", true);
        assert!(!held("own-cli") && held("own-term"));
        crate::commands::pty::host().spawn_refused(&ctx, "own-term");
        assert!(!held("own-term") && held("own-closed"));
        ctx.state.change(|_| Ok(state(serde_json::json!([cell("own-cli")]))), None, false).unwrap();
        assert!(!held("own-closed"));
        ctx.saver.stop();
    }
}
