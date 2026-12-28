//! What the user allowed for good, at the requests of a thread (`consents`).
use std::path::Path;

use super::*;
use crate::consents::place::Ground;
use crate::consents::{Asker, Offer, Project, put_nothing_on};

impl Actor {
    /// What `request` asks for in the terms of consents, and whether nobody has to be asked: the user allowed it for good, or it
    /// is ordinary work on the Auto level. Otherwise the card gets what can be remembered. `tool`: the name of the CLI's own
    /// tool that asks.
    pub(super) fn offer_for(&self, request: &mut ApprovalRequest, tool: Option<&str>) -> (Option<Offer>, bool) {
        let Some((project, ground, provider)) = self.consent_place() else { return (None, false) };
        // A plan changes no files, whatever was allowed before it.
        if request.kind == crate::ApprovalKind::FileChange && self.adapter.as_ref().is_some_and(|adapter| adapter.is_planning()) {
            return (None, false);
        }
        let secrets = self.secrets();
        let asker = Asker { ground, provider: &provider, tool, secrets: &secrets };
        let Some(offer) = Offer::of(request, &asker) else {
            put_nothing_on(request);
            return (None, false);
        };
        let is_auto = self.session.as_ref().is_some_and(|session| session.permission == PermissionLevel::Auto);
        let decides_itself = self.adapter.as_ref().is_none_or(|adapter| adapter.asks_on_purpose());
        let is_allowed = offer.is_allowed(&self.shared.consents, &project) || (is_auto && offer.is_ordinary && !decides_itself);
        if !is_allowed {
            offer.put_on(request);
        }
        (Some(offer), is_allowed)
    }

    /// The project with its files as this thread has them, and the provider. A worktree is the same project: what was allowed in
    /// a folder of it holds in the same folder of the worktree.
    fn consent_place(&self) -> Option<(Project, Ground, String)> {
        let thread = self.shared.index.get(&self.thread)?;
        let root = self.shared.deps.project_root(&thread.project_id)?;
        let real = std::fs::canonicalize(&root).unwrap_or_else(|_| root.clone());
        let cwd = Path::new(&thread.cwd);
        let folder = match &thread.worktree {
            Some(worktree) => Path::new(&worktree.path),
            None if cwd.starts_with(&root) => &root,
            None => cwd,
        };
        let project = Project { id: thread.project_id.clone(), root: real.to_str()?.to_string() };
        Some((project, Ground::new(folder, cwd, &self.shared.data_dir), thread.provider.as_str().to_string()))
    }

    /// Keeps what the user allowed for good with `option`, and answers with it what waits for the same.
    pub(super) fn keep_consent(&mut self, offer: &Offer, option: &str) {
        let Some(allowed) = offer.given_by(option).cloned() else { return };
        let Some((project, ..)) = self.consent_place() else { return };
        if let Err(e) = self.shared.consents.add(&project, allowed, self.now()) {
            let params = [("error".to_string(), e.to_string())].into();
            self.emit(ThreadEvent::Notice { level: NoticeLevel::Warning, key: notices::CONSENT_NOT_KEPT.into(), params });
            return;
        }
        self.answer_covered();
        self.shared.consents_changed(&self.thread);
    }

    /// Allows the open requests that a consent covers now. Agents ask several times at once, and several at the same time.
    pub(super) fn answer_covered(&mut self) {
        if self.offers.is_empty() {
            return;
        }
        let Some((project, ..)) = self.consent_place() else { return };
        for (id, offer) in &mut self.offers {
            if offer.is_allowed(&self.shared.consents, &project) {
                offer.gives_nothing();
                self.shared.broker.allow(id);
            }
        }
    }
}
