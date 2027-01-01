//! What goes out of here: to the panel (`BrowserView` in src/shared/browser.ts) and to the agent.

use serde::Serialize;

use crate::action::Reason;
use crate::engine::{Failed, TabState};
use crate::session::Holder;
use crate::step::Step;

/// The browser of one chat as the panel shows it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub thread_id: String,
    pub tabs: Vec<TabView>,
    /// The tab in front; 0: there is none.
    pub current: u32,
    pub holder: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step: Option<Step>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asked: Option<Reason>,
    pub can_go_back: bool,
    pub can_go_forward: bool,
    pub is_stopped: bool,
    /// The user has the page, and there may be something in it that the agent typed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub typed: Option<TypedNote>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TypedNote {
    There,
    /// The page wanted to send something before the user did anything there, and it was refused.
    Refused,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabView {
    pub id: u32,
    pub url: String,
    pub title: String,
    pub is_loading: bool,
    pub is_secure: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_failed: Option<Failed>,
}

impl View {
    /// `tabs` in their order, `current` one of them.
    pub fn new(thread: &str, tabs: &[(u32, TabState)], current: u32, holder: Holder) -> Self {
        let front = tabs.iter().find(|(id, _)| *id == current).map(|(_, state)| state);
        Self {
            thread_id: thread.into(),
            current: front.map_or(0, |_| current),
            can_go_back: front.is_some_and(|state| state.can_go_back),
            can_go_forward: front.is_some_and(|state| state.can_go_forward),
            tabs: tabs.iter().map(|(id, state)| TabView::new(*id, state)).collect(),
            holder: holder.as_str(),
            step: None,
            asked: if let Holder::Asked(reason) = holder { Some(reason) } else { None },
            is_stopped: false,
            typed: None,
        }
    }
}

impl TabView {
    fn new(id: u32, state: &TabState) -> Self {
        Self {
            id,
            url: state.url.clone(),
            title: state.title.clone(),
            is_loading: state.is_loading,
            is_secure: state.is_secure,
            has_failed: state.failed,
        }
    }
}

/// What an action gives the agent.
#[derive(Debug, Clone, PartialEq)]
pub struct Outcome {
    pub step: Step,
    /// 0: about no tab.
    pub tab: u32,
    pub url: String,
    pub title: String,
    pub is_loading: bool,
    /// A dialog that the page opened meanwhile, and that was answered for it.
    pub dialog: Option<Dialog>,
    /// What unimux has to say about it: something that the user refused, a file that is there.
    pub notes: Vec<String>,
    /// The words of the page. They are data, and the answer says so.
    pub screen: String,
    pub jpeg: Option<Vec<u8>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Dialog {
    pub kind: DialogKind,
    pub text: String,
}

/// `alert` and `beforeunload` are accepted, the others refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DialogKind {
    Alert,
    Confirm,
    Prompt,
    BeforeUnload,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::step::StepKind;

    /// The names of src/shared/browser.ts.
    #[test]
    fn the_panel_reads_it() {
        let state = TabState { url: "https://a.b/".into(), title: "A".into(), can_go_back: true, ..TabState::default() };
        let failed = TabState { failed: Some(Failed::Crashed), ..TabState::default() };
        let tabs = [(1, state), (2, failed), (3, TabState { failed: Some(Failed::TookTooMuch), ..TabState::default() })];
        let mut view = View::new("t1", &tabs, 1, Holder::Asked(Reason::SignIn));
        view.step = Some(Step { element: Some("Search".into()), is_unsure: true, ..Step::new(StepKind::HandedOver) });
        assert_eq!(
            serde_json::to_value(&view).unwrap(),
            json!({
                "threadId": "t1",
                "tabs": [
                    { "id": 1, "url": "https://a.b/", "title": "A", "isLoading": false, "isSecure": false },
                    { "id": 2, "url": "", "title": "", "isLoading": false, "isSecure": false, "hasFailed": "crashed" },
                    { "id": 3, "url": "", "title": "", "isLoading": false, "isSecure": false, "hasFailed": "tookTooMuch" },
                ],
                "current": 1, "holder": "asked", "asked": "signIn",
                "step": { "kind": "handedOver", "element": "Search", "isUnsure": true },
                "canGoBack": true, "canGoForward": false, "isStopped": false,
            })
        );
        let none = View::new("t1", &tabs, 7, Holder::Nobody);
        assert_eq!((none.current, none.can_go_back, none.asked), (0, false, None));
    }
}
