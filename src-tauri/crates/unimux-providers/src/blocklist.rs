//! Provider versions known to be broken: the embedded list (`resources/provider-blocklist.json`, shipped with the app) and
//! the reading of the online copy of the same file. A blocked version keeps its CLI cell but needs an update before the
//! Providers page calls it ready and before Agent mode starts it.
//!
//! File format: `{ "version": 1, "entries": [{ "provider", "versions", "reason", "since" }] }`. `versions` is a range:
//! alternatives split by `||`, each a space-separated list of comparators `(<|<=|>|>=|=)?X.Y.Z` that must all hold; `*`
//! matches every version.

use std::cmp::Ordering;
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

use crate::version::{compare, is_version};

/// One blocked version range of one provider.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockEntry {
    pub provider: String,
    pub versions: String,
    pub reason: String,
    pub since: String,
}

#[derive(Deserialize)]
struct BlockFile {
    version: u64,
    entries: Vec<BlockEntry>,
}

const EMBEDDED: &str = include_str!("../../../../resources/provider-blocklist.json");

/// The list shipped with this build (parsed once).
pub fn embedded() -> &'static [BlockEntry] {
    static LIST: OnceLock<Vec<BlockEntry>> = OnceLock::new();
    LIST.get_or_init(|| parse(EMBEDDED).expect("resources/provider-blocklist.json is a valid blocklist"))
}

/// A blocklist file. Err for anything that is not `{ "version": <n >= 1>, "entries": [...] }` or has an entry whose range
/// cannot be read (a broken online copy is never half used).
pub fn parse(json: &str) -> Result<Vec<BlockEntry>, String> {
    let file: BlockFile = serde_json::from_str(json).map_err(|e| format!("blocklist: {e}"))?;
    if file.version < 1 {
        return Err(format!("blocklist: unsupported version {}", file.version));
    }
    for entry in &file.entries {
        if entry.provider.trim().is_empty() {
            return Err("blocklist: entry without a provider".into());
        }
        if !is_range(&entry.versions) {
            return Err(format!("blocklist: unreadable range {:?} for {}", entry.versions, entry.provider));
        }
    }
    Ok(file.entries)
}

/// The first entry of `provider` whose range holds the version.
pub fn blocked<'a>(entries: &'a [BlockEntry], provider: &str, version: &str) -> Option<&'a BlockEntry> {
    entries.iter().find(|e| e.provider == provider && satisfies(&e.versions, version))
}

#[derive(Clone, Copy)]
enum Op {
    Lt,
    Le,
    Gt,
    Ge,
    Eq,
}

/// One comparator (`>=1.2.0`, `1.2.0`); None when it cannot be read.
fn comparator(text: &str) -> Option<(Op, &str)> {
    let (op, rest) = if let Some(r) = text.strip_prefix("<=") {
        (Op::Le, r)
    } else if let Some(r) = text.strip_prefix(">=") {
        (Op::Ge, r)
    } else if let Some(r) = text.strip_prefix('<') {
        (Op::Lt, r)
    } else if let Some(r) = text.strip_prefix('>') {
        (Op::Gt, r)
    } else if let Some(r) = text.strip_prefix('=') {
        (Op::Eq, r)
    } else {
        (Op::Eq, text)
    };
    is_version(rest).then_some((op, rest))
}

/// The comparators of one alternative; None when one of them cannot be read or there are none.
fn alternative(text: &str) -> Option<Vec<Option<(Op, &str)>>> {
    let parts: Vec<&str> = text.split_whitespace().collect();
    if parts.is_empty() {
        return None;
    }
    if parts == ["*"] {
        return Some(vec![None]);
    }
    parts.into_iter().map(|p| comparator(p).map(Some)).collect()
}

fn is_range(range: &str) -> bool {
    range.split("||").all(|alt| alternative(alt).is_some())
}

/// The version lies in the range (see the module docs for the grammar). A version that cannot be read lies in no range;
/// an alternative that cannot be read matches nothing.
pub fn satisfies(range: &str, version: &str) -> bool {
    if !is_version(version) {
        return false;
    }
    range.split("||").any(|alt| {
        alternative(alt).is_some_and(|comparators| {
            comparators.into_iter().all(|c| match c {
                None => true,
                Some((op, bound)) => {
                    let order = compare(version, bound);
                    match op {
                        Op::Lt => order == Ordering::Less,
                        Op::Le => order != Ordering::Greater,
                        Op::Gt => order == Ordering::Greater,
                        Op::Ge => order != Ordering::Less,
                        Op::Eq => order == Ordering::Equal,
                    }
                }
            })
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn odd_ranges_match_nothing_and_fail_to_parse() {
        assert!(!satisfies("", "1.0.0"));
        assert!(!satisfies("~1.0.0", "1.0.0"));
        assert!(satisfies("1.0.0", "1.0.0"));
        assert!(satisfies("<=1.0.0 || >2.0.0", "2.0.1"));
        assert!(!satisfies("<=1.0.0 || >2.0.0", "1.5.0"));
        assert!(satisfies("<1.0.0", "1.0.0-beta.1"));
        assert!(parse(r#"{"version":1,"entries":[{"provider":"qwen","versions":"^1","reason":"r","since":"s"}]}"#).is_err());
        assert!(parse(r#"{"version":0,"entries":[]}"#).is_err());
        assert!(parse(r#"{"entries":[]}"#).is_err());
    }
}
