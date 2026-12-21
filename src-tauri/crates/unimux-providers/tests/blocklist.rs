use unimux_providers::blocklist::{BlockEntry, blocked, embedded, parse, satisfies};

#[test]
fn ranges_match_versions() {
    assert!(satisfies(">=1.2.0 <1.3.0", "1.2.5"));
    assert!(!satisfies(">=1.2.0 <1.3.0", "1.3.0"));
    assert!(satisfies("=0.9.0 || =0.9.2", "0.9.2"));
    assert!(satisfies("*", "5.0.0"));
    assert!(!satisfies("<1.0.0", "not-a-version"));
}

#[test]
fn parses_and_finds_blocked_versions() {
    let entries = parse(
        r#"{"version":1,"entries":[{"provider":"gemini","versions":"<0.9.0","reason":"broken ACP","since":"2026-12-01"}]}"#,
    )
    .unwrap();
    assert_eq!(blocked(&entries, "gemini", "0.8.4").map(|e: &BlockEntry| e.reason.as_str()), Some("broken ACP"));
    assert!(blocked(&entries, "gemini", "0.9.0").is_none());
    assert!(blocked(&entries, "qwen", "0.1.0").is_none());
    assert!(parse("[]").is_err());
    assert!(embedded().iter().all(|e| unimux_providers::registry().get(&e.provider).is_some()));
}
