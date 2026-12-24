//! Version rules per provider: reading the version a CLI prints (`versionParse`), comparing versions, the minimum-version
//! gate, and the "latest version" lookups of `update.versionSource` (the URL to ask and how to read its answer; the request
//! itself is made elsewhere, this crate has no I/O).

use std::cmp::Ordering;

use crate::types::{ProviderDescriptor, VersionParse};

/// The version printed by `<binary> --version` (or the descriptor's `versionArgs`), read the way the descriptor says.
pub fn parse_version(d: &ProviderDescriptor, output: &str) -> Option<String> {
    match d.version_parse {
        VersionParse::SemverFirst | VersionParse::Claude | VersionParse::Codex => semver_first(output),
        VersionParse::PrefixedV => prefixed_v(output),
        VersionParse::SemverOrV => semver_first(output).or_else(|| prefixed_v(output)),
    }
}

fn is_word(b: Option<&u8>) -> bool {
    matches!(b, Some(c) if c.is_ascii_alphanumeric() || *c == b'_')
}

/// The end of the digit run starting at `p` (None when there is no digit there).
fn digits(s: &[u8], p: usize) -> Option<usize> {
    let mut end = p;
    while end < s.len() && s[end].is_ascii_digit() {
        end += 1;
    }
    (end > p).then_some(end)
}

/// The first `x.y.z(-pre)` of the output, with the word boundaries of the JS regex
/// `/\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\b/` (1.2.8 `parseVersion`). Never returns anything else of the text.
pub fn semver_first(text: &str) -> Option<String> {
    let s = text.as_bytes();
    let boundary = |p: usize| is_word(p.checked_sub(1).and_then(|i| s.get(i))) != is_word(s.get(p));
    for i in 0..s.len() {
        if !s[i].is_ascii_digit() || !boundary(i) {
            continue;
        }
        let Some(a) = digits(s, i) else { continue };
        if s.get(a) != Some(&b'.') {
            continue;
        }
        let Some(b) = digits(s, a + 1) else { continue };
        if s.get(b) != Some(&b'.') {
            continue;
        }
        let Some(c) = digits(s, b + 1) else { continue };
        // Optional `-[0-9A-Za-z.]+`, greedy, then backtracking until a word boundary follows.
        if s.get(c) == Some(&b'-') {
            let mut end = c + 1;
            while end < s.len() && (s[end].is_ascii_alphanumeric() || s[end] == b'.') {
                end += 1;
            }
            while end > c + 1 {
                if boundary(end) {
                    return Some(text[i..end].to_string());
                }
                end -= 1;
            }
        }
        if boundary(c) {
            return Some(text[i..c].to_string());
        }
    }
    None
}

/// The first `v<digits>.<digits>(.<digits>)?` token; a missing patch becomes `.0`.
fn prefixed_v(text: &str) -> Option<String> {
    let s = text.as_bytes();
    for i in 0..s.len() {
        if s[i] != b'v' || is_word(i.checked_sub(1).and_then(|p| s.get(p))) {
            continue;
        }
        let Some(a) = digits(s, i + 1) else { continue };
        if s.get(a) != Some(&b'.') {
            continue;
        }
        let Some(b) = digits(s, a + 1) else { continue };
        let mut end = b;
        let mut patch = None;
        if s.get(b) == Some(&b'.')
            && let Some(c) = digits(s, b + 1)
        {
            end = c;
            patch = Some(&text[b + 1..c]);
        }
        if is_word(s.get(end)) {
            continue;
        }
        return Some(format!("{}.{}.{}", &text[i + 1..a], &text[a + 1..b], patch.unwrap_or("0")));
    }
    None
}

/// A version split into its numbers and its pre-release identifiers (`1.2.3-beta.1` -> (1, 2, 3), ["beta", "1"]).
#[derive(Debug, PartialEq, Eq)]
struct Parsed<'a> {
    core: [u64; 3],
    pre: Vec<&'a str>,
}

/// `1`, `1.2`, `1.2.3`, an optional leading `v`, an optional `-pre` and an ignored `+build`; None for anything else.
fn parse(version: &str) -> Option<Parsed<'_>> {
    let v = version.trim();
    let v = v.strip_prefix(['v', 'V']).unwrap_or(v);
    let v = v.split_once('+').map_or(v, |(head, _)| head);
    let (core, pre) = match v.split_once('-') {
        Some((core, pre)) => (core, Some(pre)),
        None => (v, None),
    };
    let mut numbers = [0u64; 3];
    let parts: Vec<&str> = core.split('.').collect();
    if parts.is_empty() || parts.len() > 3 {
        return None;
    }
    for (slot, part) in numbers.iter_mut().zip(&parts) {
        if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        *slot = part.parse().ok()?;
    }
    let pre = match pre {
        Some(pre) => {
            let ids: Vec<&str> = pre.split('.').collect();
            if ids.iter().any(|id| id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric())) {
                return None;
            }
            ids
        }
        None => Vec::new(),
    };
    Some(Parsed { core: numbers, pre })
}

/// The text is a version [`compare`] can read (`1`, `1.2`, `1.2.3`, optional `v`, `-pre` and `+build`).
pub fn is_version(version: &str) -> bool {
    parse(version).is_some()
}

/// The first number of a version; None when it cannot be read.
pub fn major(version: &str) -> Option<u64> {
    parse(version).map(|v| v.core[0])
}

/// Semver order of two pre-release identifier lists (both non-empty).
fn compare_pre(a: &[&str], b: &[&str]) -> Ordering {
    for (x, y) in a.iter().zip(b) {
        let order = match (x.parse::<u64>(), y.parse::<u64>()) {
            (Ok(x), Ok(y)) => x.cmp(&y),
            (Ok(_), Err(_)) => Ordering::Less,
            (Err(_), Ok(_)) => Ordering::Greater,
            (Err(_), Err(_)) => x.cmp(y),
        };
        if order != Ordering::Equal {
            return order;
        }
    }
    a.len().cmp(&b.len())
}

/// Numeric by major, minor and patch; a pre-release sorts before its release; an unparsable version sorts lowest.
pub fn compare(a: &str, b: &str) -> Ordering {
    match (parse(a), parse(b)) {
        (None, None) => Ordering::Equal,
        (None, Some(_)) => Ordering::Less,
        (Some(_), None) => Ordering::Greater,
        (Some(x), Some(y)) => x.core.cmp(&y.core).then_with(|| match (x.pre.is_empty(), y.pre.is_empty()) {
            (true, true) => Ordering::Equal,
            (true, false) => Ordering::Greater,
            (false, true) => Ordering::Less,
            (false, false) => compare_pre(&x.pre, &y.pre),
        }),
    }
}

/// The version is at least `min`. An unreadable version never meets a minimum; an unreadable minimum gates nothing.
pub fn meets_min(version: &str, min: &str) -> bool {
    if parse(version).is_none() {
        return false;
    }
    parse(min).is_none() || compare(version, min) != Ordering::Less
}

/// An npm package name (`name` or `@scope/name`).
fn is_npm_package(name: &str) -> bool {
    let part = |p: &str| {
        !p.is_empty()
            && !p.starts_with('.')
            && p.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'.' | b'_' | b'~'))
    };
    match name.strip_prefix('@') {
        Some(scoped) => scoped.split_once('/').is_some_and(|(scope, pkg)| part(scope) && part(pkg)),
        None => part(name),
    }
}

/// `owner/repo` of a GitHub source.
fn is_github_repo(repo: &str) -> bool {
    let part = |p: &str| {
        !p.is_empty() && !p.starts_with('.') && p.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_'))
    };
    repo.split_once('/').is_some_and(|(owner, name)| part(owner) && part(name))
}

/// The URL that answers the latest version of an `update.versionSource`: `npm:<pkg>` (a scoped name keeps its `@` and
/// encodes the `/`), `github:<owner>/<repo>` (the latest release), `url:<https url>`; None for `none` and anything else.
pub fn version_source_url(source: &str) -> Option<String> {
    if let Some(pkg) = source.strip_prefix("npm:") {
        return is_npm_package(pkg).then(|| format!("https://registry.npmjs.org/{}/latest", pkg.replace('/', "%2F")));
    }
    if let Some(repo) = source.strip_prefix("github:") {
        return is_github_repo(repo).then(|| format!("https://api.github.com/repos/{repo}/releases/latest"));
    }
    if let Some(url) = source.strip_prefix("url:") {
        return (url.starts_with("https://") && url.len() > "https://".len() && !url.chars().any(char::is_whitespace))
            .then(|| url.to_string());
    }
    None
}

/// The latest version in the answer of [`version_source_url`]: `.version` for npm and url sources, `.tag_name` without a
/// leading `v` for GitHub. None when the body is not JSON or the value is not a version.
pub fn parse_latest(source: &str, body: &str) -> Option<String> {
    let json: serde_json::Value = serde_json::from_str(body).ok()?;
    let value = if source.starts_with("github:") {
        let tag = json.get("tag_name")?.as_str()?.trim();
        tag.strip_prefix(['v', 'V']).unwrap_or(tag)
    } else if source.starts_with("npm:") || source.starts_with("url:") {
        json.get("version")?.as_str()?.trim()
    } else {
        return None;
    };
    parse(value).is_some().then(|| value.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_first_keeps_the_1_2_8_boundaries() {
        assert_eq!(semver_first("token sk-ant-123 1.2.3 more").as_deref(), Some("1.2.3"));
        assert_eq!(semver_first("v1.2.3-beta.1)"), None);
        assert_eq!(semver_first("x 1.2.3-beta.").as_deref(), Some("1.2.3-beta"));
        assert_eq!(semver_first("1.2.34a 4.5.6").as_deref(), Some("4.5.6"));
    }

    #[test]
    fn prefixed_v_needs_a_token_of_its_own() {
        assert_eq!(prefixed_v("goose v1.9.2\n").as_deref(), Some("1.9.2"));
        assert_eq!(prefixed_v("dev1.2 then v3.4").as_deref(), Some("3.4.0"));
        assert_eq!(prefixed_v("v1.2x"), None);
        assert_eq!(prefixed_v("v1"), None);
    }

    #[test]
    fn pre_releases_compare_by_their_identifiers() {
        assert_eq!(compare("1.0.0-alpha", "1.0.0-alpha.1"), Ordering::Less);
        assert_eq!(compare("1.0.0-alpha.1", "1.0.0-beta"), Ordering::Less);
        assert_eq!(compare("1.0.0-beta.2", "1.0.0-beta.11"), Ordering::Less);
        assert_eq!(compare("v2.0", "2.0.0"), Ordering::Equal);
        assert_eq!(compare("1.0.0+build.5", "1.0.0"), Ordering::Equal);
        assert!(!meets_min("garbage", "0.1.0"));
        assert!(meets_min("0.1.0", "garbage"));
    }

    #[test]
    fn version_sources_reject_odd_names() {
        assert_eq!(version_source_url("npm:cline").as_deref(), Some("https://registry.npmjs.org/cline/latest"));
        assert_eq!(version_source_url("npm:../x"), None);
        assert_eq!(version_source_url("github:a"), None);
        assert_eq!(version_source_url("url:http://x"), None);
        assert_eq!(version_source_url("url:https://example.com/v.json").as_deref(), Some("https://example.com/v.json"));
        assert_eq!(parse_latest("url:https://e", r#"{"version":"2.0.0"}"#).as_deref(), Some("2.0.0"));
        assert_eq!(parse_latest("github:a/b", r#"{"tag_name":"nightly"}"#), None);
        assert_eq!(parse_latest("none", r#"{"version":"1.0.0"}"#), None);
    }
}
