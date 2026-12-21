//! The launch line of the providers beyond Claude and Codex against the hand-reviewed rows of
//! test/golden/launch-providers.jsonl, and their direct start on Windows.

use std::path::Path;

use super::direct::{CliProgram, cli_args, find_provider_cli};
use super::*;

fn rows() -> Vec<serde_json::Value> {
    let text =
        std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../test/golden/launch-providers.jsonl")).unwrap();
    text.lines().filter(|l| !l.trim().is_empty()).map(|l| serde_json::from_str(l).unwrap()).collect()
}

#[test]
fn provider_rows_match_the_reviewed_golden() {
    let mut n = 0;
    for row in rows() {
        assert_eq!(row["fn"], "buildCliCommand");
        let profile = json::profile(&row["profile"]);
        let opts = json::options(&row["options"]);
        let got = build_cli_command(&profile, &opts).map_err(str::to_string);
        let want: Result<Option<String>, String> = match &row["out"] {
            serde_json::Value::Null => Ok(None),
            serde_json::Value::String(s) => Ok(Some(s.clone())),
            other => Err(other["error"].as_str().unwrap().to_string()),
        };
        assert_eq!(got, want, "{row}");
        n += 1;
    }
    assert!(n >= 13 * 4, "four rows per new provider at least");
}

#[test]
fn every_new_provider_with_a_cli_mode_has_its_reviewed_rows() {
    let rows = rows();
    for d in unimux_providers::registry().providers.iter().filter(|d| !matches!(d.id.as_str(), "claude" | "codex")) {
        let count = rows.iter().filter(|r| r["profile"]["cli"] == d.id.as_str()).count();
        if d.tui.is_some() {
            assert!(count >= 4, "{}: {count} rows", d.id);
        }
    }
}

#[test]
fn unknown_provider_builds_no_command() {
    let profile = Profile { cli: "future-cli".into(), args: "--x".into() };
    assert_eq!(build_cli_command(&profile, &LaunchOptions::default()), Ok(None));
    let profile = Profile { cli: "antigravity".into(), args: String::new() };
    assert_eq!(build_cli_command(&profile, &LaunchOptions::default()), Ok(None), "no CLI mode");
}

#[test]
fn the_descriptor_in_the_options_wins_over_the_registry_row() {
    let mut d = unimux_providers::registry().get("gemini").unwrap().clone();
    d.binary = "my-gemini".into();
    d.tui.as_mut().unwrap().args = vec!["--flag".into()];
    let opts = LaunchOptions { descriptor: Some(d.clone()), model: Some("m".into()), ..Default::default() };
    let gemini = Profile { cli: "gemini".into(), args: String::new() };
    assert_eq!(build_cli_command(&gemini, &opts), Ok(Some("my-gemini --flag --model m".into())));
    // A custom id the registry does not know builds its line from the descriptor alone.
    let custom = Profile { cli: "custom-mine".into(), args: "--x".into() };
    assert_eq!(build_cli_command(&custom, &opts), Ok(Some("my-gemini --flag --model m --x".into())));
    // Claude and Codex never read it.
    let claude = Profile { cli: "claude".into(), args: String::new() };
    assert_eq!(
        build_cli_command(&claude, &LaunchOptions { descriptor: Some(d), ..Default::default() }),
        Ok(Some("claude".into()))
    );
}

#[test]
fn the_launch_command_wraps_a_provider_line_like_any_other() {
    let profile = Profile { cli: "goose".into(), args: String::new() };
    let line = build_launch_command(&profile, &LaunchOptions { shell: Shell::Bash, ..Default::default() }).unwrap().unwrap();
    assert!(line.starts_with("printf '\\033[H\\033[2J\\033[3J'; trap : INT; goose; "), "{line}");
}

#[test]
fn direct_arguments_of_a_provider_are_its_line_without_the_binary() {
    let mut compared = 0;
    for row in rows() {
        let profile = json::profile(&row["profile"]);
        let opts = json::options(&row["options"]);
        let Ok(Some(line)) = build_cli_command(&profile, &opts) else {
            assert_eq!(cli_args(&profile, &opts), None, "{row}");
            continue;
        };
        let direct = cli_args(&profile, &opts);
        if !matches!(opts.shell, Shell::Pwsh | Shell::Powershell | Shell::Cmd) {
            assert_eq!(direct, None, "{row}");
            continue;
        }
        if line.contains(['\'', '"']) {
            continue;
        }
        let words: Vec<String> = line.split(' ').map(str::to_string).collect();
        assert_eq!(direct.as_deref(), Some(&words[1..]), "{row}");
        compared += 1;
    }
    assert!(compared >= 12, "compared {compared}");
    // Profile arguments in shell syntax keep the typed line.
    let quoted = Profile { cli: "gemini".into(), args: "--x '$y'".into() };
    assert_eq!(cli_args(&quoted, &LaunchOptions::default()), None);
}

#[test]
fn a_provider_is_looked_up_by_its_binary_and_the_detected_path_wins() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("bin");
    std::fs::create_dir(&bin).unwrap();
    std::fs::write(bin.join("cursor-agent.exe"), b"").unwrap();
    std::fs::write(bin.join("cursor.exe"), b"").unwrap();
    let env = vec![("PATH".to_string(), bin.to_string_lossy().into_owned())];
    let cursor = unimux_providers::registry().get("cursor").unwrap();
    assert_eq!(
        find_provider_cli(cursor, None, Shell::Pwsh, &env, dir.path()),
        Some(CliProgram::Exe(bin.join("cursor-agent.exe")))
    );
    let detected = dir.path().join("found").join("cursor-agent.cmd");
    std::fs::create_dir(detected.parent().unwrap()).unwrap();
    std::fs::write(&detected, b"@echo off\r\n").unwrap();
    assert_eq!(
        find_provider_cli(cursor, Some(&detected), Shell::Pwsh, &env, dir.path()),
        Some(CliProgram::Batch(detected.clone()))
    );
    // A detected path of another kind (a .ps1) falls back to the lookup; a POSIX shell never starts directly.
    let ps1 = dir.path().join("found").join("cursor-agent.ps1");
    std::fs::write(&ps1, b"").unwrap();
    assert_eq!(
        find_provider_cli(cursor, Some(&ps1), Shell::Cmd, &env, Path::new("C:\\nowhere")),
        Some(CliProgram::Exe(bin.join("cursor-agent.exe")))
    );
    assert_eq!(find_provider_cli(cursor, Some(&detected), Shell::Bash, &env, dir.path()), None);
    // direct_launch starts the binary, not the profile id.
    let profile = Profile { cli: "cursor".into(), args: String::new() };
    let cmd = direct::direct_launch(&profile, &LaunchOptions::default(), &env, dir.path()).unwrap();
    assert!(cmd.file.ends_with("cursor-agent.exe"), "{}", cmd.file);
}

fn custom_with_command(command: &str) -> (Profile, LaunchOptions) {
    let item =
        serde_json::json!({ "id": "custom-gw", "name": "GW", "command": command, "args": ["--fast"], "env": [], "mode": "cli" });
    let descriptor = unimux_providers::custom::descriptor_for_custom(&item);
    assert!(descriptor.is_some());
    (Profile { cli: "custom-gw".into(), args: String::new() }, LaunchOptions { descriptor, ..Default::default() })
}

#[test]
fn a_custom_command_that_is_a_path_is_quoted_for_the_shell() {
    let line = |command: &str, shell: Shell| {
        let (profile, opts) = custom_with_command(command);
        build_cli_command(&profile, &LaunchOptions { shell, ..opts }).unwrap().unwrap()
    };
    let win = "C:\\Program Files\\gw\\gw.exe";
    assert_eq!(line(win, Shell::Pwsh), "& 'C:\\Program Files\\gw\\gw.exe' --fast");
    assert_eq!(line(win, Shell::Powershell), "& 'C:\\Program Files\\gw\\gw.exe' --fast");
    assert_eq!(line(win, Shell::Cmd), "\"C:\\Program Files\\gw\\gw.exe\" --fast");
    assert_eq!(line("/Applications/My App/bin/x", Shell::Zsh), "'/Applications/My App/bin/x' --fast");
    assert_eq!(line("/Applications/My App/bin/x", Shell::Bash), "'/Applications/My App/bin/x' --fast");
    // The shell still expands the home folder.
    assert_eq!(line("~/my tools/gw", Shell::Zsh), "~/'my tools/gw' --fast");
    assert_eq!(line("~/bin/gw", Shell::Bash), "~/bin/gw --fast");
    // A plain word stays as it is.
    for shell in [Shell::Pwsh, Shell::Powershell, Shell::Cmd, Shell::Zsh, Shell::Bash] {
        assert_eq!(line("gw", shell), "gw --fast");
        assert_eq!(line("/usr/local/bin/gw", shell), "/usr/local/bin/gw --fast");
    }
}

#[test]
fn a_custom_command_that_is_an_absolute_program_path_starts_directly() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("My Tools");
    std::fs::create_dir(&folder).unwrap();
    let exe = folder.join("gw.exe");
    let command = exe.to_string_lossy().into_owned();
    let (profile, opts) = custom_with_command(&command);
    let env = vec![("PATH".to_string(), String::new())];
    assert_eq!(direct::direct_launch(&profile, &opts, &env, dir.path()), None, "no such file: the typed line stays");
    std::fs::write(&exe, b"").unwrap();
    let cmd = direct::direct_launch(&profile, &opts, &env, dir.path()).unwrap();
    assert_eq!(cmd.file, command);
    assert!(cmd.cmdline.ends_with("gw.exe\" --fast"), "{}", cmd.cmdline);
}

#[test]
fn codex_extra_args_stand_right_after_codex_in_the_line_and_the_direct_start() {
    let codex = Profile { cli: "codex".into(), args: "--full-auto".into() };
    let extra_args = unimux_providers::flavor::codex_env_overrides(&[(
        "OPENAI_BASE_URL".to_string(),
        "https://gw.example/v1?a=1&b=2".to_string(),
    )]);
    let line = |shell| {
        let opts = LaunchOptions { shell, extra_args: extra_args.clone(), ..Default::default() };
        build_cli_command(&codex, &opts).unwrap().unwrap()
    };
    assert!(line(Shell::Pwsh).starts_with("codex -c 'model_provider=\"unimux-gateway\"' -c "));
    assert!(line(Shell::Zsh).contains("-c 'model_providers.unimux-gateway.base_url=\"https://gw.example/v1?a=1&b=2\"' "));
    assert!(line(Shell::Cmd).contains("-c \"model_providers.unimux-gateway.base_url='https://gw.example/v1?a=1&b=2'\" "));
    assert!(line(Shell::Pwsh).ends_with(" -c tui.notifications=true --full-auto"));
    let opts = LaunchOptions { extra_args: extra_args.clone(), ..Default::default() };
    let direct = super::direct::cli_args(&codex, &opts).unwrap();
    assert_eq!(direct[..extra_args.len()], extra_args);
    // Claude ignores them.
    let claude = Profile { cli: "claude".into(), args: String::new() };
    assert_eq!(build_cli_command(&claude, &opts), build_cli_command(&claude, &LaunchOptions::default()));
}
