//! Redaction of diagnostics text: every secret value, every `Bearer <x>` / `token=<x>` value and whatever else looks like a
//! secret ([`mask`]) becomes `***`.
use std::sync::LazyLock;

use regex::{Captures, Regex};
use unimux_core::secrets::{has_key_start, is_p_option, is_secret_name, is_switch};

/// What a redacted value becomes.
pub const MASK: &str = "***";

/// `text` with every non-empty value of `secrets` (longest first) and every value after `Bearer ` or `token=` (ASCII case
/// ignored, so `access_token=` too) replaced by `***`. A value ends at whitespace, a quote, `,`, `&` or `;`.
pub fn redact(text: &str, secrets: &[String]) -> String {
    let mut values: Vec<&str> = secrets.iter().map(String::as_str).filter(|s| !s.is_empty()).collect();
    values.sort_by_key(|s| std::cmp::Reverse(s.len()));
    values.dedup();
    let mut out = text.to_string();
    for value in values {
        if out.contains(value) {
            out = out.replace(value, MASK);
        }
    }
    let out = mask_after(&out, "bearer ");
    mask(&mask_after(&out, "token="))
}

/// A value in quotes, also without the closing one, or a word of a command.
const VALUE: &str = r#"("[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s"'`;|&]+)"#;

fn regex(pattern: &str) -> Regex {
    Regex::new(&pattern.replace("VALUE", VALUE)).expect("a valid pattern")
}

static ADDRESS: LazyLock<Regex> = LazyLock::new(|| regex(r#"://(?:[^\s"'/?#]*|[^\s"'/@:]*:([^\s"'@]*))@"#));
static LOGIN: LazyLock<Regex> = LazyLock::new(|| regex(r#"(^|[\s"'`(])(-u|-U|--user|--userpwd|--proxy-user)(\s+|=|)VALUE"#));
static PASSWORD: LazyLock<Regex> = LazyLock::new(|| regex(r#"(^|[\s"'`(])-p(\s+|=|)VALUE"#));
static OPTION: LazyLock<Regex> = LazyLock::new(|| regex(r#"(^|[\s"'`(])(--?)([A-Za-z][A-Za-z0-9_.-]*)(\s+)VALUE"#));
static NAME: LazyLock<Regex> = LazyLock::new(|| regex(r#"([A-Za-z0-9_.-]+)\\?["']?\s*[=:]\s*\\?"#));
static NAMED_VALUE: LazyLock<Regex> = LazyLock::new(|| {
    regex(r#"(?i)^((?:(?:bearer|basic|token|apikey) )?)(\$\{[^}]*\}?|"[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s"'`,;&#(){}\[\]]+)"#)
});
static WORD: LazyLock<Regex> = LazyLock::new(|| regex(r"[A-Za-z0-9_.~+-]+=*"));
static REFERENCE: LazyLock<Regex> = LazyLock::new(|| regex(r"^(?:\$\{[^}]*\}?|\$(?:env:)?[A-Za-z0-9_]+|%[A-Za-z0-9_]+%)$"));

/// Values that say how, not what.
const PLAIN_VALUES: [&str; 8] = ["true", "false", "none", "null", "oauth", "basic", "bearer", "env"];
/// Commands whose `-p` is a password. The nearest known command before the option decides.
const LOGIN_COMMANDS: [&str; 9] =
    ["login", "sshpass", "mysql", "mysqldump", "mysqladmin", "mariadb", "mongo", "mongosh", "mongodump"];
/// Commands whose `-p` is something else.
const OTHER_COMMANDS: [&str; 41] = [
    "bun",
    "bunx",
    "cargo",
    "claude",
    "codex",
    "compose",
    "cp",
    "docker",
    "gemini",
    "git",
    "grep",
    "install",
    "jest",
    "ls",
    "mkdir",
    "nc",
    "node",
    "npm",
    "npx",
    "opencode",
    "patch",
    "perl",
    "pi",
    "playwright",
    "pnpm",
    "pnpx",
    "podman",
    "ps",
    "pytest",
    "read",
    "rsync",
    "scp",
    "sed",
    "ssh",
    "tar",
    "tsc",
    "unzip",
    "uv",
    "uvx",
    "vitest",
    "yarn",
];

/// `text` with everything that looks like a secret replaced by `***`: values with a secret name, logins in addresses, the
/// values of `-u`, `--user`, `-p` and `--password`, and keys known by their beginning. Mask before a text is cut: half a key
/// has lost what tells it. `maskSecrets` of `src/shared/secretMask.ts` does the same (`test/fixtures/secret-masking.json`).
pub fn mask(text: &str) -> String {
    let text = ADDRESS.replace_all(text, |c: &Captures| {
        // `localhost:3000/@vite` has a port and no login.
        let is_port = c.get(1).is_some_and(|rest| {
            let digits = rest.as_str().trim_start_matches(|c: char| c.is_ascii_digit());
            digits.starts_with('/') && digits.len() < rest.len()
        });
        if is_port || c[0].len() == "://@".len() { c[0].to_string() } else { format!("://{MASK}@") }
    });
    let text = LOGIN.replace_all(&text, |c: &Captures| {
        let value = &c[4];
        let is_login = value.contains(':') && !value.contains("://") && !is_path(value) && !is_number(value);
        // `-url=...` is another option, and only the short one stands without a space.
        let is_other = c[3].is_empty() && (!c[2].eq("-u") || value.split(':').next().is_some_and(|name| name.contains('=')));
        if is_login && !is_other { format!("{}{}{}{}", &c[1], &c[2], &c[3], quoted(value)) } else { c[0].to_string() }
    });
    let text = PASSWORD.replace_all(&text, |c: &Captures| {
        let value = &c[3];
        let is_other = match nearest_command(&text[..c.get(1).map_or(0, |m| m.end())]) {
            Some(is_login) => !is_login,
            None => c[2].is_empty() && is_p_option(&format!("-p{value}")),
        };
        let is_known = value.starts_with('-') || is_path(value) || is_number(value) || is_reference(value);
        if is_other || is_known { c[0].to_string() } else { format!("{}-p{}{}", &c[1], &c[2], quoted(value)) }
    });
    let text = OPTION.replace_all(&text, |c: &Captures| {
        let (name, value) = (&c[3], &c[5]);
        let is_secret = is_secret_name(name) && !is_switch(name) && !value.starts_with('-') && !is_plain(name, value);
        if is_secret { format!("{}{}{name}{}{}", &c[1], &c[2], &c[4], quoted(value)) } else { c[0].to_string() }
    });
    let text = mask_named(&text);
    let is_key = |word: &str| has_key_start(word.trim_start_matches('-'));
    WORD.replace_all(&text, |c: &Captures| if is_key(&c[0]) { MASK.to_string() } else { c[0].to_string() }).into_owned()
}

/// `name=value`, `name: value`, `"name":"value"`, `?name=value&`. What follows a name that is no secret may be such a name again.
fn mask_named(text: &str) -> String {
    let (mut out, mut from) = (String::with_capacity(text.len()), 0);
    for head in NAME.captures_iter(text) {
        let (all, name) = (head.get(0).expect("the whole match"), head[1].trim_start_matches('-'));
        if all.start() < from || !is_secret_name(name) {
            continue;
        }
        let Some(tail) = NAMED_VALUE.captures(&text[all.end()..]) else { continue };
        if is_plain(name, &tail[2]) || all.as_str().contains(':') && is_path(&tail[2]) {
            continue;
        }
        out.push_str(&text[from..all.end()]);
        out.push_str(&tail[1]);
        out.push_str(&quoted(&tail[2]));
        from = all.end() + tail[0].len();
    }
    out + &text[from..]
}

/// The mask in the quotes of `value`.
fn quoted(value: &str) -> String {
    let Some(quote) = value.chars().next().filter(|c| matches!(c, '"' | '\'')) else { return MASK.to_string() };
    let inside = &value[1..];
    // In a text in a text the closing quote has a backslash before it.
    let end = inside.strip_suffix(quote).map_or("", |inside| if inside.ends_with('\\') { "\\" } else { "" });
    let close = if inside.ends_with(quote) { quote.to_string() } else { String::new() };
    format!("{quote}{MASK}{end}{close}")
}

fn unquoted(value: &str) -> &str {
    value.trim_matches(|c| matches!(c, '"' | '\'' | '\\'))
}

/// Whether `value` tells nothing: a word that says how, a reference, or the number of `code: 1`.
fn is_plain(name: &str, value: &str) -> bool {
    let word = unquoted(value);
    let is_exit_code = name.eq_ignore_ascii_case("code") && word.bytes().all(|b| b.is_ascii_digit());
    word.is_empty()
        || word == MASK
        || is_exit_code
        || PLAIN_VALUES.contains(&word.to_ascii_lowercase().as_str())
        || is_reference(value)
}

fn is_reference(value: &str) -> bool {
    REFERENCE.is_match(unquoted(value))
}

/// A file or folder.
fn is_path(value: &str) -> bool {
    let value = unquoted(value).as_bytes();
    let drive = value.len() > 2 && value[0].is_ascii_alphabetic() && value[1] == b':' && matches!(value[2], b'\\' | b'/');
    drive || ["/", "./", "../", "~/", ".\\", "..\\", "\\\\"].iter().any(|start| value.starts_with(start.as_bytes()))
}

/// A port, the ports of a container, or the numbers of a user and a group.
fn is_number(value: &str) -> bool {
    let value = unquoted(value).trim_end_matches("/tcp").trim_end_matches("/udp").as_bytes();
    value.iter().any(u8::is_ascii_digit) && value.iter().all(|b| b.is_ascii_digit() || b".:-".contains(b))
}

/// Whether the nearest known command in the last command of `text` takes a password with `-p`.
fn nearest_command(text: &str) -> Option<bool> {
    let command = text.rsplit([';', '|', '&', '\n']).next().unwrap_or_default();
    command.split_whitespace().rev().find_map(|word| {
        let name = word.trim_matches(['"', '\'', '`', '(']).rsplit(['/', '\\']).next().unwrap_or_default().to_ascii_lowercase();
        let name = name.strip_suffix(".exe").or_else(|| name.strip_suffix(".cmd")).unwrap_or(&name);
        let is_login = LOGIN_COMMANDS.contains(&name);
        (is_login || OTHER_COMMANDS.contains(&name)).then_some(is_login)
    })
}

fn ends_value(c: char) -> bool {
    c.is_whitespace() || matches!(c, '"' | '\'' | ',' | '&' | ';')
}

/// Masks the value after every (ASCII case-insensitive) `marker`.
fn mask_after(text: &str, marker: &str) -> String {
    // ASCII lowercasing keeps every byte offset, so positions in `lower` are positions in `text`.
    let lower = text.to_ascii_lowercase();
    let mut out = String::with_capacity(text.len());
    let mut pos = 0;
    while let Some(found) = lower[pos..].find(marker) {
        let start = pos + found + marker.len();
        out.push_str(&text[pos..start]);
        let end = text[start..].find(ends_value).map_or(text.len(), |e| start + e);
        if end > start {
            out.push_str(MASK);
        }
        pos = end;
    }
    out.push_str(&text[pos..]);
    out
}

#[cfg(test)]
mod tests {
    use crate::redact;

    #[test]
    fn diagnostics_never_contain_secret_values() {
        let text = redact::redact("argv --x Bearer abc123 env KEY=s3cret-value token=zzz", &["s3cret-value".into()]);
        assert_eq!(text, "argv --x Bearer *** env KEY=*** token=***");
    }

    #[test]
    fn markers_ignore_case_and_values_end_at_separators() {
        let text = redact::redact(
            "Authorization: bearer x.y.z\n?access_token=abc&x=1 \"TOKEN=q\" token= żółw",
            &[String::new(), "żółw".into()],
        );
        assert_eq!(text, "Authorization: bearer ***\n?access_token=***&x=1 \"TOKEN=***\" token= ***");
    }

    #[test]
    fn what_looks_like_a_secret_is_masked_as_the_app_does_it() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../test/fixtures/secret-masking.json");
        let cases: Vec<[String; 2]> = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        assert!(cases.len() > 40);
        for [text, masked] in &cases {
            assert_eq!(redact::mask(text), *masked, "{text}");
            assert_eq!(redact::mask(masked), *masked, "masked twice: {text}");
            assert_eq!(redact::redact(text, &[]), redact::redact(masked, &[]), "{text}");
        }
    }

    #[test]
    fn longer_secrets_go_first() {
        assert_eq!(redact::redact("key=abcdef", &["abc".into(), "abcdef".into()]), "key=***");
    }
}
