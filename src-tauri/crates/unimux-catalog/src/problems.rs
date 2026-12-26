//! What can be wrong with a catalog file. The codes are shown by the editor (texts in `agentDefMessages.ts`), `detail` is
//! the offending value or the parser's own message.
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProblemCode {
    InvalidFrontmatter,
    NameMismatch,
    NameFormat,
    DescriptionLength,
    UnknownProvider,
    UnknownSkill,
    UnknownMcpServer,
    UnknownSubagent,
    BadPermission,
    BadEffort,
    FullIgnoredInProject,
    NotReadByProvider,
    TooLarge,
    DuplicateName,
    /// Links lead a skill of a project out of it.
    LeadsOutside,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogProblem {
    pub code: ProblemCode,
    /// The frontmatter key, `unimux.<key>` for the unimux fields; `None` for a problem of the whole file.
    pub field: Option<String>,
    pub detail: String,
}

/// A detail is shown in a list row and goes over IPC, so a huge value is cut.
const MAX_DETAIL_CHARS: usize = 300;

impl CatalogProblem {
    pub fn new(code: ProblemCode, field: Option<&str>, detail: impl Into<String>) -> CatalogProblem {
        CatalogProblem { code, field: field.map(str::to_owned), detail: detail.into().chars().take(MAX_DETAIL_CHARS).collect() }
    }
}
