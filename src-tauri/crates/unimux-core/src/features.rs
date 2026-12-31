//! Development feature switches of 1.3.0. Each new area stays behind its switch until it is complete; the owner flips its
//! default to on. Release builds read `DEFAULTS` only; builds with the MC_* overrides take `MC_FEATURES`
//! (`agentMode=on,dashboard=off`) on top of them.

use crate::dev_overrides::DevOverrides;

/// One switchable area. The discriminant indexes `DEFAULTS` and `Features`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FeatureId {
    AgentMode,
    Providers,
    UsageLedger,
    Dashboard,
    Library,
    HtmlPages,
    /// The faces and the pill on the desktop.
    Desk,
    /// Control of the programs of this computer by an agent.
    ComputerControl,
    /// Dictation and the spoken conversation.
    Voice,
    /// A picture of the screen in a message.
    ScreenPicture,
    /// 1.3.1: the browser beside a chat, which its agent can use.
    AgentBrowser,
}

impl FeatureId {
    pub const ALL: [FeatureId; 11] = [
        FeatureId::AgentMode,
        FeatureId::Providers,
        FeatureId::UsageLedger,
        FeatureId::Dashboard,
        FeatureId::Library,
        FeatureId::HtmlPages,
        FeatureId::Desk,
        FeatureId::ComputerControl,
        FeatureId::Voice,
        FeatureId::ScreenPicture,
        FeatureId::AgentBrowser,
    ];

    /// The id as TS and `MC_FEATURES` spell it.
    pub fn as_str(self) -> &'static str {
        match self {
            FeatureId::AgentMode => "agentMode",
            FeatureId::Providers => "providers",
            FeatureId::UsageLedger => "usageLedger",
            FeatureId::Dashboard => "dashboard",
            FeatureId::Library => "library",
            FeatureId::HtmlPages => "htmlPages",
            FeatureId::Desk => "desk",
            FeatureId::ComputerControl => "computerControl",
            FeatureId::Voice => "voice",
            FeatureId::ScreenPicture => "screenPicture",
            FeatureId::AgentBrowser => "agentBrowser",
        }
    }

    pub fn parse(s: &str) -> Option<FeatureId> {
        FeatureId::ALL.into_iter().find(|id| id.as_str() == s)
    }
}

/// The default of each switch, indexed by `FeatureId as usize`. The browser becomes `cfg!(windows)` once it is complete.
pub const DEFAULTS: [bool; 11] = [true, true, true, true, true, true, cfg!(windows), false, cfg!(windows), cfg!(windows), false];

/// The resolved switches of one run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Features {
    on: [bool; 11],
}

impl Default for Features {
    fn default() -> Self {
        Features::defaults()
    }
}

impl Features {
    pub fn defaults() -> Features {
        Features { on: DEFAULTS }
    }

    /// `DEFAULTS` with the entries of a `MC_FEATURES` value applied: comma separated `id=value` pairs where `on`, `1`, `true`
    /// switch on and `off`, `0`, `false` switch off. Unknown ids, missing values and other values are ignored.
    pub fn parse(spec: Option<&str>) -> Features {
        let mut features = Features::defaults();
        for part in spec.unwrap_or("").split(',') {
            let Some((name, value)) = part.split_once('=') else { continue };
            let Some(id) = FeatureId::parse(name.trim()) else { continue };
            match value.trim() {
                "on" | "1" | "true" => features.on[id as usize] = true,
                "off" | "0" | "false" => features.on[id as usize] = false,
                _ => {}
            }
        }
        features
    }

    /// The switches of this run. `o.features` is `None` whenever the override reads are disabled (release builds), so
    /// those get `defaults()`.
    pub fn from_overrides(o: &DevOverrides) -> Features {
        Features::parse(o.features.as_deref())
    }

    pub fn on(&self, id: FeatureId) -> bool {
        self.on[id as usize]
    }

    /// `{"agentMode": true, ...}` for the renderer.
    pub fn to_json(&self) -> serde_json::Value {
        let map: serde_json::Map<String, serde_json::Value> =
            FeatureId::ALL.into_iter().map(|id| (id.as_str().to_string(), serde_json::Value::Bool(self.on(id)))).collect();
        serde_json::Value::Object(map)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn features_parse_overrides() {
        let f = Features::parse(Some("agentMode=on,dashboard=off,bogus=on,library"));
        assert!(f.on(FeatureId::AgentMode));
        assert!(!f.on(FeatureId::Dashboard));
        assert_eq!(f.on(FeatureId::Library), DEFAULTS[FeatureId::Library as usize]);
        assert_eq!(FeatureId::parse("htmlPages"), Some(FeatureId::HtmlPages));
        assert_eq!(
            FeatureId::ALL.iter().map(|f| f.as_str()).collect::<Vec<_>>(),
            [
                "agentMode",
                "providers",
                "usageLedger",
                "dashboard",
                "library",
                "htmlPages",
                "desk",
                "computerControl",
                "voice",
                "screenPicture",
                "agentBrowser"
            ]
        );
    }

    #[test]
    fn a_release_build_ignores_the_environment() {
        let o = DevOverrides::from_lookup_enabled(false, |_| Some("agentMode=off,htmlPages=on".into()));
        assert_eq!(Features::from_overrides(&o), Features::defaults());
    }

    #[test]
    fn features_values_and_json() {
        let f = Features::parse(Some(" providers = 1 ,usageLedger=true,htmlPages=yes"));
        assert!(f.on(FeatureId::Providers) && f.on(FeatureId::UsageLedger));
        assert_eq!(f.on(FeatureId::HtmlPages), DEFAULTS[FeatureId::HtmlPages as usize]);
        let off = Features::parse(Some("providers=1,providers=0"));
        assert!(!off.on(FeatureId::Providers));
        let json = f.to_json();
        assert_eq!(json.as_object().unwrap().len(), 11);
        assert_eq!(json["providers"], serde_json::json!(true));
    }

    #[test]
    fn what_is_not_ready_is_off_for_release() {
        let f = Features::defaults();
        let off: Vec<&str> = FeatureId::ALL.iter().filter(|id| !f.on(**id)).map(|id| id.as_str()).collect();
        let expected: &[&str] = if cfg!(windows) {
            &["computerControl", "agentBrowser"]
        } else {
            &["desk", "computerControl", "voice", "screenPicture", "agentBrowser"]
        };
        assert_eq!(off, expected);
    }

    #[test]
    fn library_is_on_by_default() {
        assert!(Features::defaults().on(FeatureId::Library));
    }

    /// Their isolation is checked in the real app by scripts/verify-dashboard-html.mjs.
    #[test]
    fn html_pages_are_on_by_default() {
        assert!(Features::defaults().on(FeatureId::HtmlPages));
    }

    #[test]
    fn dashboard_is_on_by_default() {
        assert!(Features::defaults().on(FeatureId::Dashboard));
    }

    #[test]
    fn agent_mode_on_by_default() {
        assert!(Features::defaults().on(FeatureId::AgentMode));
    }

    #[test]
    fn providers_is_on_by_default() {
        assert!(DEFAULTS[FeatureId::Providers as usize]);
    }

    #[test]
    fn usage_ledger_is_on_by_default() {
        assert!(Features::defaults().on(FeatureId::UsageLedger));
    }
}
