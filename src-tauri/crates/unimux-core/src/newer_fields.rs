//! Fields that 1.3.0 does not know: it leaves them out of a list when it saves it. They lie a second time in
//! `<name>.newer.json` beside the file, which it never touches, and what is missing in the list comes back from there.
use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use crate::json_file::write_private_file;

type Kept = BTreeMap<String, Map<String, Value>>;

fn copy_of(file: &Path) -> PathBuf {
    file.with_extension("newer.json")
}

/// Keeps the fields by the `id` of their entry. Before the list itself is written, which must not happen when this fails: a
/// field that is in the copy and not in the list counts as lost.
pub fn keep(file: &Path, fields: impl Iterator<Item = (String, Map<String, Value>)>) -> io::Result<()> {
    let copy = copy_of(file);
    let fields: Kept = fields.filter(|(_, fields)| !fields.is_empty()).collect();
    if fields.is_empty() {
        return match std::fs::remove_file(&copy) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        };
    }
    let text = serde_json::to_string(&fields)?;
    if std::fs::read_to_string(&copy).is_ok_and(|saved| saved == text) {
        return Ok(());
    }
    write_private_file(&copy, &text)
}

/// Puts back what an older version left out of `entries`, the list of `file` as it was read.
pub fn put_back(file: &Path, entries: &mut [Value]) {
    let kept = std::fs::read(copy_of(file)).ok().and_then(|bytes| serde_json::from_slice::<Kept>(&bytes).ok());
    let Some(mut kept) = kept else { return };
    for entry in entries.iter_mut().filter_map(Value::as_object_mut) {
        let fields = entry.get("id").and_then(Value::as_str).and_then(|id| kept.remove(id));
        for (name, value) in fields.into_iter().flatten() {
            entry.entry(name).or_insert(value);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_field_that_is_missing_comes_back_and_one_that_was_taken_away_does_not() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("list.json");
        let fields = |list: Value| -> Vec<(String, Map<String, Value>)> { serde_json::from_value(list).unwrap() };
        let read = || {
            let mut list = [json!({ "id": "a", "x": 1 }), json!({ "id": "b" }), json!(7)];
            put_back(&file, &mut list);
            list
        };
        keep(&file, fields(json!([["a", { "x": 9, "y": 2 }], ["b", {}], ["gone", { "y": 3 }]])).into_iter()).unwrap();
        assert_eq!(read(), [json!({ "id": "a", "x": 1, "y": 2 }), json!({ "id": "b" }), json!(7)]);
        keep(&file, fields(json!([["a", {}]])).into_iter()).unwrap();
        assert_eq!(read()[0], json!({ "id": "a", "x": 1 }));
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }
}
