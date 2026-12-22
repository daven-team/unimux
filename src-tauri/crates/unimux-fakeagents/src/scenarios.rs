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

const FAKE_CODEX: &[(&str, &str)] = files!("fake-codex-app-server":
    "stream-text", "tool-calls", "file-edit", "approval", "question", "plan", "error", "crash-mid-turn", "slow-stream",
    "usage", "rate-limits", "auth-required", "resume", "subagent",
);

/// ACP has no messages for rate limits and subagents.
const FAKE_ACP: &[(&str, &str)] = files!("fake-acp":
    "stream-text", "tool-calls", "file-edit", "approval", "question", "plan", "error", "crash-mid-turn", "slow-stream",
    "usage", "auth-required", "resume",
);

/// Pi asks for no approvals and has no messages for questions, plans, rate limits and subagents.
const FAKE_PI: &[(&str, &str)] = files!("fake-pi":
    "stream-text", "tool-calls", "file-edit", "error", "crash-mid-turn", "slow-stream", "usage", "resume",
);

/// The text of scenario `name` of `binary`.
pub fn text(binary: &str, name: &str) -> Option<&'static str> {
    let files = match binary {
        "fake-claude" => FAKE_CLAUDE,
        "fake-codex-app-server" => FAKE_CODEX,
        "fake-acp" => FAKE_ACP,
        "fake-pi" => FAKE_PI,
        _ => return None,
    };
    files.iter().find(|(n, _)| *n == name).map(|(_, text)| *text)
}
