//! The Auto level of Claude: its own permission mode `auto`, where a check of the vendor decides about each call, with the
//! questions that unimux wants asked whatever that check says. The program or the account may not have the mode: then it stays in
//! `acceptEdits`, and unimux lets ordinary commands through itself (`consents`).
//!
//! VERIFIED with 2.1.358: `set_permission_mode` answers `{"mode":"auto"}` or an error (`auto_mode_settings` when the settings
//! turn it off, `invalid_mode`); `get_settings` answers the settings of all sources merged, in `effective`; each change of the
//! mode is told in `permissionMode` of a `system` line. DOCUMENTED: a rule in `permissions.ask` asks in every mode.
use std::collections::HashSet;

use serde_json::{Value, json};

/// The ids of the two requests that go out behind `initialize`.
const MODE: &str = "unimux-auto-mode";
const SETTINGS: &str = "unimux-settings";

/// What always asks: publishing, installs for the whole computer, administrator rights, files with secrets, and the tools of
/// unimux, of which the `approval` tool lets through what needs no question.
const ASKS: &[&str] = &[
    "git push:*",
    "git -C * push*",
    "git -c * push*",
    "npm publish:*",
    "pnpm publish:*",
    "yarn publish:*",
    "yarn npm publish:*",
    "cargo publish:*",
    "twine upload:*",
    "gem push:*",
    "dotnet nuget push:*",
    "docker push:*",
    "gh release create:*",
    "gh pr merge:*",
    "gh repo create:*",
    "gh gist create:*",
    "npm install -g:*",
    "npm i -g:*",
    "sudo:*",
    "winget:*",
    "choco:*",
    "scoop:*",
    "brew install:*",
];
#[rustfmt::skip]
const OTHER_ASKS: &[&str] = &[
    "mcp__unimux", "Read(**/.env)", "Read(**/.env.local)", "Read(**/.env.*.local)", "Read(**/.env.development)",
    "Read(**/.env.production)", "Read(**/.env.staging)", "Read(**/.env.test)", "Read(**/*.env)", "Read(**/.dev.vars)",
    "Read(**/.pypirc)", "Read(**/*.pem)", "Read(**/id_rsa)", "Read(**/id_ed25519)", "Read(~/.ssh/**)",
    "Read(~/.aws/**)",
];

/// What starts a script or a target of the project, and the words in its name that send something out or drop data: the same as
/// `consents::command` knows, as far as a pattern can say it.
const RUNNERS: &[&str] = &["npm run", "npm run-script", "pnpm run", "pnpm", "yarn run", "yarn", "bun run", "bun", "make"];
/// Also behind the name of a script: `npm run cargo -- publish`.
const SENDING: &[&str] = &["deploy", "publish"];
const DOES_MORE: &[&str] = &["push", "upload", "reset", "drop", "migrat", "destroy", "seed", "wipe", "purge", "rollback"];
/// Not every `-release`, which would be `cargo build --release` too.
const RELEASES: &[&str] = &["release", "*:release", "prerelease", "pre-release", "create-release", "make-release", "cut-release"];

/// The words stand at the beginning of a name, so that the file of a test (`-- src/deploy.test.ts`) asks nothing.
fn script_asks() -> impl Iterator<Item = String> {
    let starting = |befores: &'static [&str], words: &'static [&str]| {
        befores.iter().flat_map(|before| words.iter().map(move |word| format!("{before}{word}")))
    };
    let sending = starting(&["", "pre", "*:", "*-", "* "], SENDING);
    let more = starting(&["", "*:", "*-"], DOES_MORE);
    let names: Vec<String> = sending.chain(more).chain(RELEASES.iter().map(|name| name.to_string())).collect();
    RUNNERS.iter().flat_map(move |runner| names.clone().into_iter().map(move |name| format!("{runner} {name}*")))
}

fn rules() -> impl Iterator<Item = String> {
    let shells = ["Bash", "PowerShell"].into_iter().flat_map(|shell| {
        let commands = ASKS.iter().map(|rule| rule.to_string()).chain(script_asks());
        commands.map(move |rule| format!("{shell}({rule})"))
    });
    shells.chain(OTHER_ASKS.iter().map(|rule| rule.to_string()))
}

/// The `--settings` file.
pub(super) fn settings() -> String {
    json!({ "permissions": { "ask": rules().collect::<Vec<_>>() } }).to_string()
}

/// The lines that ask for the mode, and for what the user's own settings say.
pub(super) fn requests() -> [String; 2] {
    let request = |id: &str, request: Value| json!({ "type": "control_request", "request_id": id, "request": request });
    [
        request(MODE, json!({ "subtype": "set_permission_mode", "mode": "auto" })).to_string(),
        request(SETTINGS, json!({ "subtype": "get_settings" })).to_string(),
    ]
}

/// What is known of the mode; `None` until the CLI said it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(super) struct AutoMode {
    /// The mode decides by itself what it asks about: `auto`, `plan` and any that is not known here.
    is_on: Option<bool>,
    pub is_planning: bool,
    /// The user has rules or hooks of their own that ask.
    has_own_asks: Option<bool>,
}

impl AutoMode {
    /// Whether what the CLI asks about needs the user: it decides itself, the user told it to ask, or nobody knows yet.
    pub fn asks_on_purpose(self) -> bool {
        (self.is_on, self.has_own_asks) != (Some(false), Some(false))
    }

    /// Reads a line of the CLI. `true`: it answers one of [`requests`] and is for nobody else.
    pub fn read(&mut self, line: &str) -> bool {
        // Few lines hold these words: the others are not parsed.
        let is_answer = line.contains(MODE) || line.contains(SETTINGS);
        if !is_answer && !line.contains("\"permissionMode\"") {
            return false;
        }
        let Ok(message) = serde_json::from_str::<Value>(line) else { return false };
        if message["type"] == "system" {
            // Also when the CLI takes the mode back later, as for an account without it.
            if let Some(mode) = message["permissionMode"].as_str() {
                self.is_on = Some(!matches!(mode, "default" | "manual" | "acceptEdits"));
                self.is_planning = mode == "plan";
            }
            return false;
        }
        let response = &message["response"];
        let is_done = response["subtype"] == "success";
        match response["request_id"].as_str().filter(|_| message["type"] == "control_response") {
            Some(MODE) => self.is_on = Some(self.is_planning || is_done && response["response"]["mode"] == "auto"),
            // Only this is kept of the answer: it may hold keys.
            Some(SETTINGS) => {
                let effective = Some(&response["response"]["effective"]).filter(|settings| is_done && settings.is_object());
                self.has_own_asks = effective.map(has_own_asks);
            }
            _ => return false,
        }
        true
    }
}

fn has_own_asks(settings: &Value) -> bool {
    let ours: HashSet<String> = rules().collect();
    let is_own = |rule: &Value| rule.as_str().is_none_or(|rule| !ours.contains(rule));
    let is_empty = |v: &Value| v.is_null() || v.as_array().is_some_and(Vec::is_empty);
    let asks = &settings["permissions"]["ask"];
    let has_rule = !is_empty(asks) && asks.as_array().is_none_or(|rules| rules.iter().any(is_own));
    let hooks = &settings["hooks"];
    has_rule || ["PreToolUse", "PermissionRequest"].iter().any(|event| !is_empty(&hooks[*event]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn answer(id: &str, response: Value) -> String {
        json!({ "type": "control_response", "response": { "subtype": "success", "request_id": id, "response": response } })
            .to_string()
    }

    fn refusal(id: &str) -> String {
        json!({ "type": "control_response", "response": { "subtype": "error", "request_id": id, "error": "no" } }).to_string()
    }

    fn mode_after(lines: &[String]) -> AutoMode {
        let mut mode = AutoMode::default();
        for line in lines {
            mode.read(line);
        }
        mode
    }

    #[test]
    fn unimux_lets_nothing_through_while_the_mode_of_claude_decides() {
        let plain = answer(SETTINGS, json!({ "effective": {} }));
        assert!(mode_after(&[answer(MODE, json!({ "mode": "auto" })), plain.clone()]).asks_on_purpose());
        assert!(!mode_after(&[refusal(MODE), plain.clone()]).asks_on_purpose());
        // An account without the mode is only told later, and the way back works too.
        let told = |mode: &str| json!({ "type": "system", "subtype": "status", "permissionMode": mode }).to_string();
        let on = [answer(MODE, json!({ "mode": "auto" })), plain];
        assert!(!mode_after(&[on.as_slice(), &[told("default")]].concat()).asks_on_purpose());
        assert!(mode_after(&[on.as_slice(), &[told("default"), told("auto")]].concat()).asks_on_purpose());
        // A plan the user or Claude began, whatever the account has.
        let planning = mode_after(&[refusal(MODE), on[1].clone(), told("plan")]);
        assert!(planning.asks_on_purpose() && planning.is_planning);
        let worked = mode_after(&[refusal(MODE), on[1].clone(), told("plan"), told("acceptEdits")]);
        assert!(!worked.asks_on_purpose() && !worked.is_planning);
        // A tool that prints such a line says nothing.
        let quoted = json!({ "type": "user", "permissionMode": "default", "text": told("default") }).to_string();
        assert!(mode_after(&[on.as_slice(), &[quoted]].concat()).asks_on_purpose());
    }

    #[test]
    fn a_question_the_user_wants_or_an_unknown_answer_stays_a_question() {
        let after = |settings: Value| mode_after(&[refusal(MODE), answer(SETTINGS, json!({ "effective": settings }))]);
        let ours: Value = serde_json::from_str(&settings()).unwrap();
        assert!(!after(ours.clone()).asks_on_purpose());
        let mut more = ours;
        more["permissions"]["ask"].as_array_mut().unwrap().push(json!("Bash(npm run *)"));
        assert!(after(more).asks_on_purpose());
        assert!(after(json!({ "permissions": { "ask": "odd" } })).asks_on_purpose());
        assert!(after(json!({ "hooks": { "PreToolUse": [{ "hooks": [] }] } })).asks_on_purpose());
        // Nothing is known: right after the start, and with a CLI that does not know the request.
        assert!(AutoMode::default().asks_on_purpose());
        assert!(mode_after(&[refusal(MODE)]).asks_on_purpose());
        assert!(mode_after(&[refusal(MODE), refusal(SETTINGS)]).asks_on_purpose());
        assert!(mode_after(&[refusal(MODE), answer(SETTINGS, json!({}))]).asks_on_purpose());
    }

    #[test]
    fn only_the_answers_to_its_requests_are_kept_from_the_thread() {
        let mut mode = AutoMode::default();
        assert!(mode.read(&answer(MODE, json!({ "mode": "auto" }))) && mode.read(&refusal(SETTINGS)));
        let init = json!({ "type": "system", "subtype": "init", "permissionMode": "auto" }).to_string();
        assert!(!mode.read(&init) && !mode.read(&answer("other", json!({}))) && !mode.read("{\"type\":\"assistant\"}"));
    }

    #[test]
    fn pushing_publishing_and_the_tools_of_unimux_always_ask() {
        let rules: Value = serde_json::from_str(&settings()).unwrap();
        let has = |rule: &str| rules["permissions"]["ask"].as_array().unwrap().iter().any(|r| r == rule);
        for rule in [
            "Bash(git push:*)",
            "PowerShell(git push:*)",
            "Bash(npm publish:*)",
            "Bash(sudo:*)",
            "mcp__unimux",
            "Read(**/.env.local)",
            "Bash(npm run deploy*)",
            "Bash(npm run * publish*)",
            "Bash(npm run-script *:reset*)",
            "Bash(npm run create-release*)",
            "PowerShell(bun deploy*)",
            "PowerShell(make *-publish*)",
            "Bash(npm run *:reset*)",
        ] {
            assert!(has(rule), "{rule}");
        }
        assert!(!has("Bash(npm run *-release*)"));
    }
}
