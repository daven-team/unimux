//! Library normalizers (plan 08, LB-1): `snippets[]` fields, snippet and note ids unique across both arrays, and `libraryOpen`.
//! Ports of `normalizeSnippetLibraryFields`, `fixLibraryIds` and `libraryOpenOf` (src/shared/library.ts) with the
//! JavaScript semantics of [`js`]: snippet entries that are not objects stay as they are (1.2.8 keeps reading them), keys
//! are edited in place so the written text keeps their order.

use super::js;
use serde_json::{Map, Value};
use std::collections::HashSet;

/// `SNIPPET_TAG_LIMITS` (src/shared/library.ts).
const TAG_COUNT: usize = 20;
const TAG_LENGTH: usize = 40;

/// `cleanSnippetTags(raw)`: trimmed strings without leading `#`s, each at most 40 UTF-16 units, no exact repeats, at most 20;
/// None for a non-array or when nothing is left.
fn clean_snippet_tags(raw: Option<&Value>) -> Option<Value> {
    let list = raw.and_then(Value::as_array)?;
    let mut out: Vec<&str> = Vec::new();
    for value in list {
        if out.len() >= TAG_COUNT {
            break;
        }
        let Some(s) = value.as_str() else { continue };
        let tag = js::trim(js::trim(s).trim_start_matches('#'));
        if tag.is_empty() || js::len16(tag) > TAG_LENGTH || out.contains(&tag) {
            continue;
        }
        out.push(tag);
    }
    if out.is_empty() { None } else { Some(Value::Array(out.into_iter().map(Value::from).collect())) }
}

/// `normalizeSnippetLibraryFields(item)` on an object entry: an own `tags` key becomes the cleaned tags (or is removed), an
/// own `pinned` key stays only when `true`, an own `updatedAt` key stays (rounded) only when a number above 0. Other keys
/// stay untouched and in place.
pub fn normalize_snippet_fields(item: &mut Map<String, Value>) {
    if item.contains_key("tags") {
        match clean_snippet_tags(item.get("tags")) {
            Some(tags) => {
                item.insert("tags".into(), tags);
            }
            None => {
                item.shift_remove("tags");
            }
        }
    }
    if item.contains_key("pinned") && !js::is_true(item.get("pinned")) {
        item.shift_remove("pinned");
    }
    if item.contains_key("updatedAt") {
        match js::number(item.get("updatedAt")).filter(|u| u.is_finite() && *u > 0.0) {
            Some(u) => {
                item.insert("updatedAt".into(), js::num(js::round(u)));
            }
            None => {
                item.shift_remove("updatedAt");
            }
        }
    }
}

/// `fixLibraryIds(snippets, notes, newId)`: walking the snippets in order, an object whose string id a note or an earlier
/// snippet already holds gets `uid()` in the same key position; the final id counts as taken. Anything else is untouched.
pub fn fix_library_ids(snippets: &mut Vec<Value>, notes: &[Value], uid: &mut dyn FnMut() -> String) {
    let mut taken: HashSet<String> =
        notes.iter().filter_map(|n| n.get("id").and_then(Value::as_str)).map(str::to_string).collect();
    for item in snippets.iter_mut() {
        let Some(o) = item.as_object_mut() else { continue };
        let Some(id) = o.get("id").and_then(Value::as_str) else { continue };
        if taken.insert(id.to_string()) {
            continue;
        }
        let next = uid();
        taken.insert(next.clone());
        o.insert("id".into(), Value::from(next));
    }
}

/// `libraryOpenOf(raw)`: a saved boolean `libraryOpen` wins; else open when 1.2.8's `snippetsOpen` is absent or `true`, or
/// its `notesOpen` is `true`.
pub fn normalize_library_open(raw: &Value) -> Value {
    if let Some(open) = raw.get("libraryOpen").and_then(Value::as_bool) {
        return Value::Bool(open);
    }
    let snippets = raw.get("snippetsOpen");
    Value::Bool(snippets.is_none() || js::is_true(snippets) || js::is_true(raw.get("notesOpen")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn library_open_follows_the_1_2_8_flags() {
        for (raw, open) in [
            (json!({}), true),
            (json!({"snippetsOpen": false}), false),
            (json!({"snippetsOpen": false, "notesOpen": true}), true),
            (json!({"snippetsOpen": null, "notesOpen": "yes"}), false),
            (json!({"snippetsOpen": true, "libraryOpen": false}), false),
            (json!({"snippetsOpen": false, "libraryOpen": "x"}), false),
        ] {
            assert_eq!(normalize_library_open(&raw), json!(open), "{raw}");
        }
    }

    #[test]
    fn colliding_snippet_ids_get_new_ids_in_order() {
        let mut n = 0;
        let mut uid = || {
            n += 1;
            format!("new-{n}")
        };
        let mut snippets = vec![json!({"id": "a"}), json!({"id": "n1"}), json!({"id": "a"}), json!(null), json!({"id": 5})];
        fix_library_ids(&mut snippets, &[json!({"id": "n1"})], &mut uid);
        assert_eq!(
            snippets,
            vec![json!({"id": "a"}), json!({"id": "new-1"}), json!({"id": "new-2"}), json!(null), json!({"id": 5})]
        );
    }

    #[test]
    fn snippet_fields_are_cleaned_in_place() {
        let mut item = json!({"id": "s", "tags": [" #Ops ", "Ops", "", 7, "#", "a".repeat(41), "db"], "pinned": "true", "updatedAt": 1.5, "x": 1})
            .as_object().unwrap().clone();
        normalize_snippet_fields(&mut item);
        assert_eq!(Value::Object(item), json!({"id": "s", "tags": ["Ops", "db"], "updatedAt": 2, "x": 1}));
    }
}
