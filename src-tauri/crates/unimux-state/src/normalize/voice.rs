//! Voice settings normalizer: `settings.voice` (`normalize_voice`), the twin of `normalizeVoice` in `src/shared/voice.ts`.

use serde_json::{Map, Value, json};

use super::js;

const TEXTS: [(&str, &[&str]); 3] = [
    ("hearModel", &["quick", "parakeet-ultra", "parakeet-redux"]),
    ("speaker", &["f1", "f2", "m1", "m2"]),
    ("mode", &["hold", "free"]),
];
const SPEEDS: [f64; 5] = [0.75, 1.0, 1.25, 1.5, 2.0];
const PAUSES: [f64; 3] = [800.0, 1200.0, 2000.0];
const TALK_KEYS: [&str; 3] = ["Ctrl+Shift+Space", "Ctrl+Shift+F9", "Ctrl+Shift+F10"];
/// `auto` and `LANGUAGES` of src/shared/languages.ts.
const SPOKEN: [&str; 7] = ["auto", "en", "pl", "de", "es", "fr", "pt"];
const MAX_MICROPHONE_ID: usize = 200;
const MAX_MICROPHONE_LABEL: usize = 120;

/// `settings.voice`: only known keys with one of their values. Not an object, or nothing valid, is `None` (the key stays absent).
pub fn normalize_voice(v: Option<&Value>) -> Option<Value> {
    let r = js::record(v)?;
    let mut out = Map::new();
    let one_of = |key: &str, list: &[&str]| js::string(r.get(key)).filter(|s| list.contains(s)).map(Value::from);
    let number_of = |key: &str, list: &[f64]| js::number(r.get(key)).filter(|n| list.contains(n)).map(js::num);
    let mut put = |key: &str, value: Option<Value>| {
        if let Some(value) = value {
            out.insert(key.into(), value);
        }
    };
    for (key, list) in TEXTS {
        put(key, one_of(key, list));
    }
    put("speed", number_of("speed", &SPEEDS));
    put("pauseMs", number_of("pauseMs", &PAUSES));
    put("microphone", microphone(r.get("microphone")));
    put("talkKey", one_of("talkKey", &TALK_KEYS));
    put("language", one_of("language", &SPOKEN));
    (!out.is_empty()).then_some(Value::Object(out))
}

/// A chosen microphone: an id of 1 to 200 characters and a name, cut to 120.
fn microphone(v: Option<&Value>) -> Option<Value> {
    let r = js::record(v)?;
    let id = js::string(r.get("id")).filter(|id| (1..=MAX_MICROPHONE_ID).contains(&js::len16(id)))?;
    let label = js::string(r.get("label"))?;
    Some(json!({"id": id, "label": js::slice16(label, MAX_MICROPHONE_LABEL)}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn voice_matches_the_ts_rules() {
        let whole = json!({"hearModel": "parakeet-redux", "speaker": "m2", "mode": "free", "speed": 1.25, "pauseMs": 800,
            "microphone": {"id": "a", "label": "Headset"}, "talkKey": "Ctrl+Shift+F9", "language": "auto"});
        for (input, out) in [
            (json!(null), None),
            (json!([]), None),
            (json!({}), None),
            (
                json!({"hearModel": "whisper", "speaker": 1, "mode": "always", "speed": 3, "pauseMs": 801, "talkKey": "Ctrl+A"}),
                None,
            ),
            (whole.clone(), Some(whole)),
            (json!({"speed": "1", "speaker": "f2", "extra": 1}), Some(json!({"speaker": "f2"}))),
            (json!({"speed": 1.0}), Some(json!({"speed": 1}))),
            (json!({"language": "pt"}), Some(json!({"language": "pt"}))),
            (json!({"hearModel": "quick"}), Some(json!({"hearModel": "quick"}))),
            (json!({"language": "uk"}), None),
            (json!({"microphone": {"id": "", "label": "x"}}), None),
            (json!({"microphone": {"id": "x".repeat(201), "label": "x"}}), None),
            (json!({"microphone": {"id": "x"}}), None),
            (
                json!({"microphone": {"id": "x", "label": "y".repeat(130), "extra": 1}}),
                Some(json!({"microphone": {"id": "x", "label": "y".repeat(120)}})),
            ),
        ] {
            assert_eq!(normalize_voice(Some(&input)), out, "{input}");
        }
        assert_eq!(normalize_voice(None), None);
    }
}
