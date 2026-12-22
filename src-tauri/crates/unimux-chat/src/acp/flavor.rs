//! What differs between ACP agents. Only the generic rules so far: which of an agent's session modes stands for a
//! permission level.
use crate::adapter::PermissionLevel;

/// Mode names per level, best first, compared without case and separators. An agent's own default comes before `ask`:
/// for some agents that is a mode that only answers questions.
const ASK: &[&str] = &["default", "approve", "manual", "agent", "normal", "ask"];
const AUTO: &[&str] = &["acceptedits", "autoedit", "smartapprove", "auto"];
const FULL: &[&str] = &["bypasspermissions", "yolo", "fullaccess", "autopilot", "bypass", "auto"];

/// The mode to select for `level` among the `offered` ids. A level the agent has no mode for gets the next stricter one;
/// None leaves the agent in its own mode (it still asks through permission requests).
pub fn mode_for<'a>(level: PermissionLevel, offered: &'a [String]) -> Option<&'a str> {
    // Some agents use URLs ("https://.../session-modes#agent").
    let name = |id: &str| -> String {
        let last = id.rsplit(['#', '/']).next().unwrap_or(id);
        last.chars().filter(char::is_ascii_alphanumeric).map(|c| c.to_ascii_lowercase()).collect()
    };
    let levels: &[&[&str]] = match level {
        PermissionLevel::Ask => &[ASK],
        PermissionLevel::Auto => &[AUTO, ASK],
        PermissionLevel::Full => &[FULL, AUTO, ASK],
    };
    levels.iter().flat_map(|names| names.iter()).find_map(|n| offered.iter().find(|id| name(id) == *n)).map(String::as_str)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn levels_pick_a_mode_or_a_stricter_one() {
        let pick = |level, ids: &[&str]| {
            let ids: Vec<String> = ids.iter().map(|s| s.to_string()).collect();
            mode_for(level, &ids).map(str::to_string)
        };
        use PermissionLevel::{Ask, Auto, Full};
        let four = ["plan", "default", "auto-edit", "yolo"];
        assert_eq!([Ask, Auto, Full].map(|l| pick(l, &four).unwrap()), ["default", "auto-edit", "yolo"]);
        assert_eq!([Ask, Auto, Full].map(|l| pick(l, &["ask", "auto"]).unwrap()), ["ask", "auto", "auto"]);
        assert_eq!(pick(Ask, &["ask", "plan", "agent"]).as_deref(), Some("agent"));
        assert_eq!(pick(Full, &["https://x.dev/modes#agent", "https://x.dev/modes#plan"]).unwrap(), "https://x.dev/modes#agent");
        assert_eq!(pick(Full, &["build", "plan"]), None);
    }
}
