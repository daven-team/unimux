use std::cmp::Ordering;
use unimux_providers::registry;
use unimux_providers::version::{compare, meets_min, parse_latest, parse_version, version_source_url};

#[test]
fn parses_versions_per_descriptor() {
    let claude = registry().get("claude").unwrap();
    assert_eq!(parse_version(claude, "2.1.211 (Claude Code)\n").as_deref(), Some("2.1.211"));
    let codex = registry().get("codex").unwrap();
    assert_eq!(parse_version(codex, "codex-cli 0.46.0").as_deref(), Some("0.46.0"));
    let mut pv = registry().get("goose").unwrap().clone();
    pv.version_parse = unimux_providers::VersionParse::PrefixedV;
    assert_eq!(parse_version(&pv, "goose v1.9").as_deref(), Some("1.9.0"));
    assert_eq!(parse_version(&pv, "no version here"), None);
}

#[test]
fn compares_and_gates_versions() {
    assert_eq!(compare("1.10.0", "1.9.9"), Ordering::Greater);
    assert_eq!(compare("1.2.0-beta.1", "1.2.0"), Ordering::Less);
    assert_eq!(compare("garbage", "0.0.1"), Ordering::Less);
    assert!(meets_min("0.12.0", "0.12.0"));
    assert!(!meets_min("0.11.9", "0.12.0"));
}

#[test]
fn version_sources_map_to_urls_and_parse() {
    assert_eq!(
        version_source_url("npm:@google/gemini-cli").as_deref(),
        Some("https://registry.npmjs.org/@google%2Fgemini-cli/latest")
    );
    assert_eq!(
        version_source_url("github:block/goose").as_deref(),
        Some("https://api.github.com/repos/block/goose/releases/latest")
    );
    assert_eq!(version_source_url("none"), None);
    assert_eq!(parse_latest("npm:x", r#"{"name":"x","version":"1.2.3"}"#).as_deref(), Some("1.2.3"));
    assert_eq!(parse_latest("github:a/b", r#"{"tag_name":"v1.9.0"}"#).as_deref(), Some("1.9.0"));
    assert_eq!(parse_latest("npm:x", "not json"), None);
}
