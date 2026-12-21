//! The rich 1.2.8 seed of the restart-with-existing-data harness (test/fixtures/state-1.2.8-rich.json, scripts/
//! verify-restart-existing-data.mjs) goes through the Rust normalizer without losing or changing anything it holds.

use serde_json::Value;
use unimux_state::normalize::{Normalizer, Platform, StateNormalizer};

/// Every value of `want` is in `got` (numbers compared as f64: the normalizer writes JS numbers).
fn missing(want: &Value, got: &Value, path: &str, out: &mut Vec<String>) {
    match (want, got) {
        (Value::Object(w), Value::Object(g)) => {
            for (key, value) in w {
                let at = if path.is_empty() { key.clone() } else { format!("{path}.{key}") };
                match g.get(key) {
                    Some(other) => missing(value, other, &at, out),
                    None => out.push(at),
                }
            }
        }
        (Value::Array(w), Value::Array(g)) => {
            for (i, value) in w.iter().enumerate() {
                let at = format!("{path}[{i}]");
                match g.get(i) {
                    Some(other) => missing(value, other, &at, out),
                    None => out.push(at),
                }
            }
        }
        (Value::Number(w), Value::Number(g)) => {
            if w.as_f64() != g.as_f64() {
                out.push(path.to_string());
            }
        }
        _ => {
            if want != got {
                out.push(path.to_string());
            }
        }
    }
}

#[test]
fn rich_1_2_8_seed_survives_the_rust_normalizer() {
    let raw =
        std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../test/fixtures/state-1.2.8-rich.json")).unwrap();
    let filled =
        raw.replace("${PROJECT_A}", r"C:\\work\\a").replace("${PROJECT_B}", r"C:\\work\\b").replace("${DATA}", r"C:\\work\\data");
    let seed: Value = serde_json::from_str(&filled).unwrap();
    let out = StateNormalizer.normalize(seed.clone(), Platform::Win32).expect("a state");
    let mut problems = Vec::new();
    missing(&seed, &out, "", &mut problems);
    // 1.3.0 rewrites `snippetsOpen` on purpose: the Library replaced the Snippets panel, `snippetsOpen` is written `false` and
    // `notesOpen` follows `libraryOpen` (normalize::library::normalize_library_open).
    // Snippet ids a note or an earlier snippet holds are drawn again (normalize::library::fix_library_ids): the first 20
    // snippets of the seed hold note ids, the last 3 share one id (scripts/restart-checks/library-seed.mjs).
    let mut rewritten: Vec<String> = (0..20).chain(198..200).map(|i| format!("snippets[{i}].id")).collect();
    rewritten.push("snippetsOpen".to_string());
    problems.sort();
    rewritten.sort();
    assert_eq!(problems, rewritten);
    assert_eq!((&seed["snippetsOpen"], &seed["notesOpen"]), (&Value::Bool(true), &Value::Bool(true)));
    assert_eq!(
        (&out["libraryOpen"], &out["notesOpen"], &out["snippetsOpen"]),
        (&Value::Bool(true), &Value::Bool(true), &Value::Bool(false))
    );
}
