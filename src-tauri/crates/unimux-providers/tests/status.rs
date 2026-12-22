use unimux_providers::blocklist::BlockEntry;
use unimux_providers::registry;
use unimux_providers::status::{AgentGate, ProviderStatusKind as K, StatusInputs, agent_gate, status_kind};

fn base() -> StatusInputs<'static> {
    StatusInputs {
        enabled: true,
        state: Some("found"),
        version: Some("1.0.0"),
        latest: Some("1.0.0"),
        blocked: false,
        below_min: false,
        signed_in: Some(true),
        signing_in: false,
    }
}

#[test]
fn status_kind_follows_the_precedence() {
    assert_eq!(status_kind(&base()), K::Connected);
    assert_eq!(status_kind(&StatusInputs { enabled: false, ..base() }), K::Disabled);
    assert_eq!(status_kind(&StatusInputs { state: None, ..base() }), K::Connecting);
    assert_eq!(status_kind(&StatusInputs { state: Some("missing"), ..base() }), K::NotInstalled);
    assert_eq!(status_kind(&StatusInputs { state: Some("unknown"), ..base() }), K::Error);
    assert_eq!(status_kind(&StatusInputs { blocked: true, signed_in: Some(false), ..base() }), K::UpdateRequired);
    assert_eq!(status_kind(&StatusInputs { signed_in: Some(false), latest: Some("2.0.0"), ..base() }), K::SignInNeeded);
    assert_eq!(status_kind(&StatusInputs { latest: Some("2.0.0"), ..base() }), K::UpdateAvailable);
    assert_eq!(status_kind(&StatusInputs { signed_in: None, ..base() }), K::Connected);
    assert_eq!(serde_json::to_string(&K::SignInNeeded).unwrap(), "\"signInNeeded\"");
}

#[test]
fn agent_gate_refuses_blocked_and_old_versions() {
    let mut d = registry().get("gemini").unwrap().clone();
    d.agent.as_mut().unwrap().min_version = Some("0.10.0".into());
    let e = vec![BlockEntry {
        provider: "gemini".into(),
        versions: "=0.11.0".into(),
        reason: "r".into(),
        since: "2026-12-01".into(),
    }];
    assert_eq!(agent_gate(&d, Some("0.12.0"), &e), AgentGate::Ready);
    assert_eq!(agent_gate(&d, Some("0.9.0"), &e), AgentGate::TooOld { min: "0.10.0".into() });
    assert!(matches!(agent_gate(&d, Some("0.11.0"), &e), AgentGate::Blocked(_)));
    assert_eq!(agent_gate(&d, None, &e), AgentGate::Unknown);
    let mut no_agent = d.clone();
    no_agent.agent = None;
    assert_eq!(agent_gate(&no_agent, Some("1.0.0"), &e), AgentGate::NoAgentMode);
}

#[test]
fn probe_output_is_parsed_per_mode() {
    use unimux_providers::ProbeParse;
    use unimux_providers::status::parse_probe;
    assert_eq!(parse_probe(ProbeParse::ExitCode, true, ""), Some(true));
    assert_eq!(parse_probe(ProbeParse::ExitCode, false, ""), Some(false));
    assert_eq!(parse_probe(ProbeParse::JsonLoggedIn, true, r#"{"loggedIn":false}"#), Some(false));
    assert_eq!(parse_probe(ProbeParse::JsonLoggedIn, true, r#"{"user":{"authenticated":true},"loggedIn":"yes"}"#), Some(true));
    assert_eq!(parse_probe(ProbeParse::JsonLoggedIn, true, "garbage"), None);
    assert_eq!(parse_probe(ProbeParse::TextNotLogged, true, "Not logged in. Run login."), Some(false));
    assert_eq!(parse_probe(ProbeParse::TextNotLogged, true, "Logged in as a@b"), Some(true));
    assert_eq!(parse_probe(ProbeParse::TextNotLogged, false, "Logged in as a@b"), Some(false));
}
