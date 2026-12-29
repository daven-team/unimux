//! Appearance settings normalizer (plan 02, CL-2): `settings.appearance` (`normalize_appearance`), the twin of
//! `normalizeAppearance` in `src/shared/appearance.ts`.

use serde_json::{Map, Value};

use super::js;

const MIN_GAP: f64 = 6.0;
const MAX_GAP: f64 = 16.0;

/// `settings.appearance`: `cellGap` only when a finite number, rounded to the nearest even integer (halves up,
/// `Math.round(n / 2) * 2`) and clamped to 6..16; `density` only when `"comfortable"` or `"compact"`,
/// `theme` only when `"system"`, `"light"` or `"dark"`; `startAnimation` and `movingFaces` only when `false`; other keys dropped.
/// Not an object, or nothing valid, is `None` (the key stays absent).
pub fn normalize_appearance(v: Option<&Value>) -> Option<Value> {
    let r = js::record(v)?;
    let mut out = Map::new();
    if let Some(n) = js::number(r.get("cellGap")).filter(|n| n.is_finite()) {
        out.insert("cellGap".into(), js::num((js::round(n / 2.0) * 2.0).clamp(MIN_GAP, MAX_GAP)));
    }
    if let Some(d) = js::string(r.get("density")).filter(|d| *d == "comfortable" || *d == "compact") {
        out.insert("density".into(), Value::from(d));
    }
    if let Some(t) = js::string(r.get("theme")).filter(|t| ["system", "light", "dark"].contains(t)) {
        out.insert("theme".into(), Value::from(t));
    }
    for key in ["startAnimation", "movingFaces"] {
        if js::boolean(r.get(key)) == Some(false) {
            out.insert(key.into(), Value::Bool(false));
        }
    }
    (!out.is_empty()).then_some(Value::Object(out))
}

#[cfg(test)]
mod tests {
    use super::normalize_appearance;
    use serde_json::json;
    #[test]
    fn appearance_matches_the_ts_rules() {
        for (input, out) in [
            (json!(null), None),
            (json!({}), None),
            (json!({"cellGap": "12"}), None),
            (json!({"density": "tiny"}), None),
            (json!({"cellGap": 12, "density": "compact"}), Some(json!({"cellGap": 12, "density": "compact"}))),
            (json!({"cellGap": 3}), Some(json!({"cellGap": 6}))),
            (json!({"cellGap": 40.6}), Some(json!({"cellGap": 16}))),
            (json!({"cellGap": 11}), Some(json!({"cellGap": 12}))),
            (json!({"cellGap": 9.4}), Some(json!({"cellGap": 10}))),
            (json!({"theme": "light"}), Some(json!({"theme": "light"}))),
            (json!({"theme": "navy"}), None),
            (
                json!({"startAnimation": false, "movingFaces": false}),
                Some(json!({"startAnimation": false, "movingFaces": false})),
            ),
            (json!({"startAnimation": true, "movingFaces": 0}), None),
            (json!({"cellGap": 8, "extra": 1}), Some(json!({"cellGap": 8}))),
        ] {
            assert_eq!(normalize_appearance(Some(&input)), out, "{input}");
        }
        assert_eq!(normalize_appearance(None), None);
    }
}
