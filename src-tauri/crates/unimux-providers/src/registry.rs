//! The embedded registry (`registry.json`), its loader and its validator.
use serde::{Deserialize, Serialize};

use crate::types::{InstallMethod, ProviderDescriptor, UpdatesBy};

static REGISTRY: std::sync::OnceLock<Registry> = std::sync::OnceLock::new();

/// `{ "version": 1, "providers": [...] }`; registry order is UI order.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Registry {
    pub providers: Vec<ProviderDescriptor>,
}

impl Registry {
    pub fn get(&self, id: &str) -> Option<&ProviderDescriptor> {
        self.providers.iter().find(|p| p.id == id)
    }

    pub fn ids(&self) -> impl Iterator<Item = &str> {
        self.providers.iter().map(|p| p.id.as_str())
    }
}

/// Panics only on a broken embedded file, which `embedded_registry_is_valid_and_starts_with_claude_and_codex` catches in CI.
pub fn registry() -> &'static Registry {
    REGISTRY.get_or_init(|| serde_json::from_str(include_str!("../registry.json")).expect("registry.json parses"))
}

const LONG_DASHES: [char; 2] = ['\u{2013}', '\u{2014}'];
const EXACT_LIMITS: [&str; 4] = ["claude-oauth", "codex-wham", "codex-app-server", "none"];
const PREFIXED_LIMITS: [&str; 3] = ["acp-ext:", "cli-command:", "key-endpoint:https://"];
const FIRST_IDS: [&str; 2] = ["claude", "codex"];

/// Checks every rule and returns every error found (never stops at the first).
pub fn validate(registry: &Registry) -> Result<(), Vec<String>> {
    let mut errors = Vec::new();
    let mut seen: Vec<&str> = Vec::new();
    for p in &registry.providers {
        if seen.contains(&p.id.as_str()) {
            errors.push(format!("duplicate id: {}", p.id));
        } else {
            seen.push(&p.id);
        }
    }
    if !registry.ids().take(2).eq(FIRST_IDS) {
        errors.push("first two ids must be claude, codex".to_string());
    }
    for p in &registry.providers {
        validate_descriptor(p, &mut errors);
    }
    if errors.is_empty() { Ok(()) } else { Err(errors) }
}

fn validate_descriptor(p: &ProviderDescriptor, errors: &mut Vec<String>) {
    let id = p.id.as_str();
    let mut err = |msg: String| errors.push(format!("{id}: {msg}"));
    if !id_ok(id) {
        err("id must match [a-z][a-z0-9]{1,23}".into());
    }
    if p.binary.trim().is_empty() {
        err("binary is empty".into());
    }
    if let Some(tui) = &p.tui
        && !(500..=30000).contains(&tui.idle_ms)
    {
        err("tui.idleMs must be 500..=30000".into());
    }
    for (n, step) in p.install.iter().enumerate() {
        if step.method != InstallMethod::Manual && step.command.trim().is_empty() {
            err(format!("install[{n}].command is empty"));
        }
        if !https_url(&step.source_url) {
            err(format!("install[{n}].sourceUrl must be https"));
        }
        if !date_ok(&step.verified_at) {
            err(format!("install[{n}].verifiedAt must be YYYY-MM-DD"));
        }
    }
    if !version_source_ok(&p.update.version_source) {
        err("update.versionSource must be npm:, github:, url:https:// or none".into());
    }
    if p.sign_in.is_empty() {
        err("signIn is empty".into());
    }
    if !limits_ok(&p.limits) {
        err("limits kind unknown".into());
    }
    let first = FIRST_IDS.contains(&id);
    if p.default_enabled && !first {
        err("defaultEnabled only for claude and codex".into());
    }
    if p.updates_by_default == UpdatesBy::Cli && !first {
        err("updatesByDefault cli only for claude and codex".into());
    }
    if p.binary_traps.contains(&p.binary) && p.windows_fallbacks.is_empty() && p.mac_fallbacks.is_empty() {
        err("binary is its own trap but has no fallbacks".into());
    }
    match serde_json::to_value(p) {
        Ok(serde_json::Value::Object(fields)) => {
            for (field, value) in &fields {
                if has_long_dash(value) {
                    err(format!("{field} contains a long dash"));
                }
            }
        }
        _ => err("descriptor does not serialize to an object".into()),
    }
}

fn id_ok(id: &str) -> bool {
    let b = id.as_bytes();
    (2..=24).contains(&b.len())
        && b[0].is_ascii_lowercase()
        && b[1..].iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
}

fn https_url(url: &str) -> bool {
    url.strip_prefix("https://").is_some_and(|rest| !rest.trim().is_empty())
}

fn date_ok(date: &str) -> bool {
    let b = date.as_bytes();
    b.len() == 10 && b.iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() })
}

fn version_source_ok(source: &str) -> bool {
    if source == "none" {
        return true;
    }
    if let Some(pkg) = source.strip_prefix("npm:") {
        return !pkg.trim().is_empty() && !pkg.contains(char::is_whitespace);
    }
    if let Some(repo) = source.strip_prefix("github:") {
        return repo.split_once('/').is_some_and(|(owner, name)| !owner.is_empty() && !name.is_empty() && !name.contains('/'));
    }
    source.strip_prefix("url:").is_some_and(https_url)
}

fn limits_ok(limits: &str) -> bool {
    EXACT_LIMITS.contains(&limits)
        || PREFIXED_LIMITS.iter().any(|prefix| limits.strip_prefix(prefix).is_some_and(|rest| !rest.trim().is_empty()))
}

fn has_long_dash(value: &serde_json::Value) -> bool {
    match value {
        serde_json::Value::String(s) => s.contains(LONG_DASHES),
        serde_json::Value::Array(items) => items.iter().any(has_long_dash),
        serde_json::Value::Object(map) => map.iter().any(|(k, v)| k.contains(LONG_DASHES) || has_long_dash(v)),
        _ => false,
    }
}

const PLACEHOLDER_VARS: [&str; 4] = ["LOCALAPPDATA", "APPDATA", "USERPROFILE", "SystemRoot"];

/// Expands a fallback folder: a leading `~` becomes `home`; `%LOCALAPPDATA%`, `%APPDATA%`, `%USERPROFILE%` and
/// `%SystemRoot%` come from `env`. None when one of those variables is missing (the folder is then skipped).
/// Any other `%...%` text is kept as written.
pub fn expand_placeholders(dir: &str, home: &str, env: &dyn Fn(&str) -> Option<String>) -> Option<String> {
    let mut out = String::with_capacity(dir.len() + home.len());
    let mut rest = dir;
    if let Some(after) = rest.strip_prefix('~')
        && (after.is_empty() || after.starts_with(['/', '\\']))
    {
        out.push_str(home);
        rest = after;
    }
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let tail = &rest[start + 1..];
        let known = tail
            .find('%')
            .and_then(|end| PLACEHOLDER_VARS.iter().find(|v| v.eq_ignore_ascii_case(&tail[..end])).map(|v| (*v, end)));
        match known {
            Some((var, end)) => {
                out.push_str(&env(var)?);
                rest = &tail[end + 1..];
            }
            None => {
                out.push('%');
                rest = tail;
            }
        }
    }
    out.push_str(rest);
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn small_checks() {
        assert!(id_ok("claude") && id_ok("pi") && !id_ok("a") && !id_ok("9a") && !id_ok("a-b"));
        assert!(date_ok("2026-12-21") && !date_ok("2026-1-21") && !date_ok("20261221xx"));
        for ok in ["none", "npm:@openai/codex", "github:owner/repo", "url:https://example.com/v.json"] {
            assert!(version_source_ok(ok), "{ok}");
        }
        for bad in ["", "npm:", "github:owner", "github:a/b/c", "url:http://x", "pip:x"] {
            assert!(!version_source_ok(bad), "{bad}");
        }
        for ok in [
            "claude-oauth",
            "codex-wham",
            "codex-app-server",
            "none",
            "acp-ext:usage",
            "cli-command:x usage",
            "key-endpoint:https://a",
        ] {
            assert!(limits_ok(ok), "{ok}");
        }
        for bad in ["", "acp-ext:", "key-endpoint:http://a", "other"] {
            assert!(!limits_ok(bad), "{bad}");
        }
    }

    #[test]
    fn only_the_models_of_the_list_are_free() {
        let agent = registry().get("opencode").unwrap().agent.clone().unwrap();
        for (id, free) in [
            ("opencode/big-pickle", true),
            ("opencode/grok-free", true),
            ("opencode/-free", false),
            ("opencode/grok", false),
            ("zai/glm-free", false),
        ] {
            assert_eq!(agent.is_free_model(id), free, "{id}");
        }
    }

    #[test]
    fn unknown_percent_text_is_kept_and_tilde_only_at_the_start() {
        let env = |k: &str| (k == "SystemRoot").then(|| "C:\\Windows".to_string());
        assert_eq!(expand_placeholders("%SYSTEMROOT%\\x%FOO%y", "h", &env).as_deref(), Some("C:\\Windows\\x%FOO%y"));
        assert_eq!(expand_placeholders("~", "/h", &env).as_deref(), Some("/h"));
        assert_eq!(expand_placeholders("a~/b", "/h", &env).as_deref(), Some("a~/b"));
        assert_eq!(expand_placeholders("50%", "/h", &env).as_deref(), Some("50%"));
    }
}
