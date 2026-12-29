//! The ready agents of the gallery in the language of the app: an agent made from one shows its name, its job and its first tasks in
//! that language, as long as its file has them as they came.

use serde::{Deserialize, Serialize};

use crate::agents::AgentDefinition;

/// What stands for the texts of a file (`AgentEntry.shown` of src/shared/catalog.ts): only those that differ.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Shown {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub starters: Option<Vec<String>>,
}

/// The texts of `def` in `language`; `None`: as in the file. Stub: always as in the file.
pub fn shown(_def: &AgentDefinition, _language: &str) -> Option<Shown> {
    None
}
