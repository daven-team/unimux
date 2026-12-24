//! The line typed into a cell's shell to start its agent (P4; port of src/shared/profiles.ts `buildCliCommand` /
//! `buildLaunchCommand`, src/shared/termReset.ts `withResetTail`, src/shared/startScreen.ts `startClear` and
//! src/shared/delegation.ts `shellSafeText` / `coordinatorSystemRules`). Byte-identical to 1.1.4 (test/golden/launch.jsonl).
//!
//! - [`team`]: the startup / resume prompts of an AI team agent (src/shared/teamPrompts.ts);
//! - [`mcp_config`]: how a cell's MCP token reaches its agent (src/main/mcpCellConfig.ts);
//! - [`user_mcp`]: the user's own MCP servers for each agent (1.3.0);
//! - [`direct`]: Windows: the same CLI started as the terminal's own process, without the shell (falls back to the line);
//! - [`json`]: `{profile, opts}` as the TS builder takes them (the check build's `--launch-line`, the goldens).

pub mod direct;
pub mod json;
pub mod mcp_config;
pub mod team;
pub mod user_mcp;

use std::fmt::Write as _;
use std::path::Path;

use unimux_core::utf16::{is_js_space_char, js_trim};

use crate::hooks::codex::codex_hook_overrides;

/// `ShellKind` of src/shared/types.ts as the launch line needs it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum Shell {
    /// PowerShell 7 (also what an absent shell means to the TS helpers).
    #[default]
    Pwsh,
    Powershell,
    Cmd,
    Zsh,
    Bash,
}

impl Shell {
    pub fn parse(name: &str) -> Option<Self> {
        Some(match name {
            "pwsh" => Self::Pwsh,
            "powershell" => Self::Powershell,
            "cmd" => Self::Cmd,
            "zsh" => Self::Zsh,
            "bash" => Self::Bash,
            _ => return None,
        })
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pwsh => "pwsh",
            Self::Powershell => "powershell",
            Self::Cmd => "cmd",
            Self::Zsh => "zsh",
            Self::Bash => "bash",
        }
    }

    fn posix(self) -> bool {
        matches!(self, Self::Zsh | Self::Bash)
    }
}

/// How long Codex waits for one unimux MCP tool call (its default is 60 s); 1.2.8: 600 s, so an app action the user
/// confirms in unimux and then a clone or push fit.
pub const MCP_TOOL_TIMEOUT_SEC: u32 = 600;

/// The longest instructions of a catalog agent that a CLI cell starts with, in characters.
pub const AGENT_INSTRUCTIONS_MAX: usize = 24_000;
/// The error of longer ones: a message key, the cell shows it translated.
pub const AGENT_INSTRUCTIONS_TOO_LONG: &str = "Instrukcje agenta są za długie dla trybu CLI (najwyżej 24 000 znaków).";

/// PowerShell single-quoted literal. PowerShell ends one at a typographic single quote too, so those are doubled as well.
pub fn ps_quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('\'');
    for c in s.chars() {
        if matches!(c, '\'' | '\u{2018}'..='\u{201b}') {
            out.push(c);
        }
        out.push(c);
    }
    out.push('\'');
    out
}

/// POSIX shell single-quoted literal (bash / zsh).
pub fn posix_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\"'\"'"))
}

/// Quotes a path for the cell's shell (cmd has no single-quote strings).
pub fn shell_quote(s: &str, shell: Shell) -> String {
    match shell {
        Shell::Cmd => format!("\"{s}\""),
        Shell::Zsh | Shell::Bash => posix_quote(s),
        _ => ps_quote(s),
    }
}

/// Characters no shell may see inside the quoted rules (cmd expands % and !, the others end or change a quoted argument).
fn unsafe_char(c: char) -> bool {
    matches!(c, '"' | '\'' | '`' | '%' | '^' | '!' | '&' | '|' | '<' | '>' | '\r' | '\n' | '\t' | '$' | '\\')
}

/// `shellSafeText`: every run of unsafe characters becomes a space, runs of spaces one space, then JS `trim`.
pub fn shell_safe_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_unsafe = false;
    for c in text.chars() {
        if unsafe_char(c) {
            if !in_unsafe {
                out.push(' ');
            }
            in_unsafe = true;
        } else {
            out.push(c);
            in_unsafe = false;
        }
    }
    let mut squeezed = String::with_capacity(out.len());
    let mut space = false;
    for c in out.chars() {
        if c == ' ' {
            if !space {
                squeezed.push(' ');
            }
            space = true;
        } else {
            squeezed.push(c);
            space = false;
        }
    }
    js_trim(&squeezed).to_string()
}

/// `coordinatorSystemRules(delegationOf(state))`: the coordinator's delegation rules for its system instructions at launch;
/// None in "ask" mode. `delegation` is the raw `settings.delegation` (normalized here).
pub fn coordinator_system_rules(delegation: Option<&serde_json::Value>) -> Option<String> {
    let d = unimux_state::normalize::settings::normalize_delegation(delegation);
    if d["mode"].as_str() != Some("auto") {
        return None;
    }
    let max = match &d["maxAgents"] {
        serde_json::Value::Number(n) => unimux_core::js_json::number_text(n),
        _ => "4".into(),
    };
    Some(shell_safe_text(&format!(
        "unimux delegation rules for you as the coordinator of this unimux team: when a task is large and splits into independent parts, \
         delegate on your own without waiting to be asked: start a team with the unimux MCP tool create_grid, or give parts to workers that already exist with create_task. \
         Use at most {max} agents at once. Do small tasks yourself. Never create agents only to wait on them. \
         Always tell the user what you delegated, to which agents and why, then follow the tasks with wait_for."
    )))
}

/// The profile fields the launch line reads (`Profile` of src/shared/types.ts).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Profile {
    /// 'claude', 'codex', 'shell' (anything else builds no line).
    pub cli: String,
    /// Extra CLI arguments, typed verbatim in the selected shell's syntax.
    pub args: String,
}

/// A prompt file and its text (`{file, text}`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PromptFile {
    pub file: String,
    pub text: String,
}

/// The MCP part of a launch (`LaunchOptions['mcp']`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct McpLaunch {
    pub url: String,
    /// Codex: the variable the token is read from.
    pub token_env: Option<String>,
    /// Claude: the per-cell `--mcp-config` file.
    pub claude_config_path: Option<String>,
    /// 1.3.0: Codex: the user's own MCP servers (`user_mcp::codex_overrides`), unquoted. Never a secret.
    pub codex_user_overrides: Vec<String>,
}

/// `LaunchOptions` of src/shared/profiles.ts. Empty strings count as absent where the TS code tests truthiness.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LaunchOptions {
    pub model: Option<String>,
    /// True for 'resume', false for 'new'.
    pub resume: bool,
    pub session_id: Option<String>,
    pub claude_settings_path: Option<String>,
    pub shell: Shell,
    pub codex_notify_url: Option<String>,
    pub mcp: Option<McpLaunch>,
    pub initial_prompt: Option<PromptFile>,
    pub resume_prompt: Option<PromptFile>,
    pub system_prompt: Option<String>,
    pub exit_url: Option<String>,
    /// 1.3.0: the provider that builds the line of a profile that is not Claude or Codex; None reads the registry row of
    /// `profile.cli`. Never serialized (the goldens leave it out).
    pub descriptor: Option<unimux_providers::ProviderDescriptor>,
    /// 1.3.0: unimux updates the provider's CLI, so its own auto-update is switched off (`updatesByUnimux` in the goldens).
    pub updates_by_unimux: bool,
    /// 1.3.0: Codex: arguments right after `codex` (the `-c` overrides of a gateway, `flavor::codex_env_overrides`),
    /// unquoted. Never a secret. Empty by default; the other CLIs ignore them.
    pub extra_args: Vec<String>,
    /// 1.3.0: what the cell's catalog agent tells the CLI; a coordinator's `system_prompt` follows it. Only Claude and Codex
    /// take it on the line.
    pub agent_instructions: Option<String>,
    /// 1.3.0: a provider beyond Claude and Codex: the file with these instructions, for a CLI with a flag for one.
    pub append_prompt_file: Option<std::path::PathBuf>,
    /// 1.3.0: the cell's catalog agent uses only the MCP servers unimux names (Claude's `--strict-mcp-config`; Codex has no
    /// such switch).
    pub strict_mcp: bool,
    /// 1.3.0: the cell's shell is PowerShell and the CLI a batch file without a `.ps1` ([`direct::batch_file_alone`]):
    /// PowerShell starts it through cmd.exe, which ends the line at its first line break. The texts are those cmd gets.
    pub batch_alone: bool,
}

impl LaunchOptions {
    /// The shell whose rules the texts follow; the quotes around them are always those of `shell`.
    fn text_shell(&self) -> Shell {
        if self.batch_alone { Shell::Cmd } else { self.shell }
    }

    /// [`user_mcp::typed_codex_overrides`] for this line.
    pub fn typed_codex_overrides(&self, mcp: &McpLaunch) -> (Vec<String>, Vec<String>) {
        user_mcp::typed_codex_overrides(&mcp.codex_user_overrides, self.text_shell())
    }
}

fn truthy(s: &Option<String>) -> Option<&str> {
    s.as_deref().filter(|s| !s.is_empty())
}

/// One of `LaunchOptions::extra_args` for the cell's shell. cmd has no quoting for `"` inside an argument: the TOML basic
/// strings become literal ones there (`flavor::codex_env_overrides` never lets a quote into a value).
fn extra_arg(arg: &str, opts: &LaunchOptions) -> String {
    if opts.text_shell() == Shell::Cmd { typed_word(&arg.replace('"', "'"), opts) } else { typed_word(arg, opts) }
}

/// The instructions of the cell's agent as plain text: LF line ends, none of the control characters a terminal or a process
/// would act on.
fn agent_text(opts: &LaunchOptions) -> Option<String> {
    let text = opts.agent_instructions.as_deref()?.replace("\r\n", "\n").replace('\r', "\n");
    let text: String = text.chars().filter(|c| matches!(c, '\n' | '\t') || !c.is_control()).collect();
    Some(text.trim().to_string()).filter(|t| !t.is_empty())
}

/// The system instructions the CLI gets: the agent's, then the coordinator's rules after a blank line. cmd cannot quote every
/// character, so it gets plain words only. Empty when there are none.
fn system_text(opts: &LaunchOptions) -> String {
    let rules = truthy(&opts.system_prompt).map(shell_safe_text).unwrap_or_default();
    let Some(agent) = agent_text(opts) else { return rules };
    let text = if rules.is_empty() { agent } else { format!("{agent}\n\n{rules}") };
    if opts.text_shell() == Shell::Cmd { shell_safe_text(&text) } else { text }
}

/// Codex's `developer_instructions` override with [`system_text`]: a TOML literal string for plain words, a basic one for the
/// text of an agent.
fn codex_instructions(system: &str, opts: &LaunchOptions) -> String {
    if opts.text_shell() == Shell::Cmd || agent_text(opts).is_none() {
        return format!("developer_instructions='{system}'");
    }
    let mut setting = String::from("developer_instructions=");
    unimux_core::js_json::write_string(&mut setting, system);
    setting
}

/// Quotes text that may hold anything as one argument of a program. Windows PowerShell hands a double quote on unescaped, so
/// the program would split the argument there: it gets the backslashes the program reads. A space may come before the text (no
/// CLI minds it: Codex trims the name of a setting).
fn text_arg(text: &str, shell: Shell) -> String {
    if shell != Shell::Powershell || !text.contains(['"', '\\']) {
        return shell_quote(text, shell);
    }
    let mut out = String::with_capacity(text.len() + 16);
    // PowerShell quotes an argument for its white space only where an even number of double quotes stands before it, escaped ones
    // too. `key=\"a b\"` has none there and would be split: a space at the start is one.
    let mut quotes = 0;
    let is_quoted = text.chars().any(|c| {
        quotes += usize::from(c == '"');
        c.is_whitespace() && quotes % 2 == 0
    });
    if !is_quoted && text.contains(char::is_whitespace) {
        out.push(' ');
    }
    let mut backslashes = 0;
    for c in text.chars() {
        if c == '"' {
            out.extend(std::iter::repeat_n('\\', backslashes + 1));
        }
        backslashes = if c == '\\' { backslashes + 1 } else { 0 };
        out.push(c);
    }
    // PowerShell puts an argument with white space in double quotes: the last backslashes must not escape the closing one.
    if text.contains(char::is_whitespace) {
        out.extend(std::iter::repeat_n('\\', backslashes));
    }
    shell_quote(&out, shell)
}

/// One argument of the launch line. For a batch file alone cmd.exe reads what PowerShell makes of it, and PowerShell puts only
/// an argument with white space in double quotes: another one with an operator of cmd brings its own.
fn typed_arg(text: &str, opts: &LaunchOptions) -> String {
    if !opts.batch_alone {
        return shell_quote(text, opts.shell);
    }
    if text.contains(char::is_whitespace) || !text.contains(['&', '|', '<', '>', '^', '(', ')']) {
        return text_arg(text, opts.shell);
    }
    let trailing = text.len() - text.trim_end_matches('\\').len();
    ps_quote(&format!("\"{text}{}\"", "\\".repeat(trailing)))
}

/// [`typed_arg`] for what is not a plain word (see [`provider_word`]).
fn typed_word(word: &str, opts: &LaunchOptions) -> String {
    if opts.batch_alone && provider_word(word, opts.shell) != word {
        typed_arg(word, opts)
    } else {
        provider_word(word, opts.shell)
    }
}

/// JS `s.replace(/\s+/g, ' ')`.
fn squeeze_js_space(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut space = false;
    for c in s.chars() {
        if is_js_space_char(c) {
            if !space {
                out.push(' ');
            }
            space = true;
        } else {
            out.push(c);
            space = false;
        }
    }
    out
}

/// The prompt as a cell with cmd gives it: one line without double quotes.
fn one_line_prompt(p: &PromptFile) -> String {
    js_trim(&squeeze_js_space(&p.text).replace('"', "'")).to_string()
}

fn prompt_arg(p: &PromptFile, opts: &LaunchOptions) -> String {
    let shell = opts.shell;
    if shell.posix() {
        return format!("\"$(cat {})\"", posix_quote(&p.file));
    }
    if shell == Shell::Cmd {
        return format!("\"{}\"", one_line_prompt(p));
    }
    if opts.batch_alone {
        return typed_arg(&one_line_prompt(p), opts);
    }
    format!("(Get-Content -Raw -Encoding utf8 -LiteralPath {})", ps_quote(&p.file))
}

/// Matches `(?:--model(?:=|\s+)|-m\s+)(?:"[^"]*"|'[^']*'|[^\s]+)` at the start of `s`; the length of the match.
fn model_flag_at(s: &str) -> Option<usize> {
    let after_flag = if let Some(rest) = s.strip_prefix("--model") {
        if let Some(r) = rest.strip_prefix('=') {
            r
        } else {
            let t = rest.trim_start_matches(is_js_space_char);
            if t.len() == rest.len() {
                return None;
            }
            t
        }
    } else {
        let rest = s.strip_prefix("-m")?;
        let t = rest.trim_start_matches(is_js_space_char);
        if t.len() == rest.len() {
            return None;
        }
        t
    };
    let value = |q: char| -> Option<usize> {
        let body = after_flag.strip_prefix(q)?;
        body.find(q).map(|end| q.len_utf8() * 2 + end)
    };
    let len = value('"').or_else(|| value('\'')).or_else(|| {
        let n = after_flag.find(is_js_space_char).unwrap_or(after_flag.len());
        (n > 0).then_some(n)
    })?;
    Some(s.len() - after_flag.len() + len)
}

/// `args.replace(/(?:^|\s)(?:--model(?:=|\s+)|-m\s+)(?:"[^"]*"|'[^']*'|[^\s]+)/g, ' ')`: a cell model override removes the
/// profile's own model flag.
fn strip_model_flags(args: &str) -> String {
    let mut out = String::with_capacity(args.len());
    let mut i = 0;
    while i < args.len() {
        let rest = &args[i..];
        // `^` (only at 0) is tried first, then one whitespace character.
        let hit = if i == 0 { model_flag_at(rest) } else { None }.or_else(|| {
            let c = rest.chars().next()?;
            if !is_js_space_char(c) {
                return None;
            }
            model_flag_at(&rest[c.len_utf8()..]).map(|n| n + c.len_utf8())
        });
        match hit {
            Some(n) => {
                out.push(' ');
                i += n;
            }
            None => {
                let c = rest.chars().next().expect("non-empty");
                out.push(c);
                i += c.len_utf8();
            }
        }
    }
    out
}

/// `/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/`.
fn valid_model(model: &str) -> bool {
    let b = model.as_bytes();
    !b.is_empty()
        && b.len() <= 128
        && b[0].is_ascii_alphanumeric()
        && b[1..].iter().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b':' | b'/' | b'-'))
}

/// Whether the agent's instructions are over [`AGENT_INSTRUCTIONS_MAX`].
fn agent_too_long(opts: &LaunchOptions) -> bool {
    opts.agent_instructions.as_deref().is_some_and(|t| t.chars().count() > AGENT_INSTRUCTIONS_MAX)
}

/// The error `buildCliCommand` throws for a model name that is not one.
pub const INVALID_MODEL: &str = "Invalid model name.";

/// `buildCliCommand`: the agent's own command line; Ok(None) for plain shell profiles. Err for an invalid model name or a
/// Codex notify URL that is not one of ours, or for instructions of an agent over [`AGENT_INSTRUCTIONS_MAX`].
pub fn build_cli_command(profile: &Profile, opts: &LaunchOptions) -> Result<Option<String>, &'static str> {
    if agent_too_long(opts) {
        return Err(AGENT_INSTRUCTIONS_TOO_LONG);
    }
    let shell = opts.shell;
    let model = truthy(&opts.model);
    let args = match model {
        Some(_) => js_trim(&strip_model_flags(&profile.args)).to_string(),
        None => js_trim(&profile.args).to_string(),
    };
    let session = truthy(&opts.session_id);
    let mut parts: Vec<String> = Vec::new();
    // 1.1.3: Claude Code takes several files after --mcp-config, so a prompt after the options would be read as one more
    // config file: the prompt goes first.
    let prompt = if !opts.resume {
        opts.initial_prompt.as_ref()
    } else if session.is_some() {
        opts.resume_prompt.as_ref()
    } else {
        None
    };
    let prompt = prompt.filter(|p| !js_trim(&p.text).is_empty());
    let claude_prompt = (profile.cli == "claude").then(|| prompt.map(|p| prompt_arg(p, opts))).flatten();
    let system = system_text(opts);
    match profile.cli.as_str() {
        "claude" => {
            parts.push("claude".into());
            if let Some(p) = &claude_prompt {
                parts.push(p.clone());
            }
            if let Some(id) = session {
                parts.push(if opts.resume { "--resume" } else { "--session-id" }.into());
                parts.push(id.into());
            }
            if let Some(path) = truthy(&opts.claude_settings_path) {
                parts.push("--settings".into());
                parts.push(typed_arg(path, opts));
            }
            if let Some(path) = opts.mcp.as_ref().and_then(|m| m.claude_config_path.as_deref()).filter(|p| !p.is_empty()) {
                parts.push("--mcp-config".into());
                parts.push(typed_arg(path, opts));
            }
            if opts.strict_mcp {
                parts.push("--strict-mcp-config".into());
            }
            // One argument, never variadic: it may stand before --mcp-config.
            if !system.is_empty() {
                parts.push("--append-system-prompt".into());
                parts.push(text_arg(&system, shell));
            }
        }
        "codex" => {
            parts.push("codex".into());
            parts.extend(opts.extra_args.iter().map(|a| extra_arg(a, opts)));
            if opts.resume
                && let Some(id) = session
            {
                parts.push("resume".into());
                parts.push(id.into());
            }
            if let Some(url) = truthy(&opts.codex_notify_url) {
                // Single-quoted TOML inside; cmd gets double quotes around the whole override.
                for o in codex_hook_overrides(url)? {
                    parts.push("-c".into());
                    parts.push(if shell == Shell::Cmd { format!("\"{o}\"") } else { typed_arg(&o, opts) });
                }
            } else {
                parts.push("-c".into());
                parts.push("tui.notifications=true".into());
            }
            if let Some(mcp) = &opts.mcp
                && let Some(token_env) = mcp.token_env.as_deref().filter(|t| !t.is_empty())
            {
                for (key, value) in [("url", mcp.url.as_str()), ("bearer_token_env_var", token_env)] {
                    let mut setting = format!("mcp_servers.unimux.{key}=");
                    unimux_core::js_json::write_string(&mut setting, value);
                    parts.push("-c".into());
                    // cmd does not interpret TOML single quotes; these generated values contain no spaces / apostrophes.
                    parts.push(if shell == Shell::Cmd {
                        format!("mcp_servers.unimux.{key}='{value}'")
                    } else if opts.batch_alone {
                        typed_arg(&format!("mcp_servers.unimux.{key}='{value}'"), opts)
                    } else {
                        shell_quote(&setting, shell)
                    });
                }
                parts.push("-c".into());
                parts.push(format!("mcp_servers.unimux.tool_timeout_sec={MCP_TOOL_TIMEOUT_SEC}"));
            }
            if let Some(mcp) = &opts.mcp {
                for o in opts.typed_codex_overrides(mcp).0 {
                    parts.push("-c".into());
                    parts.push(typed_word(&o, opts));
                }
            }
            if !system.is_empty() {
                parts.push("-c".into());
                parts.push(text_arg(&codex_instructions(&system, opts), shell));
            }
        }
        _ => return provider_line(profile, opts, args, model),
    }
    if !args.is_empty() {
        parts.push(args);
    }
    if let Some(model) = model {
        if !valid_model(model) {
            return Err(INVALID_MODEL);
        }
        parts.push("--model".into());
        parts.push(shell_quote(model, shell));
    }
    if claude_prompt.is_none()
        && profile.cli == "codex"
        && let Some(p) = prompt
    {
        parts.push(prompt_arg(p, opts));
    }
    Ok(Some(parts.join(" ")))
}

/// The descriptor that builds the line of a profile that is not Claude or Codex: `opts.descriptor`, else the registry row of
/// `profile.cli`. None for Claude and Codex (their own code paths) and for an id no build knows.
pub fn provider_descriptor<'a>(profile: &Profile, opts: &'a LaunchOptions) -> Option<&'a unimux_providers::ProviderDescriptor> {
    if matches!(profile.cli.as_str(), "claude" | "codex") {
        return None;
    }
    opts.descriptor.as_ref().or_else(|| unimux_providers::registry().get(&profile.cli))
}

/// The CLI line of the descriptor's arguments ([`unimux_providers::flavor::TuiLaunch`]) without the binary, unquoted. The
/// session id is passed only when resuming.
fn provider_tui_argv(d: &unimux_providers::ProviderDescriptor, opts: &LaunchOptions, model: Option<&str>) -> Option<Vec<String>> {
    let session = truthy(&opts.session_id).filter(|_| opts.resume);
    let launch = unimux_providers::flavor::TuiLaunch {
        resume: session,
        model,
        append_prompt_file: opts.append_prompt_file.as_deref(),
        mcp: None,
        updates_by_unimux: opts.updates_by_unimux,
    };
    unimux_providers::flavor::tui_argv(d, &launch)
}

/// One word of a provider's line: a plain word (letters, digits, `_ - . / : = +`) as it is, anything else quoted for the
/// shell.
fn provider_word(word: &str, shell: Shell) -> String {
    let plain = !word.is_empty()
        && word.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '/' | ':' | '=' | '+'));
    if plain { word.to_string() } else { shell_quote(word, shell) }
}

/// The binary at the start of a provider's line. A custom provider's command is the user's own text and may be a path: what is
/// not a plain word is quoted, for PowerShell behind the call operator (a quoted string alone is only printed). A leading `~/`
/// stays outside the POSIX quotes, which would keep the shell from expanding it.
fn provider_binary(binary: &str, shell: Shell) -> String {
    if shell.posix()
        && let Some(rest) = binary.strip_prefix("~/").filter(|r| !r.is_empty())
    {
        return format!("~/{}", provider_word(rest, shell));
    }
    let word = provider_word(binary, shell);
    if word != binary && matches!(shell, Shell::Pwsh | Shell::Powershell) { format!("& {word}") } else { word }
}

/// The line that runs `argv` (a provider's own command, for example its sign-in) in `shell`: the program, then its arguments,
/// each quoted where the shell needs it.
pub fn command_line(argv: &[String], shell: Shell) -> String {
    let mut words = argv.iter();
    let program = words.next().map(|b| provider_binary(b, shell));
    program.into_iter().chain(words.map(|w| provider_word(w, shell))).collect::<Vec<_>>().join(" ")
}

/// The line of a provider beyond Claude and Codex: the descriptor's CLI argv (each word quoted where needed), then the profile's own arguments. Ok(None) when no descriptor is known or the provider has no CLI mode (1.2.8:
/// the cell starts its shell). No prompt argument and no MCP: the startup prompt goes through the queue and new providers get
/// MCP through Agent mode only.
fn provider_line(
    profile: &Profile,
    opts: &LaunchOptions,
    args: String,
    model: Option<&str>,
) -> Result<Option<String>, &'static str> {
    let Some(d) = provider_descriptor(profile, opts).filter(|d| d.tui.is_some()) else { return Ok(None) };
    if model.is_some_and(|m| !valid_model(m)) {
        return Err(INVALID_MODEL);
    }
    let Some(argv) = provider_tui_argv(d, opts, model) else { return Ok(None) };
    let mut parts: Vec<String> = Vec::with_capacity(argv.len() + 1);
    let mut words = argv.into_iter();
    parts.extend(words.next().map(|b| provider_binary(&b, opts.shell)));
    parts.extend(words.map(|w| provider_word(&w, opts.shell)));
    if !args.is_empty() {
        parts.push(args);
    }
    Ok(Some(parts.join(" ")))
}

/// `startClear`: the clear that runs right before the CLI (the start card covers the launch line meanwhile).
pub fn start_clear(shell: Shell) -> &'static str {
    match shell {
        Shell::Cmd => "cls & ",
        Shell::Zsh | Shell::Bash => "printf '\\033[H\\033[2J\\033[3J'; ",
        _ => "Clear-Host; ",
    }
}

/// 1000/1002/1003 mouse tracking, 1005/1006/1015 mouse encodings, 1004 focus reports, 2004 bracketed paste.
pub const INPUT_MODE_PARAMS: [u32; 8] = [1000, 1002, 1003, 1005, 1006, 1015, 1004, 2004];

fn params(win32: bool) -> String {
    INPUT_MODE_PARAMS.iter().filter(|m| !win32 || **m != 1004).map(u32::to_string).collect::<Vec<_>>().join(";")
}

/// The PowerShell expression that writes the Windows input mode reset (1004 is ConPTY's and never cleared).
fn ps_esc() -> String {
    format!("[char]27+'[?{}l'+[char]27+'[<u'", params(true))
}

/// `EXIT_URL`: `/^http:\/\/127\.0\.0\.1:\d{1,5}\/x\/[\w-]{1,64}\/[a-f0-9]{8,64}$/`, the only URLs the tail posts to.
pub fn is_exit_url(url: &str) -> bool {
    fn run(s: &str, min: usize, max: usize, ok: impl Fn(u8) -> bool) -> Option<&str> {
        let n = s.bytes().take_while(|b| ok(*b)).count();
        (min..=max).contains(&n).then(|| &s[n..])
    }
    (|| {
        let s = url.strip_prefix("http://127.0.0.1:")?;
        let s = run(s, 1, 5, |b| b.is_ascii_digit())?.strip_prefix("/x/")?;
        let s = run(s, 1, 64, |b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')?.strip_prefix('/')?;
        run(s, 8, 64, |b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)).map(str::is_empty)
    })()
    .unwrap_or(false)
}

/// `withResetTail`: the typed line that runs the CLI and then switches the terminal input modes off however the CLI ended
/// (PowerShell try/finally, cmd `&`, POSIX `trap : INT`); with an exit URL it also posts the CLI's exit code to the hook
/// server. A URL that is not an exit URL of ours is ignored.
pub fn with_reset_tail(cli: &str, shell: Shell, exit_url: Option<&str>) -> String {
    let url = exit_url.filter(|u| is_exit_url(u));
    let mut out = String::new();
    match shell {
        Shell::Cmd => {
            let post = url
                .map(|u| format!("call curl.exe -s --noproxy * -m 2 -X POST {u}/%^errorlevel% >nul 2>&1 & "))
                .unwrap_or_default();
            let _ = write!(
                out,
                "{cli} & {post}powershell -NoProfile -NonInteractive -Command \"[Console]::Write({})\" 2>nul",
                ps_esc()
            );
        }
        Shell::Zsh | Shell::Bash => {
            let reset = format!("printf '\\033[?{}l\\033[<u'", params(false));
            match url {
                None => {
                    let _ = write!(out, "trap : INT; {cli}; {reset}; trap - INT");
                }
                Some(u) => {
                    let _ = write!(
                        out,
                        "trap : INT; {cli}; __mc_exit=$?; curl -s --noproxy '*' -m 2 -X POST '{u}/'$__mc_exit >/dev/null 2>&1; {reset}; trap - INT"
                    );
                }
            }
        }
        _ => match url {
            None => {
                let _ = write!(
                    out,
                    "try {{ {cli} }} finally {{ $global:__unimuxExit = $LASTEXITCODE; [Console]::Write({}) }}",
                    ps_esc()
                );
            }
            Some(u) => {
                let _ = write!(
                    out,
                    "try {{ {cli} }} finally {{ $__mcExit = $LASTEXITCODE; curl.exe -s --noproxy '*' -m 2 -X POST \"{u}/$__mcExit\" *> $null; [Console]::Write({}); $global:LASTEXITCODE = $__mcExit; $global:__unimuxExit = $__mcExit }}",
                    ps_esc()
                );
            }
        },
    }
    out
}

/// `buildLaunchCommand`: the clear, the CLI command, the reset tail. Ok(None) for shell profiles.
pub fn build_launch_command(profile: &Profile, opts: &LaunchOptions) -> Result<Option<String>, &'static str> {
    let Some(command) = build_cli_command(profile, opts)? else { return Ok(None) };
    let exit = truthy(&opts.exit_url);
    Ok(Some(format!("{}{}", start_clear(opts.shell), with_reset_tail(&command, opts.shell, exit))))
}

/// The line typed to run the launch line saved in `file`: the text of an agent has line breaks, tabs and a length that no line
/// editor takes as typed. None for cmd, which gets no line breaks and has no such command.
pub fn saved_line(file: &str, shell: Shell) -> Option<String> {
    match shell {
        Shell::Cmd => None,
        Shell::Zsh | Shell::Bash => Some(format!("eval \"$(cat {})\"", posix_quote(file))),
        _ => Some(format!(". ([scriptblock]::Create((Get-Content -Raw -Encoding utf8 -LiteralPath {})))", ps_quote(file))),
    }
}

/// 1.1.4 `userCodexInstructions`: the user's Codex config (`$CODEX_HOME/config.toml`, else `<home>/.codex/config.toml`)
/// sets its own top-level `developer_instructions`, which a coordinator's rules must not replace.
pub fn codex_config_sets_instructions(text: &str) -> bool {
    // `text.split(/^\s*\[/m)[0]`: everything before the first line that (after whitespace) opens a table.
    let line_starts = || {
        std::iter::once(0).chain(
            text.char_indices()
                .filter(|(_, c)| matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}'))
                .map(|(i, c)| i + c.len_utf8()),
        )
    };
    let after_space = |p: usize| text[p..].trim_start_matches(is_js_space_char);
    let cut = line_starts().find(|p| after_space(*p).starts_with('[')).unwrap_or(text.len());
    let top = &text[..cut];
    // `/^\s*developer_instructions\s*=/m` on that part.
    line_starts().filter(|p| *p <= top.len()).any(|p| {
        let rest = top[p..].trim_start_matches(is_js_space_char);
        rest.strip_prefix("developer_instructions").is_some_and(|r| r.trim_start_matches(is_js_space_char).starts_with('='))
    })
}

/// `text`, which unimux wrote, as the `developer_instructions` of a Codex that starts in `cwd` with `env` on top of unimux's own
/// environment. They replace those of the user's own config, so these stand before it. None when they cannot: the config is not
/// readable, or the project sets its own (Codex reads those only when it trusts the project).
pub fn beside_codex_instructions(text: &str, env: &[(String, String)], cwd: &Path) -> Option<String> {
    let given = env.iter().rfind(|(name, value)| name.eq_ignore_ascii_case("CODEX_HOME") && !value.is_empty());
    let home = given.map_or_else(unimux_core::home::codex_dir, |(_, dir)| dir.into());
    let read = |dir: &Path| std::fs::read_to_string(dir.join("config.toml")).unwrap_or_default();
    // Codex looks from the folder up to the root of its repository.
    let above = cwd.ancestors().position(|dir| dir.join(".git").exists()).unwrap_or(0);
    let mut projects = cwd.ancestors().take(above + 1).map(|dir| dir.join(".codex")).filter(|dir| *dir != home);
    if projects.any(|dir| codex_config_sets_instructions(read(&dir).trim_start_matches('\u{feff}'))) {
        return None;
    }
    let config = read(&home);
    let config = config.trim_start_matches('\u{feff}');
    if !codex_config_sets_instructions(config) {
        return Some(text.to_string());
    }
    let config = config.parse::<toml::Table>().ok()?;
    let own = config.get("developer_instructions")?.as_str()?.trim();
    Some(if own.is_empty() { text.to_string() } else { format!("{own}\n\n{text}") })
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod provider_tests;
