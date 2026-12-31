//! One step of an agent as the user reads it: `BrowserStep` in src/shared/browser.ts.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StepKind {
    Opened,
    Looked,
    Pictured,
    Pressed,
    Typed,
    Keyed,
    Chosen,
    Scrolled,
    Waited,
    Moved,
    Uploaded,
    HandedOver,
    Closed,
    Listed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub kind: StepKind,
    /// As the user knows it: `example.com`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub site: Option<String>,
    /// The name of what was pressed or written in, masked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element: Option<String>,
    /// What was typed or chosen, masked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// It was sent, and nobody knows whether it happened.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_unsure: bool,
}

impl Step {
    pub fn new(kind: StepKind) -> Self {
        Self { kind, site: None, element: None, text: None, is_unsure: false }
    }
}
