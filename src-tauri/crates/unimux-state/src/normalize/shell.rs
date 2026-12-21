//! Shell settings normalizers (plan 03, SH-0 and SH-1): `settings.appMode` (`normalize_app_mode`) and `settings.railPins` (`normalize_rail_pins`).

use serde_json::Value;

/// `normalizeAppMode` (src/shared/appMode.ts): exactly `"agent"` stays `"agent"`, anything else (absent, other case, padded,
/// not a string) is `"cli"`.
pub fn normalize_app_mode(v: Option<&Value>) -> Value {
    match v {
        Some(Value::String(s)) if s == "agent" => Value::from("agent"),
        _ => Value::from("cli"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_mode_is_cli_unless_exactly_agent() {
        use serde_json::json;
        assert_eq!(normalize_app_mode(Some(&json!("agent"))), json!("agent"));
        for bad in [json!("Agent"), json!(1), json!(null), json!({})] {
            assert_eq!(normalize_app_mode(Some(&bad)), json!("cli"));
        }
        assert_eq!(normalize_app_mode(None), json!("cli"));
    }
}
