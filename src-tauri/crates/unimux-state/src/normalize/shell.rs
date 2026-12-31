//! Shell settings normalizers (plan 03, SH-0 and SH-1): `settings.appMode` (`normalize_app_mode`) and `settings.railPins` (`normalize_rail_pins`).

use serde_json::{Map, Value};

use super::js;

/// `normalizeAppMode` (src/shared/appMode.ts): exactly `"agent"` stays `"agent"`, anything else (absent, other case, padded,
/// not a string) is `"cli"`.
pub fn normalize_app_mode(v: Option<&Value>) -> Value {
    match v {
        Some(Value::String(s)) if s == "agent" => Value::from("agent"),
        _ => Value::from("cli"),
    }
}

/// `RAIL_PAGES` (src/shared/sidebarPanels.ts): every rail page id and its mode, in rail order (a TS test reads this table).
pub const RAIL_PAGES: [(&str, &str); 18] = [
    ("projects", "cli"),
    ("agents", "agent"),
    ("files", "both"),
    ("git", "both"),
    ("db", "both"),
    ("ssh", "both"),
    ("monitor", "cli"),
    ("waiting", "cli"),
    ("library", "both"),
    ("threads", "both"),
    ("agentFiles", "both"),
    ("dashboard", "both"),
    ("usage", "both"),
    ("schedule", "both"),
    ("workflows", "both"),
    ("skills", "both"),
    ("gallery", "agent"),
    ("mcpServers", "both"),
];

/// `railHome`: the fixed first tile of a mode's rail.
pub fn rail_home(mode: &str) -> &'static str {
    if mode == "agent" { "agents" } else { "projects" }
}

/// `normalizeRailPins`: per mode (`cli`, then `agent`) only own boolean values of that mode's pages other than its home, in
/// `RAIL_PAGES` order; `cli.monitor` / `cli.waiting` are `true` exactly when the normalized `sidePanels` has them on (the
/// stored value is ignored). An empty mode is left out; `None` when both are empty.
pub fn normalize_rail_pins(v: Option<&Value>, side_panels: Option<&Value>) -> Option<Value> {
    let mut out = Map::new();
    for mode in ["cli", "agent"] {
        let raw = js::get(v, mode);
        let mut map = Map::new();
        for (id, page_mode) in RAIL_PAGES {
            if (page_mode != mode && page_mode != "both") || id == rail_home(mode) {
                continue;
            }
            if mode == "cli" && (id == "monitor" || id == "waiting") {
                if js::is_true(js::get(side_panels, id)) {
                    map.insert(id.into(), Value::Bool(true));
                }
                continue;
            }
            if let Some(Value::Bool(b)) = js::get(raw, id) {
                map.insert(id.into(), Value::Bool(*b));
            }
        }
        if !map.is_empty() {
            out.insert(mode.into(), Value::Object(map));
        }
    }
    (!out.is_empty()).then_some(Value::Object(out))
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

    #[test]
    fn rail_pins_follow_the_ts_rules() {
        use serde_json::json;
        let pins = json!({"agent": {"git": false, "files": true, "projects": true, "monitor": true}, "cli": {"db": "yes", "git": false}});
        assert_eq!(
            normalize_rail_pins(Some(&pins), None),
            Some(json!({"cli": {"git": false}, "agent": {"files": true, "git": false}}))
        );
        assert_eq!(normalize_rail_pins(None, Some(&json!({"monitor": true}))), Some(json!({"cli": {"monitor": true}})));
        let stale = json!({"cli": {"monitor": true, "waiting": true}});
        assert_eq!(normalize_rail_pins(Some(&stale), Some(&json!({"waiting": true}))), Some(json!({"cli": {"waiting": true}})));
        assert_eq!(normalize_rail_pins(Some(&json!({"cli": {}})), None), None);
    }
}
