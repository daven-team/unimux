//! What differs between ACP agents: the table of [`flavor_for`], which of an agent's session modes stands for a permission
//! level, and Grok's billing answer.
//!
//! Only the agents of `test/fixtures/acp` were recorded, without a sign-in. What the table says about the others comes from
//! their documentation; a recording corrects it here.
use std::time::Duration;

use serde_json::Value;

use crate::adapter::PermissionLevel;
use crate::event::LimitWindow;

/// How a message sent during a turn reaches the agent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SteerSupport {
    /// The agent takes it into the running prompt. No agent has it yet: no such exchange was recorded, so the client treats
    /// it like `Deferred`.
    Native,
    /// The client holds it and sends it as the next prompt of the same turn.
    Deferred,
    /// The service queues it for the next turn.
    None,
}

/// Where the usage of a turn comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UsageSource {
    None,
    /// ACP `usage_update`s, for what the agent puts in them.
    AcpUsage,
    /// The cost the agent reports in its `usage_update`s.
    ReportedCost,
    /// Grok's account credits ([`AcpFlavor::ext_limits`]); its turns name no tokens.
    XaiBilling,
}

/// The rules of one agent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AcpFlavor {
    /// `session/load` errors that mean the agent forgot the session: the thread goes on in a new one. By default the code ACP
    /// has for it (-32002).
    pub lost_session_codes: &'static [i64],
    /// A session that offers an empty model list belongs to nobody who is signed in.
    pub signed_out_when_no_models: bool,
    /// The agent also answers `authRequired` while it is offline: the waits before each further try.
    pub auth_recheck: &'static [Duration],
    pub steer: SteerSupport,
    pub usage: UsageSource,
    /// Words of the agent's refusal to work in a folder the user has not trusted, in lower case.
    pub trust_error: Option<&'static str>,
    /// The variable that makes the agent trust the folder of its process, for that process alone. Only for a session in a
    /// folder the user trusts (`trust.rs`).
    ///
    /// The others have nothing documented for ACP (checked 2026-12-22): `--trust` of Cursor and `--trust-folder` of Copilot are
    /// for headless runs, `COPILOT_ALLOW_ALL` would also allow every tool, `vibe-acp` takes no such argument, and Qwen Code asks
    /// only when the user turned that on. They go by the answers in their own terminals.
    pub trust_env: Option<(&'static str, &'static str)>,
    /// The extension method that tells the account's limits, asked after each turn.
    pub ext_limits: Option<&'static str>,
    /// Each session keeps the MCP servers it was opened with, so the threads of a project may share one process. The token of a
    /// thread's unimux server says who calls: in a process that keeps its servers by name, as OpenCode does for each folder,
    /// the thread that came last answers for all of them.
    ///
    /// Only for the agents whose source says so (read 2026-12-23); of the others nobody knows, so each thread gets a process.
    pub own_mcp_servers: bool,
}

const DEFAULT: AcpFlavor = AcpFlavor {
    lost_session_codes: &[-32002],
    signed_out_when_no_models: false,
    auth_recheck: &[],
    steer: SteerSupport::None,
    usage: UsageSource::AcpUsage,
    trust_error: None,
    trust_env: None,
    ext_limits: None,
    own_mcp_servers: false,
};

/// An agent whose sessions keep their own MCP servers.
const SHARED: AcpFlavor = AcpFlavor { own_mcp_servers: true, ..DEFAULT };

const OFFLINE_RECHECK: &[Duration] = &[Duration::from_secs(5), Duration::from_secs(10), Duration::from_secs(20)];

/// The flavor of a provider id. The user's own agents and the agents without a row get the defaults.
pub fn flavor_for(provider: &str) -> AcpFlavor {
    match provider {
        "opencode" => AcpFlavor { usage: UsageSource::ReportedCost, steer: SteerSupport::Deferred, ..DEFAULT },
        // An endpoint runs OpenCode.
        id if id.starts_with("endpoint-") => flavor_for("opencode"),
        // The words of the question in its terminal ("Workspace Trust Required"); its ACP answer was never recorded.
        "cursor" => AcpFlavor { trust_error: Some("workspace trust"), ..DEFAULT },
        "grok" => AcpFlavor { usage: UsageSource::XaiBilling, ext_limits: Some("_x.ai/billing"), ..DEFAULT },
        // Without its trust Gemini CLI connects no MCP servers and ignores the settings of the project (its trusted-folders.md).
        "gemini" => AcpFlavor {
            trust_env: Some(("GEMINI_CLI_TRUST_WORKSPACE", "true")),
            own_mcp_servers: true,
            ..flavor_for("antigravity")
        },
        "antigravity" => AcpFlavor { signed_out_when_no_models: true, auth_recheck: OFFLINE_RECHECK, ..DEFAULT },
        // It says more in `data.errorKind`, whose values are not documented: the code decides.
        "devin" => AcpFlavor { lost_session_codes: &[-32016], ..DEFAULT },
        "cline" | "goose" | "kimi" | "mistral" | "qwen" => SHARED,
        _ => DEFAULT,
    }
}

impl AcpFlavor {
    /// Whether the agent's words say that the user has to trust the folder first.
    pub fn is_untrusted(&self, text: &str) -> bool {
        self.trust_error.is_some_and(|words| text.to_lowercase().contains(words))
    }
}

/// The `credits` window in the answer of `_x.ai/billing`; None when it names no share used. Two shapes are known, neither
/// documented by the vendor: `config { creditUsagePercent, onDemandUsed, onDemandCap, currentPeriod.end, billingPeriodEnd }`
/// and the older `usage.totalUsed` of `monthlyLimit` with `billingCycle.billingPeriodEnd` (amounts as `{ val: <cents> }`).
pub fn credits_window(answer: &Value) -> Option<LimitWindow> {
    let config = if answer["config"].is_object() { &answer["config"] } else { answer };
    let share = |used: &Value, limit: &Value| {
        let limit = limit["val"].as_f64().filter(|l| *l > 0.0)?;
        Some(used["val"].as_f64()? / limit * 100.0)
    };
    let percent = (config["creditUsagePercent"].as_f64())
        .or_else(|| share(&config["usage"]["totalUsed"], &config["monthlyLimit"]))
        .or_else(|| share(&config["onDemandUsed"], &config["onDemandCap"]))?;
    let ends = [&config["currentPeriod"]["end"], &config["billingPeriodEnd"], &config["billingCycle"]["billingPeriodEnd"]];
    let end_ms = ends.iter().find_map(|e| e.as_str()).map_or(f64::NAN, unimux_agents::conv::date::parse);
    Some(LimitWindow {
        kind: "credits".into(),
        used_percent: percent.clamp(0.0, 100.0),
        // Seconds; 0 when unknown (NaN becomes 0).
        resets_at: (end_ms / 1000.0) as i64,
        label: None,
    })
}

/// Mode names per level, best first, compared without case and separators. An agent's own default comes before `ask`:
/// for some agents that is a mode that only answers questions.
const ASK: &[&str] = &["default", "approve", "manual", "agent", "normal", "ask"];
const AUTO: &[&str] = &["acceptedits", "autoedit", "smartapprove", "auto"];
const FULL: &[&str] = &["bypasspermissions", "yolo", "fullaccess", "autopilot", "bypass", "auto"];

/// The mode to select for `level` among the `offered` ids. A level the agent has no mode for gets the next stricter one;
/// None leaves the agent in its own mode (it still asks through permission requests).
pub fn mode_for(level: PermissionLevel, offered: &[String]) -> Option<&str> {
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
    use serde_json::json;

    use super::*;

    #[test]
    fn flavors_follow_the_provider_table() {
        assert_eq!(flavor_for("cline").lost_session_codes, &[-32002]);
        assert_eq!(flavor_for("custom-foo").lost_session_codes, &[-32002]);
        assert_eq!(flavor_for("devin").lost_session_codes, &[-32016]);
        assert_eq!(flavor_for("grok").ext_limits, Some("_x.ai/billing"));
        assert!(flavor_for("gemini").signed_out_when_no_models);
        let waits = [5, 10, 20].map(Duration::from_secs);
        assert_eq!(flavor_for("gemini").auth_recheck, &waits);
        assert_eq!(flavor_for("antigravity"), AcpFlavor { trust_env: None, own_mcp_servers: false, ..flavor_for("gemini") });
        assert!(matches!(flavor_for("opencode").usage, UsageSource::ReportedCost));
        assert!(matches!(flavor_for("opencode").steer, SteerSupport::Deferred));
        assert!(matches!(flavor_for("endpoint-deepseek").usage, UsageSource::ReportedCost));
        assert!(matches!(flavor_for("custom-foo").steer, SteerSupport::None));
        assert_eq!(flavor_for("copilot"), DEFAULT);
        // The threads of every other agent do not share a process.
        for shared in ["gemini", "qwen", "kimi", "mistral", "goose", "cline"] {
            assert!(flavor_for(shared).own_mcp_servers, "{shared}");
        }
        for alone in ["opencode", "endpoint-deepseek", "cursor", "grok", "antigravity", "copilot", "devin", "custom-foo"] {
            assert!(!flavor_for(alone).own_mcp_servers, "{alone}");
        }
        assert!(flavor_for("cursor").is_untrusted("Error: Workspace Trust Required"));
        assert!(!flavor_for("cursor").is_untrusted("Not signed in") && !DEFAULT.is_untrusted("Workspace Trust Required"));
    }

    #[test]
    fn billing_answers_become_a_credits_window() {
        let read = |v: Value| credits_window(&v).map(|w| (w.kind, w.used_percent, w.resets_at));
        let window = |percent, end| Some(("credits".to_string(), percent, end));
        let now = json!({ "config": { "creditUsagePercent": 12.5, "currentPeriod": { "end": "2026-12-28T00:00:00Z" } } });
        assert_eq!(read(now), window(12.5, 1_798_416_000));
        let old = json!({ "monthlyLimit": { "val": 2000 }, "usage": { "totalUsed": { "val": 500 } },
            "billingCycle": { "billingPeriodEnd": "2026-12-28T00:00:00Z" } });
        assert_eq!(read(old), window(25.0, 1_798_416_000));
        let paid = json!({ "config": { "onDemandUsed": { "val": 30 }, "onDemandCap": { "val": 10 } } });
        assert_eq!(read(paid), window(100.0, 0));
        assert_eq!(read(json!({ "config": { "onDemandCap": { "val": 0 }, "onDemandUsed": { "val": 0 } } })), None);
        assert_eq!(read(json!({})), None);
    }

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
