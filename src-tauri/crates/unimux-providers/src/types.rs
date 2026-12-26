//! Typed descriptors of `registry.json` (contract 4.4 and 6.2). Every field is camelCase in JSON.
use serde::{Deserialize, Serialize};

/// A provider id: a built-in registry id, `custom-<slug>` or `endpoint-<slug>` (slug = `[a-z0-9-]{1,40}`).
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct ProviderId(String);

impl ProviderId {
    pub const CLAUDE: &'static str = "claude";
    pub const CODEX: &'static str = "codex";

    pub fn new(id: &str) -> Option<ProviderId> {
        let slug_ok =
            |s: &str| (1..=40).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
        let ok = crate::registry().get(id).is_some()
            || id.strip_prefix("custom-").is_some_and(slug_ok)
            || id.strip_prefix("endpoint-").is_some_and(slug_ok);
        ok.then(|| ProviderId(id.to_string()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn is_builtin(&self) -> bool {
        crate::registry().get(&self.0).is_some()
    }

    /// `UNIMUX_<ID>_PATH`: the id uppercased, `-` turned into `_`.
    pub fn path_env_override(&self) -> String {
        format!("UNIMUX_{}_PATH", self.0.to_ascii_uppercase().replace('-', "_"))
    }
}

/// One `registry.json` entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderDescriptor {
    pub id: String,
    pub display_name: String,
    pub cli_name: String,
    pub binary: String,
    pub agent_binary: Option<String>,
    pub binary_traps: Vec<String>,
    pub windows_fallbacks: Vec<String>,
    pub mac_fallbacks: Vec<String>,
    pub version_args: Vec<String>,
    pub version_parse: VersionParse,
    pub tui: Option<TuiSpec>,
    pub agent: Option<AgentSpec>,
    pub sign_in: Vec<SignInMethod>,
    pub sign_out: Option<SignOutSpec>,
    pub status_probe: Option<StatusProbe>,
    pub account_home_env: Option<String>,
    pub auto_switch: AutoSwitch,
    pub auto_update_off: AutoUpdateOff,
    pub install: Vec<InstallStep>,
    pub update: UpdateSpec,
    pub mcp_injection: McpInjection,
    pub instruction_file: Option<String>,
    pub skill_folders: Vec<String>,
    pub hooks: HookKind,
    pub limits: String,
    pub reports_cost: bool,
    pub redistributable: bool,
    pub default_enabled: bool,
    pub updates_by_default: UpdatesBy,
    pub quirks: Quirks,
    pub docs_url: String,
    /// Internal, never in the generated TS.
    #[serde(default)]
    pub notes: String,
}

/// Which regex reads the version out of `--version` output.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum VersionParse {
    SemverFirst,
    Claude,
    Codex,
    PrefixedV,
    /// The plain version of one release line or the `v` version of another (OpenCode 1 and 2).
    SemverOrV,
}

/// CLI (terminal) mode; `None` on the descriptor means the provider has no CLI mode.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TuiSpec {
    pub args: Vec<String>,
    pub resume: Option<Vec<String>>,
    pub session_id_flag: Option<String>,
    pub model_flag: Option<String>,
    pub append_prompt_flag: Option<String>,
    pub idle_ms: u32,
}

/// Agent (headless) mode; `None` on the descriptor means the provider has no Agent mode.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSpec {
    pub transport: AgentTransport,
    pub argv: Vec<String>,
    pub flavor: String,
    pub min_version: Option<String>,
    /// The models that cost nothing; `*` stands for any text. Only what is certain: a price of 0 may be one nobody knows.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub free_models: Vec<String>,
}

impl AgentSpec {
    pub fn is_free_model(&self, id: &str) -> bool {
        self.free_models.iter().any(|known| match known.split_once('*') {
            Some((start, end)) => id.len() > start.len() + end.len() && id.starts_with(start) && id.ends_with(end),
            None => id == known,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AgentTransport {
    ClaudeStreamJson,
    CodexAppServer,
    Acp,
    PiRpc,
}

/// One way to sign in, tagged by `kind`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SignInMethod {
    #[serde(rename_all = "camelCase")]
    CliCommand { argv: Vec<String>, env: Vec<EnvPair>, timeout_sec: u32 },
    #[serde(rename_all = "camelCase")]
    Terminal { argv: Vec<String>, hint: String },
    #[serde(rename_all = "camelCase")]
    AcpAuthenticate { method_id: String },
    #[serde(rename_all = "camelCase")]
    ApiKey { env: String },
    #[serde(rename_all = "camelCase")]
    External { hint: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignOutSpec {
    pub argv: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusProbe {
    pub argv: Vec<String>,
    pub parse: ProbeParse,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ProbeParse {
    ExitCode,
    JsonLoggedIn,
    TextNotLogged,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AutoSwitch {
    Allowed,
    Never,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UpdatesBy {
    Cli,
    Unimux,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvPair {
    pub name: String,
    pub value: String,
}

/// What switches the CLI's own auto-update off when unimux updates it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoUpdateOff {
    pub env: Vec<EnvPair>,
    pub args: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Quirks {
    pub env: Vec<EnvPair>,
    pub windows_shell: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallStep {
    pub method: InstallMethod,
    pub os: InstallOs,
    pub command: String,
    pub needs: Option<String>,
    pub source_url: String,
    pub verified_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum InstallMethod {
    Native,
    Npm,
    Brew,
    Winget,
    Scoop,
    Script,
    Manual,
}

impl InstallMethod {
    pub const ALL: [InstallMethod; 7] = [
        InstallMethod::Native,
        InstallMethod::Npm,
        InstallMethod::Brew,
        InstallMethod::Winget,
        InstallMethod::Scoop,
        InstallMethod::Script,
        InstallMethod::Manual,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            InstallMethod::Native => "native",
            InstallMethod::Npm => "npm",
            InstallMethod::Brew => "brew",
            InstallMethod::Winget => "winget",
            InstallMethod::Scoop => "scoop",
            InstallMethod::Script => "script",
            InstallMethod::Manual => "manual",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum InstallOs {
    Win32,
    Darwin,
    Any,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSpec {
    pub command: Option<String>,
    pub reinstall: bool,
    /// `npm:<pkg>`, `github:<owner/repo>`, `url:https://...` or `none`.
    pub version_source: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum McpInjection {
    ClaudeMcpConfig,
    CodexC,
    AcpSession,
    #[serde(rename = "none")]
    Unsupported,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum HookKind {
    Claude,
    CodexNotify,
    #[serde(rename = "none")]
    Unsupported,
}

/// Whether a text can be the model of a chat (TS `isChatModel`): a name of letters, digits and `._:/-`, also with the size of its
/// context in brackets (`opus[1m]`), at most 128 characters.
pub fn is_chat_model(s: &str) -> bool {
    let name = match s.strip_suffix(']').and_then(|rest| rest.split_once('[')) {
        Some((name, size)) if !size.is_empty() && size.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit()) => name,
        Some(_) => return false,
        None => s,
    };
    let is_part = |c: u8| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b':' | b'/' | b'-');
    s.len() <= 128 && name.starts_with(|c: char| c.is_ascii_alphanumeric()) && name.bytes().all(is_part)
}

/// Whether a text can be the effort of a model: it reaches a command line and may come from the file of a project.
/// `/^[a-z][a-z0-9_-]{0,31}$/` (TS `isEffort`)
pub fn is_effort(s: &str) -> bool {
    let b = s.as_bytes();
    (1..=32).contains(&b.len())
        && b[0].is_ascii_lowercase()
        && b[1..].iter().all(|&c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'_' | b'-'))
}
