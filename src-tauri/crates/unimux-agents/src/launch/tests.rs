//! The launch line against the 1.1.4 reference (test/golden/launch.jsonl, scripts/goldens-launch.mjs) and the cases of
//! test/profiles.test.ts / termReset.test.ts that matter for the line.

use std::path::PathBuf;

use serde_json::{Value, json};

use super::*;

fn rows() -> Vec<Value> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../test/golden/launch.jsonl");
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    text.lines().filter(|l| !l.is_empty()).map(|l| unimux_core::js_json::parse(l).expect("golden row")).collect()
}

fn opt_str(v: &Value) -> Option<&str> {
    v.as_str()
}

fn line_out(r: Result<Option<String>, &'static str>) -> Value {
    match r {
        Ok(Some(line)) => Value::String(line),
        Ok(None) => Value::Null,
        Err(e) => json!({ "error": e }),
    }
}

#[test]
fn every_golden_row_answers_like_the_ts_reference() {
    let mut checked = 0;
    for row in rows() {
        let fn_name = row["fn"].as_str().unwrap();
        let args = row["args"].as_array().unwrap();
        let out = &row["out"];
        let got = match fn_name {
            "buildCliCommand" => line_out(build_cli_command(&json::profile(&args[0]), &json::options(&args[1]))),
            "buildLaunchCommand" => line_out(build_launch_command(&json::profile(&args[0]), &json::options(&args[1]))),
            "withResetTail" => {
                let shell = opt_str(&args[1]).and_then(Shell::parse).unwrap_or_default();
                Value::String(with_reset_tail(args[0].as_str().unwrap(), shell, opt_str(&args[2])))
            }
            "shellSafeText" => Value::String(shell_safe_text(args[0].as_str().unwrap())),
            "coordinatorSystemRules" => {
                let raw = (!args[0].is_null()).then_some(&args[0]);
                coordinator_system_rules(raw).map_or(Value::Null, Value::String)
            }
            "startupTaskPrompt" => {
                let tasks = args[0].as_array().unwrap();
                team::startup_task_prompt(tasks, args[1].as_str().unwrap(), args[2].as_str().unwrap(), opt_str(&args[3]))
                    .map_or(Value::Null, Value::String)
            }
            "resumeTaskPrompt" => {
                let tasks = args[0].as_array().unwrap();
                team::resume_task_prompt(tasks, args[1].as_str().unwrap(), args[2].as_str().unwrap())
                    .map_or(Value::Null, Value::String)
            }
            "readyStartupTasks" => {
                let tasks = args[0].as_array().unwrap();
                Value::Array(
                    team::ready_startup_tasks(tasks, args[1].as_str().unwrap()).iter().map(|t| t["id"].clone()).collect(),
                )
            }
            "claudeMcpConfig" => {
                Value::String(mcp_config::claude_mcp_config(args[0].as_str().unwrap(), args[1].as_str().unwrap()))
            }
            "userCodexInstructions" => Value::Bool(codex_config_sets_instructions(args[0].as_str().unwrap())),
            // Checked by unimux-pty (tests/launch_goldens.rs).
            "withShellIntegration" | "encodePowerShell" => continue,
            other => panic!("unknown golden fn {other}"),
        };
        assert_eq!(&got, out, "{fn_name} {}", Value::Array(args.clone()));
        checked += 1;
    }
    assert!(checked > 1500, "only {checked} rows checked");
}

fn opts(shell: Shell) -> LaunchOptions {
    LaunchOptions { shell, ..Default::default() }
}

fn claude() -> Profile {
    Profile { cli: "claude".into(), args: String::new() }
}

fn codex() -> Profile {
    Profile { cli: "codex".into(), args: String::new() }
}

#[test]
fn claude_puts_the_prompt_first_because_mcp_config_is_variadic() {
    let o = LaunchOptions {
        initial_prompt: Some(PromptFile { file: "/p/c1-1.txt".into(), text: "task".into() }),
        mcp: Some(McpLaunch {
            url: "u".into(),
            token_env: None,
            claude_config_path: Some("/d/mcp/c1.json".into()),
            ..Default::default()
        }),
        session_id: Some("s1".into()),
        ..opts(Shell::Bash)
    };
    let line = build_cli_command(&claude(), &o).unwrap().unwrap();
    assert_eq!(line, "claude \"$(cat '/p/c1-1.txt')\" --session-id s1 --mcp-config '/d/mcp/c1.json'");
}

#[test]
fn a_cell_model_replaces_the_profile_model_flag_and_a_bad_model_is_refused() {
    let p = Profile { cli: "claude".into(), args: "--model opus --verbose".into() };
    let line = build_cli_command(&p, &LaunchOptions { model: Some("sonnet".into()), ..opts(Shell::Pwsh) }).unwrap().unwrap();
    assert_eq!(line, "claude --verbose --model 'sonnet'");
    assert_eq!(build_cli_command(&p, &LaunchOptions { model: Some("a; rm".into()), ..opts(Shell::Pwsh) }), Err(INVALID_MODEL));
    assert_eq!(strip_model_flags("-m 'gpt 5' --x"), "  --x");
    assert_eq!(strip_model_flags("--model=\"a b\" -y"), "  -y");
    assert_eq!(strip_model_flags("--modelx y"), "--modelx y");
}

#[test]
fn codex_gets_notify_overrides_quoted_per_shell_and_the_mcp_server_with_its_token_variable() {
    let url = "http://127.0.0.1:51234/h/0123456789abcdef0123456789abcdef/cell-1/codex/89abcdef01234567";
    let o = LaunchOptions {
        codex_notify_url: Some(url.into()),
        mcp: Some(McpLaunch {
            url: "http://127.0.0.1:1/mcp".into(),
            token_env: Some("UNIMUX_MCP_TOKEN".into()),
            ..Default::default()
        }),
        ..opts(Shell::Cmd)
    };
    let line = build_cli_command(&codex(), &o).unwrap().unwrap();
    assert!(line.starts_with(&format!("codex -c \"notify=['curl','-s','--noproxy','*','-m','2','{url}','--data-raw']\"")));
    assert!(line.contains(
        "-c mcp_servers.unimux.url='http://127.0.0.1:1/mcp' -c mcp_servers.unimux.bearer_token_env_var='UNIMUX_MCP_TOKEN'"
    ));
    assert!(line.ends_with("-c mcp_servers.unimux.tool_timeout_sec=600"));
    // A URL that is not ours never reaches the line.
    let bad = LaunchOptions { codex_notify_url: Some("http://evil/'; x".into()), ..opts(Shell::Bash) };
    assert!(build_cli_command(&codex(), &bad).is_err());
}

#[test]
fn codex_line_lists_user_server_overrides_after_unimux() {
    let overrides: Vec<String> =
        ["command=\"npx\"", "args=[\"-y\",\"a b\"]"].iter().map(|o| format!("mcp_servers.gh.{o}")).collect();
    let mcp = |token_env: Option<&str>| McpLaunch {
        url: "http://127.0.0.1:1/mcp".into(),
        token_env: token_env.map(str::to_string),
        codex_user_overrides: overrides.clone(),
        ..Default::default()
    };
    let line = |shell: Shell, token_env: Option<&str>| {
        build_cli_command(&codex(), &LaunchOptions { mcp: Some(mcp(token_env)), ..opts(shell) }).unwrap().unwrap()
    };
    assert!(line(Shell::Bash, Some("UNIMUX_MCP_TOKEN")).ends_with(
        "-c mcp_servers.unimux.tool_timeout_sec=600 -c 'mcp_servers.gh.command=\"npx\"' -c 'mcp_servers.gh.args=[\"-y\",\"a b\"]'"
    ));
    // Windows PowerShell and cmd would drop the double quotes.
    assert_eq!(
        line(Shell::Pwsh, None),
        "codex -c tui.notifications=true -c 'mcp_servers.gh.command=''npx''' -c 'mcp_servers.gh.args=[''-y'',''a b'']'"
    );
    assert_eq!(
        line(Shell::Cmd, None),
        "codex -c tui.notifications=true -c \"mcp_servers.gh.command='npx'\" -c \"mcp_servers.gh.args=['-y','a b']\""
    );
    // A CLI started without a shell gets them as they are.
    let args = direct::cli_args(&codex(), &LaunchOptions { mcp: Some(mcp(None)), ..opts(Shell::Pwsh) }).unwrap();
    assert_eq!(args[2..], ["-c", overrides[0].as_str(), "-c", overrides[1].as_str()]);
}

/// `--strict-mcp-config` also ends the list of files of `--mcp-config`, and stands without one.
#[test]
fn an_agent_with_strict_servers_keeps_claude_from_loading_its_own() {
    let claude = Profile { cli: "claude".into(), args: "--verbose".into() };
    let mcp = McpLaunch { claude_config_path: Some("/d/c1.json".into()), ..Default::default() };
    let strict = |mcp: Option<McpLaunch>, shell| LaunchOptions { mcp, strict_mcp: true, ..opts(shell) };
    let line = |o: &LaunchOptions| build_cli_command(&claude, o).unwrap().unwrap();
    assert_eq!(line(&strict(Some(mcp.clone()), Shell::Bash)), "claude --mcp-config '/d/c1.json' --strict-mcp-config --verbose");
    assert_eq!(line(&strict(None, Shell::Bash)), "claude --strict-mcp-config --verbose");
    assert!(!line(&LaunchOptions { mcp: Some(mcp.clone()), ..opts(Shell::Bash) }).contains("--strict-mcp-config"));
    let args = direct::cli_args(&claude, &strict(Some(mcp), Shell::Pwsh)).unwrap();
    assert_eq!(args, ["--mcp-config", "/d/c1.json", "--strict-mcp-config", "--verbose"]);
    assert!(!build_cli_command(&codex(), &strict(None, Shell::Bash)).unwrap().unwrap().contains("strict"));
}

// codex-hooks "quotes the overrides for PowerShell, bash/zsh and cmd", "resumes the saved conversation of the cell with its
// own hook and keeps profile args and model", "keeps the plain terminal notifications when no hook url is given", "resumes
// each cell with its own saved conversation, in every shell"
#[test]
fn codex_resumes_each_cell_with_its_own_conversation_and_hook_in_every_shell() {
    let url = |cell: &str| format!("http://127.0.0.1:51234/h/0123456789abcdef0123456789abcdef/{cell}/codex/89abcdef01234567");
    let notify = |cell: &str| format!("notify=['curl','-s','--noproxy','*','-m','2','{}','--data-raw']", url(cell));
    let hooked = |shell: Shell| LaunchOptions { codex_notify_url: Some(url("c1")), ..opts(shell) };
    let ps = build_cli_command(&codex(), &hooked(Shell::Pwsh)).unwrap().unwrap();
    assert!(ps.starts_with(&format!("codex -c '{}' -c '", notify("c1").replace('\'', "''"))), "{ps}");
    let posix = build_cli_command(&codex(), &hooked(Shell::Bash)).unwrap().unwrap();
    assert!(posix.starts_with(&format!("codex -c '{}' -c '", notify("c1").replace('\'', "'\"'\"'"))), "{posix}");
    assert_eq!(build_cli_command(&codex(), &hooked(Shell::Zsh)).unwrap().unwrap(), posix);
    let cmd = build_cli_command(&codex(), &hooked(Shell::Cmd)).unwrap().unwrap();
    assert!(cmd.starts_with(&format!("codex -c \"{}\" -c \"", notify("c1"))), "{cmd}");
    for line in [&ps, &posix, &cmd] {
        assert!(!line.contains("tui.notifications=true"), "{line}");
    }
    // No hook URL: the plain terminal notifications.
    assert_eq!(build_cli_command(&codex(), &opts(Shell::Pwsh)).unwrap().unwrap(), "codex -c tui.notifications=true");

    let p = Profile { cli: "codex".into(), args: "--no-alt-screen".into() };
    let b = "019a1b2c-3d4e-7f80-9a1b-2c3d4e5f6071";
    let resume = LaunchOptions {
        resume: true,
        session_id: Some(b.into()),
        codex_notify_url: Some(url("c1")),
        model: Some("gpt-5".into()),
        ..opts(Shell::Bash)
    };
    let line = build_cli_command(&p, &resume).unwrap().unwrap();
    assert!(line.starts_with(&format!("codex resume {b} -c ")), "{line}");
    assert!(line.contains(&url("c1")) && line.ends_with("--no-alt-screen --model 'gpt-5'"), "{line}");
    assert!(!line.contains("tui.notifications=true"), "{line}");

    for (cell, id) in [("c1", "019a1b2c-3d4e-7f80-9a1b-000000000001"), ("c2", b)] {
        for shell in [Shell::Pwsh, Shell::Bash, Shell::Cmd] {
            let o = LaunchOptions { resume: true, session_id: Some(id.into()), codex_notify_url: Some(url(cell)), ..opts(shell) };
            let line = build_cli_command(&codex(), &o).unwrap().unwrap();
            assert!(line.starts_with(&format!("codex resume {id} -c ")), "{cell} {shell:?}: {line}");
            assert!(line.contains(&format!("/{cell}/codex/")), "{cell} {shell:?}: {line}");
        }
    }
}

#[test]
fn the_reset_tail_runs_however_the_cli_ended_and_posts_only_to_our_exit_url() {
    let url = "http://127.0.0.1:5/x/c1/0123456789abcdef";
    assert_eq!(
        with_reset_tail("claude", Shell::Bash, Some(url)),
        format!(
            "trap : INT; claude; __mc_exit=$?; curl -s --noproxy '*' -m 2 -X POST '{url}/'$__mc_exit >/dev/null 2>&1; printf '\\033[?1000;1002;1003;1005;1006;1015;1004;2004l\\033[<u'; trap - INT"
        )
    );
    // Windows shells never clear 1004 (ConPTY owns it).
    assert!(!with_reset_tail("claude", Shell::Pwsh, None).contains("1004"));
    assert!(!with_reset_tail("claude", Shell::Cmd, Some("http://127.0.0.1:5/x/c1/0123456789abcdef & calc")).contains("calc"));
    assert_eq!(start_clear(Shell::Cmd), "cls & ");
}

#[test]
fn shell_safe_text_leaves_plain_words_only() {
    assert_eq!(shell_safe_text("a \"b\" & c$d\\e\n"), "a b c d e");
    assert!(coordinator_system_rules(Some(&json!({"mode": "ask"}))).is_none());
    let rules = coordinator_system_rules(Some(&json!({"maxAgents": 7}))).unwrap();
    assert!(rules.contains("Use at most 7 agents at once."));
}

#[test]
fn codex_config_instructions_count_only_at_the_top_level() {
    assert!(codex_config_sets_instructions("model = 1\ndeveloper_instructions = \"x\"\n[t]\n"));
    assert!(!codex_config_sets_instructions("[t]\ndeveloper_instructions = \"x\"\n"));
    assert!(!codex_config_sets_instructions("# developer_instructions = 1"));
}

#[test]
fn launch_line_answer_has_the_cli_line_and_the_full_typed_line() {
    let (answer, code) = json::launch_line_answer(&json!({
        "profile": {"id": "codex", "name": "Codex", "cli": "codex", "args": ""},
        "opts": {"mode": "new", "shell": "bash", "mcp": {"url": "http://127.0.0.1:65000/mcp", "tokenEnv": "UNIMUX_MCP_TOKEN"}},
    }));
    assert_eq!(code, 0);
    let line = answer["line"].as_str().unwrap();
    assert!(line.starts_with("codex -c tui.notifications=true -c 'mcp_servers.unimux.url=\"http://127.0.0.1:65000/mcp\"'"));
    assert!(answer["launch"].as_str().unwrap().contains(line));
    let (shell, _) = json::launch_line_answer(&json!({"profile": {"cli": "shell"}, "opts": {"mode": "new"}}));
    assert_eq!(shell, json!({"line": null, "launch": null}));
    let (bad, code) = json::launch_line_answer(&json!({"profile": {"cli": "claude"}, "opts": {"mode": "new", "model": "x y"}}));
    assert_eq!((bad["error"].as_str(), code), (Some("MC_FAILED"), 1));
}

fn build(profile: &Profile, opts: LaunchOptions) -> String {
    build_cli_command(profile, &opts).unwrap().unwrap()
}

fn agent(text: &str, shell: Shell) -> LaunchOptions {
    LaunchOptions { agent_instructions: Some(text.into()), ..opts(shell) }
}

#[test]
fn claude_line_appends_agent_instructions() {
    let line = build(&claude(), agent("Line one\nSay \"hi\" $HOME", Shell::Pwsh));
    assert!(line.contains("--append-system-prompt 'Line one\nSay \"hi\" $HOME'"), "{line}");
    let line = build(&claude(), agent("a file\r\nof\x1b[31m Windows\x03\r\n", Shell::Bash));
    assert!(line.ends_with("--append-system-prompt 'a file\nof[31m Windows'"), "{line}");
    assert_eq!(build(&claude(), agent(" \n", Shell::Pwsh)), "claude", "an agent without instructions");
}

#[test]
fn codex_line_sets_developer_instructions_as_toml() {
    let line = build(&codex(), agent("a\n\"b\"", Shell::Bash));
    assert!(line.contains(r#"'developer_instructions="a\n\"b\""'"#), "{line}");
}

#[test]
fn agent_instructions_come_before_coordinator_rules() {
    let with_rules = |shell| LaunchOptions { system_prompt: Some("the rules".into()), ..agent("Be brief.\nAsk \"why\".", shell) };
    let line = build(&claude(), with_rules(Shell::Bash));
    assert!(line.ends_with("--append-system-prompt 'Be brief.\nAsk \"why\".\n\nthe rules'"), "{line}");
    let line = build(&codex(), with_rules(Shell::Bash));
    assert!(line.ends_with(r#"'developer_instructions="Be brief.\nAsk \"why\".\n\nthe rules"'"#), "{line}");
    // Only cmd squeezes the text.
    let line = build(&claude(), with_rules(Shell::Cmd));
    assert!(line.ends_with("--append-system-prompt \"Be brief. Ask why . the rules\""), "{line}");
    let line = build(&codex(), with_rules(Shell::Cmd));
    assert!(line.ends_with("\"developer_instructions='Be brief. Ask why . the rules'\""), "{line}");
}

#[test]
fn agent_instructions_never_leave_their_argument() {
    // PowerShell takes typographic quotes for single ones; Windows PowerShell hands double quotes on unescaped.
    let line = build(&claude(), agent("don\u{2019}t; calc", Shell::Pwsh));
    assert!(line.ends_with("--append-system-prompt 'don\u{2019}\u{2019}t; calc'"), "{line}");
    let line = build(&claude(), agent(r#"a "b" c:\"d" e\"#, Shell::Powershell));
    assert!(line.ends_with(r#"--append-system-prompt 'a \"b\" c:\\\"d\" e\\'"#), "{line}");
    let line = build(&codex(), agent("a\n\"b\"", Shell::Powershell));
    assert!(line.ends_with(r#"'developer_instructions=\"a\n\\\"b\\\"\"'"#), "{line}");
}

/// Not a test: `windows_powershell_passes_the_texts_on_whole` starts it to see what a program gets.
#[test]
fn notes_its_arguments() {
    let Some(file) = std::env::var_os("UNIMUX_TEST_ARGS_FILE") else { return };
    let args: Vec<String> = std::env::args().skip_while(|a| a != "--").skip(1).collect();
    std::fs::write(file, serde_json::to_string(&args).unwrap()).unwrap();
}

#[cfg(windows)]
#[test]
fn windows_powershell_passes_the_texts_on_whole() {
    let dir = tempfile::tempdir().unwrap();
    let (script, got) = (dir.path().join("line.txt"), dir.path().join("args.json"));
    let exe = std::env::current_exe().unwrap();
    // As the .ps1 of npm hands them on.
    let shim = |cli: &str| {
        let exe = ps_quote(&exe.to_string_lossy());
        format!("function {cli} {{ & {exe} launch::tests::notes_its_arguments --exact -- $args }}\n")
    };
    let texts = ["You check things.\n\nTwo \"lines\" \\", "Say:\"a b\"", "\"a b\" c", "one", "say:\"a\"\\", "x\"y z"];
    for profile in [claude(), codex()] {
        for text in texts {
            let opts = agent(text, Shell::Powershell);
            std::fs::write(&script, format!("{}{}", shim(&profile.cli), build(&profile, opts.clone()))).unwrap();
            let line = saved_line(&script.to_string_lossy(), Shell::Powershell).unwrap();
            let status = std::process::Command::new("powershell.exe")
                .args(["-NoProfile", "-NonInteractive", "-Command", &line])
                .env("UNIMUX_TEST_ARGS_FILE", &got)
                .stdout(std::process::Stdio::null())
                .status()
                .unwrap();
            assert!(status.success());
            let args: Vec<String> = serde_json::from_str(&std::fs::read_to_string(&got).unwrap()).unwrap();
            let args: Vec<&str> = args.iter().map(|a| a.trim_start()).collect();
            assert_eq!(args, direct::cli_args(&profile, &opts).unwrap(), "{text}");
        }
    }
}

// What no direct start takes (arguments with quotes, a `%`) is typed: cmd.exe must get one line and no operator of its own.
#[cfg(windows)]
#[test]
fn a_typed_line_reaches_a_batch_file_whole() {
    let dir = tempfile::tempdir().unwrap();
    let (script, got) = (dir.path().join("line.txt"), dir.path().join("args.json"));
    let exe = std::env::current_exe().unwrap();
    let batch = format!("@\"{}\" launch::tests::notes_its_arguments --exact -- %*\r\n", exe.display());
    for cli in ["claude", "codex"] {
        std::fs::write(dir.path().join(format!("{cli}.cmd")), &batch).unwrap();
    }
    let path = std::env::join_paths(
        std::iter::once(dir.path().to_path_buf()).chain(std::env::split_paths(&std::env::var_os("PATH").unwrap())),
    )
    .unwrap();
    let prompts = ["Do 100% of it!\nThen say \"hi\" & stop\\", "one&two", "it\u{2019}s|(x)\\"];
    for cli in ["claude", "codex"] {
        for prompt in prompts {
            let bare = Profile { cli: cli.into(), args: String::new() };
            let quoted = Profile { args: "--allowedTools \"Bash(git *)\"".into(), ..bare.clone() };
            let opts = LaunchOptions {
                batch_alone: true,
                claude_settings_path: Some("C:\\A&B\\s.json".into()),
                extra_args: vec!["-c".into(), "x=\"a&b\"".into()],
                mcp: Some(McpLaunch {
                    url: "http://127.0.0.1:1/mcp".into(),
                    token_env: Some("T".into()),
                    codex_user_overrides: vec!["mcp_servers.u.args=[\"c&d\",\"e f\"]".into()],
                    ..Default::default()
                }),
                initial_prompt: Some(PromptFile { file: "C:\\none".into(), text: prompt.into() }),
                ..agent("You \"check\" things.\n\n## Skills\n- tone", Shell::Powershell)
            };
            std::fs::write(&script, build(&quoted, opts.clone())).unwrap();
            let line = saved_line(&script.to_string_lossy(), Shell::Powershell).unwrap();
            let status = std::process::Command::new("powershell.exe")
                .args(["-NoProfile", "-NonInteractive", "-Command", &line])
                .env("UNIMUX_TEST_ARGS_FILE", &got)
                .env("PATH", &path)
                .stdout(std::process::Stdio::null())
                .status()
                .unwrap();
            assert!(status.success());
            let args: Vec<String> = serde_json::from_str(&std::fs::read_to_string(&got).unwrap()).unwrap();
            // The same as without the shell; the user's own arguments stand before the prompt of Codex.
            let mut wanted = direct::cli_args(&bare, &opts).unwrap();
            wanted.iter_mut().filter(|a| *a == "x=\"a&b\"").for_each(|a| *a = "x='a&b'".into());
            let at = if cli == "codex" { wanted.len() - 1 } else { wanted.len() };
            wanted.splice(at..at, ["--allowedTools".to_string(), "Bash(git *)".to_string()]);
            assert_eq!(args, wanted, "{prompt}");
            assert!(args.iter().any(|a| a.contains("You check things. ## Skills - tone")), "{args:?}");
            std::fs::remove_file(&got).unwrap();
        }
    }
}

#[test]
fn too_long_agent_instructions_are_refused() {
    let o = agent(&"x".repeat(AGENT_INSTRUCTIONS_MAX + 1), Shell::Pwsh);
    assert_eq!(build_cli_command(&claude(), &o), Err(AGENT_INSTRUCTIONS_TOO_LONG));
    assert_eq!(direct::cli_args(&claude(), &o), None);
    assert!(
        build_cli_command(&claude(), &agent(&"\u{17c}".repeat(AGENT_INSTRUCTIONS_MAX), Shell::Pwsh)).is_ok(),
        "characters, not bytes"
    );
}

#[test]
fn a_direct_start_passes_agent_instructions_as_one_argument() {
    let text = "Line one\nSay \"hi\" 100% $HOME";
    assert_eq!(direct::cli_args(&claude(), &agent(text, Shell::Powershell)).unwrap(), ["--append-system-prompt", text]);
    let args = direct::cli_args(&codex(), &agent("a\n\"b\"", Shell::Pwsh)).unwrap();
    assert_eq!(args.last().unwrap(), r#"developer_instructions="a\n\"b\"""#);
}

#[test]
fn a_saved_line_is_typed_as_one_short_line() {
    assert_eq!(saved_line("/p/it's.txt", Shell::Zsh).unwrap(), "eval \"$(cat '/p/it'\"'\"'s.txt')\"");
    let ps = ". ([scriptblock]::Create((Get-Content -Raw -Encoding utf8 -LiteralPath 'D:\\p\\c1.txt')))";
    assert_eq!(saved_line("D:\\p\\c1.txt", Shell::Pwsh).unwrap(), ps);
    assert_eq!(saved_line("D:\\p\\c1.txt", Shell::Cmd), None);
}

#[test]
fn generated_instructions_stand_behind_those_of_the_users_codex_config() {
    let dir = tempfile::tempdir().unwrap();
    let (home, repo) = (dir.path().join("home"), dir.path().join("repo"));
    let cwd = repo.join("sub");
    for made in [&home, &cwd, &repo.join(".git"), &repo.join(".codex")] {
        std::fs::create_dir_all(made).unwrap();
    }
    let env = [("CODEX_HOME".to_string(), home.to_string_lossy().into_owned())];
    let told = || beside_codex_instructions("skills", &env, &cwd);
    assert_eq!(told().as_deref(), Some("skills"));
    let config = |text: &str| std::fs::write(home.join("config.toml"), text).unwrap();
    config("model = \"x\"\ndeveloper_instructions = \"\"\"\nHouse \\\"rules\\\".\n\"\"\"\n");
    assert_eq!(told().as_deref(), Some("House \"rules\".\n\nskills"));
    config("developer_instructions = \"x\"\nbroken = \n");
    assert_eq!(told(), None);
    config("");
    // Only up to the root of the repository.
    std::fs::create_dir_all(dir.path().join(".codex")).unwrap();
    std::fs::write(dir.path().join(".codex/config.toml"), "developer_instructions = 'y'").unwrap();
    assert_eq!(told().as_deref(), Some("skills"));
    std::fs::write(repo.join(".codex/config.toml"), "developer_instructions = 'y'").unwrap();
    assert_eq!(told(), None);
}
