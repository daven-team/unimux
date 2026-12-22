//! The text of `providers:diagnostics` ("Kopiuj diagnostykę"): what a user pastes into an issue, so it never holds a secret.
//! Secret-looking values become `<set>`, of the vault only the names appear, the home folder becomes `~`. Pure: no I/O.

use std::fmt::Write as _;

use serde_json::Value;
use unimux_agents::cli::status::{CliStatus, strip_ansi};
use unimux_providers::blocklist::BlockEntry;

const SET: &str = "<set>";
/// How many lines of the install or sign-in log are shown.
const LOG_LINES: usize = 20;
/// Parts of a name whose value is a secret (any case).
const SECRET_NAMES: [&str; 6] = ["KEY", "TOKEN", "SECRET", "PASSWORD", "AUTH", "COOKIE"];
/// How the credentials of the providers and of GitHub start (`eyJ`: a JWT).
const SECRET_STARTS: [&str; 9] = ["sk-", "xai-", "ghp_", "gho_", "ghu_", "ghs_", "github_pat_", "AIza", "eyJ"];

/// What the text shows; everything it does not know stays at its default.
#[derive(Debug, Clone, Copy, Default)]
pub struct DiagInputs<'a> {
    pub app_version: &'a str,
    pub os: &'a str,
    pub provider: &'a str,
    /// The home folder (shown as `~`).
    pub home: &'a str,
    pub binary: Option<&'a str>,
    /// The detector's result.
    pub status: Option<&'a CliStatus>,
    pub version: Option<&'a str>,
    pub latest: Option<&'a str>,
    pub blocked: Option<&'a BlockEntry>,
    pub enabled: bool,
    pub updates_by: &'a str,
    /// `settings.providers[id]`.
    pub prefs: Option<&'a Value>,
    pub vault_names: &'a [String],
    /// The end of the provider's install or sign-in log.
    pub log_tail: &'a [String],
}

pub fn diagnostics_text(i: &DiagInputs) -> String {
    let mut out = String::new();
    let mut line = |name: &str, value: &str| {
        let _ = writeln!(out, "{name}: {}", if value.is_empty() { "-" } else { value });
    };
    line("unimux", i.app_version);
    line("os", i.os);
    line("provider", i.provider);
    line("binary", i.binary.unwrap_or(""));
    line("status", &i.status.and_then(|s| serde_json::to_string(s).ok()).unwrap_or_default());
    line("version", i.version.unwrap_or(""));
    line("latest", i.latest.unwrap_or(""));
    line("blocked", &i.blocked.map(|b| format!("{} ({}, since {})", b.versions, b.reason, b.since)).unwrap_or_default());
    line("enabled", if i.enabled { "true" } else { "false" });
    line("updatesBy", i.updates_by);
    line("binaryPath", i.prefs.and_then(|p| p.get("binaryPath")).and_then(Value::as_str).unwrap_or(""));
    let env: Vec<String> = i.prefs.and_then(|p| p.get("env")).and_then(Value::as_array).map(|v| env_lines(v)).unwrap_or_default();
    line("env", &format!("{}", env.len()));
    for entry in &env {
        let _ = writeln!(out, "  {entry}");
    }
    let _ = writeln!(out, "secrets: {}", if i.vault_names.is_empty() { "-".to_string() } else { i.vault_names.join(", ") });
    if !i.log_tail.is_empty() {
        out.push_str("log:\n");
        for raw in &i.log_tail[i.log_tail.len().saturating_sub(LOG_LINES)..] {
            let _ = writeln!(out, "  {}", redact_line(raw));
        }
    }
    hide_home(&out, i.home)
}

/// `NAME=value` of the settings' env list, a secret-looking value as `<set>`.
fn env_lines(items: &[Value]) -> Vec<String> {
    let text = |item: &Value, key: &str| item.get(key).and_then(Value::as_str).unwrap_or("").to_string();
    items
        .iter()
        .map(|item| {
            let (name, value) = (text(item, "name"), text(item, "value"));
            let secret = is_secret_name(&name) || redact_credentials(&value) != value;
            // One line per variable, whatever its value holds.
            let shown = if secret { SET.to_string() } else { value.replace(['\r', '\n'], " ") };
            format!("{name}={shown}")
        })
        .collect()
}

fn is_secret_name(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    SECRET_NAMES.iter().any(|part| upper.contains(part))
}

/// A log line without escape sequences and secrets. What follows a secret name and `=` or `:` is hidden up to the end of the
/// line (a value may hold spaces: `Authorization: Bearer ...`), credentials anywhere are hidden by their look.
fn redact_line(raw: &str) -> String {
    let clean: String = strip_ansi(raw).chars().filter(|c| !c.is_control() || *c == '\t').collect();
    let name_char = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.');
    for (at, separator) in clean.char_indices().filter(|(_, c)| matches!(c, '=' | ':')) {
        let before = clean[..at].trim_end().trim_end_matches(['"', '\'']);
        let name = &before[before.rfind(|c| !name_char(c)).map_or(0, |p| p + char_len(before, p))..];
        let rest = &clean[at + separator.len_utf8()..];
        if is_secret_name(name) && !rest.trim().is_empty() {
            return format!("{}{SET}", redact_credentials(&clean[..at + separator.len_utf8()]));
        }
    }
    redact_credentials(&clean)
}

fn char_len(text: &str, at: usize) -> usize {
    text[at..].chars().next().map_or(1, char::len_utf8)
}

/// Replaces what looks like a credential: a word with a known start, the word after `Bearer`, the user info of a URL.
fn redact_credentials(text: &str) -> String {
    let word_char = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '~' | '+' | '/' | '=');
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while at < text.len() {
        let rest = &text[at..];
        let starts_word = !text[..at].chars().next_back().is_some_and(|c| c.is_ascii_alphanumeric());
        let hidden = if let Some(after) = rest.strip_prefix("://") {
            let host = after.find(|c: char| c.is_whitespace() || matches!(c, '/' | '"' | '\'')).unwrap_or(after.len());
            after[..host].rfind('@').map(|user| ("://", user))
        } else if starts_word && SECRET_STARTS.iter().any(|s| rest.starts_with(s)) {
            Some(("", rest.find(|c| !word_char(c)).unwrap_or(rest.len())))
        } else if starts_word && rest.get(..7).is_some_and(|w| w.eq_ignore_ascii_case("bearer ")) {
            let token = rest[7..].find(|c| !word_char(c)).unwrap_or(rest.len() - 7);
            (token > 0).then_some((&rest[..7], token))
        } else {
            None
        };
        if let Some((kept, len)) = hidden {
            out.push_str(kept);
            out.push_str(SET);
            at += kept.len() + len;
        } else {
            let c = rest.chars().next().expect("not at the end");
            out.push(c);
            at += c.len_utf8();
        }
    }
    out
}

/// The home folder as `~`, in every spelling the text may hold (slashes, the doubled backslashes of JSON). Windows paths
/// compare without case.
fn hide_home(text: &str, home: &str) -> String {
    let home = home.trim_end_matches(['/', '\\']);
    if home.is_empty() {
        return text.to_string();
    }
    let any_case = home.contains(':') || home.starts_with("\\\\");
    let mut spellings = vec![home.replace('\\', "\\\\"), home.to_string(), home.replace('\\', "/")];
    spellings.dedup();
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while at < text.len() {
        let rest = &text[at..];
        let hit = spellings.iter().find(|s| {
            let same = rest.get(..s.len()).is_some_and(|t| if any_case { t.eq_ignore_ascii_case(s) } else { t == s.as_str() });
            // `/Users/ab` is not in `/Users/a`.
            same && !rest[s.len()..].chars().next().is_some_and(|c| c.is_alphanumeric() || matches!(c, '_' | '-'))
        });
        if let Some(home) = hit {
            out.push('~');
            at += home.len();
        } else {
            let c = rest.chars().next().expect("not at the end");
            out.push(c);
            at += c.len_utf8();
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn log_lines_lose_every_kind_of_secret() {
        for (raw, shown) in [
            ("token=eyJhbGciOi.payload.sig", "token=<set>"),
            ("Authorization: Bearer abc def", "Authorization:<set>"),
            ("\"api_key\": \"q1w2\"", "\"api_key\":<set>"),
            ("sent bearer opaque123, ok", "sent bearer <set>, ok"),
            ("\u{1b}[32msk-live-999\u{1b}[0m done", "<set> done"),
            ("GET https://user:pw@host/x", "GET https://<set>@host/x"),
            ("task-runner 1.2.3 at https://host/a@b", "task-runner 1.2.3 at https://host/a@b"),
            ("ąę=1 zażółć", "ąę=1 zażółć"),
        ] {
            assert_eq!(redact_line(raw), shown, "{raw:?}");
        }
    }

    #[test]
    fn the_home_folder_is_hidden_in_every_spelling() {
        let text = r#"C:\Users\Jan\x {"path":"c:\\users\\jan\\y"} C:/Users/Jan/z C:\Users\Janusz"#;
        assert_eq!(hide_home(text, r"C:\Users\Jan"), r#"~\x {"path":"~\\y"} ~/z C:\Users\Janusz"#);
        assert_eq!(hide_home("/a/b", "/"), "/a/b");
    }

    #[test]
    fn only_the_last_twenty_log_lines_are_shown() {
        let log: Vec<String> = (0..30).map(|n| format!("line {n}")).collect();
        let text = diagnostics_text(&DiagInputs { provider: "grok", log_tail: &log, ..Default::default() });
        assert!(!text.contains("line 9\n") && text.contains("line 10\n") && text.contains("line 29\n"));
    }
}
