//! The scenario files, built into the binaries.

/// Every scenario name; a fake has a file for each one its protocol allows.
pub const SCENARIO_NAMES: &[&str] = &[
    "stream-text",
    "tool-calls",
    "file-edit",
    "approval",
    "question",
    "plan",
    "error",
    "crash-mid-turn",
    "slow-stream",
    "usage",
    "rate-limits",
    "auth-required",
    "resume",
    "subagent",
];

macro_rules! files {
    ($binary:literal: $($name:literal),* $(,)?) => {
        &[$(($name, include_str!(concat!("../scenarios/", $binary, "/", $name, ".jsonl")))),*]
    };
}

const FAKE_CLAUDE: &[(&str, &str)] = files!("fake-claude":
    "stream-text", "tool-calls", "file-edit", "approval", "question", "plan", "error", "crash-mid-turn", "slow-stream",
    "usage", "rate-limits", "auth-required", "resume", "subagent",
);

/// The text of scenario `name` of `binary`.
pub fn text(binary: &str, name: &str) -> Option<&'static str> {
    let files = match binary {
        "fake-claude" => FAKE_CLAUDE,
        _ => return None,
    };
    files.iter().find(|(n, _)| *n == name).map(|(_, text)| *text)
}
