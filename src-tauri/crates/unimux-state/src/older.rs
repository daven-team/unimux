//! What 1.3.0 and older do not know and leave out when they save: state.json has it a second time under [`KEY`], which they
//! keep as it is, and a start of this version puts back what is missing. The state in memory never has the copy.
use serde_json::{Map, Value, json};

/// A list of `[path, value]`.
const KEY: &str = "newer";

/// `*`: every key there.
const PATHS: [&[&str]; 14] = [
    &["settings", "accountSwitch", "groups"],
    &["settings", "accountSwitch", "group"],
    &["settings", "accountSwitch", "sessions"],
    &["settings", "agentMode", "agents", "*", "accountGroup"],
    &["settings", "agentMode", "agents", "*", "hidesResults"],
    &["settings", "railPins", "*", "agentFiles"],
    &["settings", "shortcuts", "quick.ask"],
    &["settings", "shortcuts", "terminals.search"],
    &["settings", "shortcuts", "cell.previous"],
    &["settings", "shortcuts", "cell.spotlight"],
    &["settings", "shortcuts", "prompts.recent"],
    &["settings", "shortcuts", "terminal.copyLast"],
    &["settings", "shortcuts", "terminal.prevCommand"],
    &["settings", "shortcuts", "terminal.nextCommand"],
];

fn collect(value: &Value, path: &[&str], at: &mut Vec<String>, out: &mut Vec<Value>) {
    let Some((key, rest)) = path.split_first() else { return out.push(json!([at, value])) };
    for (name, inner) in value.as_object().into_iter().flatten().filter(|(name, _)| *key == "*" || name == key) {
        at.push(name.clone());
        collect(inner, rest, at, out);
        at.pop();
    }
}

/// `state` with the copy; `None` when it has nothing that needs one.
pub(crate) fn with_copy(state: &Value) -> Option<Value> {
    let mut copy = Vec::new();
    for path in PATHS {
        collect(state, path, &mut Vec::new(), &mut copy);
    }
    // The other models of the hearing are of 1.3.0.
    if state.pointer("/settings/voice/hearModel").is_some_and(|model| model == "quick") {
        copy.push(json!([["settings", "voice", "hearModel"], "quick"]));
    }
    if copy.is_empty() {
        return None;
    }
    let mut state = state.clone();
    state.as_object_mut()?.insert(KEY.into(), Value::Array(copy));
    Some(state)
}

/// Puts back what an older version left out. This version always writes both, so what is missing it did not take away.
pub(crate) fn restore(raw: &mut Value) {
    let Some(Value::Array(copy)) = raw.as_object_mut().and_then(|state| state.shift_remove(KEY)) else { return };
    for entry in copy {
        let Ok((path, value)) = serde_json::from_value::<(Vec<String>, Value)>(entry) else { continue };
        let Some((name, parents)) = path.split_last() else { continue };
        let place = parents.iter().try_fold(&mut *raw, |at, key| {
            Some(at.as_object_mut()?.entry(key.as_str()).or_insert_with(|| Value::Object(Map::new())))
        });
        if let Some(place) = place.and_then(Value::as_object_mut) {
            place.entry(name.as_str()).or_insert(value);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state() -> Value {
        json!({ "version": 1, "projects": [], "settings": {
            "accountSwitch": { "enabled": true, "groups": [{ "id": "g" }], "group": { "claude": "g" }, "sessions": "ask" },
            "agentMode": { "agents": { "unimux:a": { "accountGroup": "g", "hidesResults": true, "onLimit": "resume" } } },
            "railPins": { "agent": { "agentFiles": true, "usage": true } },
            "voice": { "hearModel": "quick" },
            "shortcuts": { "quick.ask": null, "terminal.new": "Ctrl+Alt+N" },
        } })
    }

    #[test]
    fn what_an_older_version_leaves_out_comes_back() {
        let mut saved = with_copy(&state()).unwrap();
        let settings = &mut saved["settings"];
        settings["accountSwitch"] = json!({ "enabled": false });
        settings["agentMode"]["agents"] = json!({ "unimux:a": { "onLimit": "resume" } });
        settings["shortcuts"] = json!({ "terminal.new": "Ctrl+Alt+M" });
        for key in ["railPins", "voice"] {
            settings.as_object_mut().unwrap().remove(key);
        }
        restore(&mut saved);
        let mut wanted = state();
        wanted["settings"]["accountSwitch"]["enabled"] = json!(false);
        wanted["settings"]["shortcuts"]["terminal.new"] = json!("Ctrl+Alt+M");
        wanted["settings"]["railPins"] = json!({ "agent": { "agentFiles": true } });
        assert_eq!(saved, wanted, "and what it changed stays");
    }

    #[test]
    fn what_the_user_takes_away_here_stays_away() {
        let mut now = state();
        now["settings"]["accountSwitch"].as_object_mut().unwrap().remove("groups");
        let mut saved = with_copy(&now).unwrap();
        restore(&mut saved);
        assert_eq!(saved, now);
        assert_eq!(with_copy(&json!({ "version": 1, "settings": { "shortcuts": {} } })), None);
    }

    #[test]
    fn a_copy_that_is_broken_does_no_harm() {
        for copy in [json!(7), json!([[], [[], 1], [["settings", "language", "x"], 1], [["settings"]]])] {
            let mut raw = json!({ "settings": { "language": "en" }, "newer": copy });
            restore(&mut raw);
            assert_eq!(raw, json!({ "settings": { "language": "en" } }));
        }
    }
}
