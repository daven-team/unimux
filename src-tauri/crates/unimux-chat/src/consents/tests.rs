use std::path::Path;

use super::*;
use crate::claude::approval::request_for_tool;

struct Lab {
    dir: tempfile::TempDir,
}

fn lab() -> Lab {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join("p/sub")).unwrap();
    Lab { dir }
}

impl Lab {
    fn root(&self) -> PathBuf {
        self.dir.path().join("p")
    }

    fn file(&self) -> PathBuf {
        self.dir.path().join("data/chat/consents.json")
    }

    fn offer(&self, request: &ApprovalRequest, tool: Option<&str>, secrets: &[String]) -> Option<Offer> {
        let ground = Ground::new(&self.root(), &self.root(), &self.dir.path().join("data"));
        Offer::of(request, &Asker { ground, provider: "claude", tool, secrets })
    }

    /// What Claude asks for with the tool `tool`, and the card.
    fn asked(&self, tool: &str, input: Value) -> (Option<Offer>, ApprovalRequest) {
        let mut request = request_for_tool(&json!({ "tool_name": tool, "input": input }), &self.root());
        let offer = self.offer(&request, Some(tool), &[]);
        if let Some(offer) = &offer {
            offer.put_on(&mut request);
        }
        (offer, request)
    }

    fn command(&self, command: &str) -> Offer {
        self.asked("Bash", json!({ "command": command })).0.unwrap()
    }
}

fn project(id: &str) -> Project {
    Project { id: id.into(), root: format!("/{id}") }
}

fn labels(request: &ApprovalRequest) -> Vec<(&str, &str)> {
    request.options.iter().map(|o| (o.id.as_str(), o.label.as_str())).collect()
}

/// Says yes to `offer` with `option`.
fn say(store: &ConsentStore, offer: &Offer, option: &str) {
    store.add(&project("p"), offer.given_by(option).unwrap().clone(), 1).unwrap();
}

#[test]
fn a_yes_holds_for_the_same_command_letter_by_letter() {
    let lab = lab();
    let store = ConsentStore::open(lab.file());
    say(&store, &lab.command("node build.mjs && node b.mjs"), "allowOnce");
    let holds = |command: &str| lab.command(command).is_allowed(&store, &project("p"));
    assert!(holds("node build.mjs && node b.mjs"));
    for other in
        ["node build.mjs", "node build.mjs && node b.mjs ", "node build.mjs  && node b.mjs", "node build.mjs && node b.mjs && ls"]
    {
        assert!(!holds(other), "{other}");
    }
    // Another shell reads the same text in another way.
    let (powershell, _) = lab.asked("PowerShell", json!({ "command": "node build.mjs && node b.mjs" }));
    assert!(!powershell.unwrap().is_allowed(&store, &project("p")));
}

#[test]
fn a_consent_belongs_to_its_project_and_folder() {
    let lab = lab();
    let store = ConsentStore::open(lab.file());
    let in_folder = |cwd: &str| {
        let mut request = request_for_tool(&json!({ "tool_name": "Bash", "input": { "command": "npm run build" } }), &lab.root());
        request.details["cwd"] = json!(cwd);
        lab.offer(&request, Some("Bash"), &[]).unwrap()
    };
    let here = in_folder("");
    say(&store, &here, "allowOnce");
    say(&store, &here, ALWAYS);
    assert!(here.is_allowed(&store, &project("p")));
    assert!(!in_folder("sub").is_allowed(&store, &project("p")));
    assert!(!here.is_allowed(&store, &project("other")));
    // Another folder under the same id is another project.
    assert!(!here.is_allowed(&store, &Project { id: "p".into(), root: "/moved".into() }));
}

#[test]
fn the_wide_yes_covers_the_calls_of_the_rule_and_nothing_longer() {
    let lab = lab();
    let store = ConsentStore::open(lab.file());
    let (offer, card) = lab.asked("Bash", json!({ "command": "npm run build" }));
    assert_eq!(
        labels(&card),
        [("allowOnce", notices::ALLOW_AND_REMEMBER), (ALWAYS, notices::ALWAYS_COMMANDS), ("deny", notices::DENY)]
    );
    assert_eq!(card.options[1].label_params["command"], "npm run");
    say(&store, &offer.unwrap(), ALWAYS);
    let holds = |command: &str| lab.command(command).is_allowed(&store, &project("p"));
    assert!(holds("npm run build") && holds("npm run test -- src/a.test.ts"));
    for other in
        ["npm run a && rm b", "npm run a; ls", "npm run $(x)", "npm run a > b", "npm run a\nls", "npm test", "npm run x -- -e y"]
    {
        assert!(!holds(other), "{other}");
    }
}

#[test]
fn interpreters_and_compound_commands_are_only_offered_as_they_are() {
    let lab = lab();
    for command in
        ["node -e \"x\"", "python -c x", "npx tool", "bash -c x", "git -c a=b status", "npm run a && npm run b", "xargs x"]
    {
        let (_, card) = lab.asked("Bash", json!({ "command": command }));
        assert_eq!(labels(&card), [("allowOnce", notices::ALLOW_AND_REMEMBER), ("deny", notices::DENY)], "{command}");
    }
}

#[test]
fn a_risky_command_is_only_remembered_in_so_many_words() {
    let lab = lab();
    let (offer, card) = lab.asked("Bash", json!({ "command": "rm -rf dist" }));
    let offer = offer.unwrap();
    assert_eq!(
        labels(&card),
        [("allowOnce", notices::ALLOW_ONCE), (ALWAYS, notices::ALWAYS_THIS_COMMAND), ("deny", notices::DENY)]
    );
    assert!(offer.given_by("allowOnce").is_none() && !offer.is_ordinary);
    assert!(matches!(offer.given_by(ALWAYS), Some(Allowed::Command { command, .. }) if command == "rm -rf dist"));
}

#[test]
fn a_command_with_more_to_it_or_with_a_secret_is_never_remembered() {
    let lab = lab();
    let more = |input: Value| lab.asked("Bash", input).0;
    assert!(more(json!({ "command": "npm run build", "dangerouslyDisableSandbox": true })).is_none());
    assert!(more(json!({ "command": "npm run build", "description": "Builds", "timeout": 5 })).is_some());
    let secret = |command: &str, secrets: &[String]| {
        let request = request_for_tool(&json!({ "tool_name": "Bash", "input": { "command": command } }), &lab.root());
        lab.offer(&request, Some("Bash"), secrets).unwrap()
    };
    let value = ["hunter2hunter2".to_string()];
    assert!(secret("node a.mjs hunter2hunter2", &value).gives.is_empty());
    assert!(secret("curl -H \"Authorization: Bearer abcdefabcdef\" x", &[]).gives.is_empty());
    assert!(secret(&format!("node {}", "a".repeat(MAX_COMMAND)), &[]).gives.is_empty());
    assert!(!secret("node a.mjs", &value).gives.is_empty());
}

#[test]
fn a_yes_to_edits_holds_for_the_files_of_the_project() {
    let lab = lab();
    let store = ConsentStore::open(lab.file());
    let write = |path: &str| lab.asked("Write", json!({ "file_path": path, "content": "x" }));
    let (offer, card) = write("a.ts");
    let offer = offer.unwrap();
    assert_eq!(
        labels(&card),
        [("allowOnce", notices::ALLOW_PROJECT_EDITS), (ONCE, notices::ALLOW_ONCE), ("deny", notices::DENY)]
    );
    // The small one gives nothing for good; the CLI hears a plain yes either way.
    assert!(offer.given_by(ONCE).is_none());
    assert_eq!(
        [offer.answer(ONCE.into()), offer.answer("allowOnce".into()), offer.answer("deny".into())],
        ["allowOnce", "allowOnce", "deny"]
    );
    say(&store, &offer, "allowOnce");
    assert!(write("sub/new.ts").0.unwrap().is_allowed(&store, &project("p")));
    for path in ["../x.ts", ".git/config", ".claude/settings.json", ".env", "../data/chat/consents.json"] {
        let (offer, card) = write(path);
        assert!(offer.is_none(), "{path}");
        assert_eq!(labels(&card), [("allowOnce", notices::ALLOW_ONCE), ("deny", notices::DENY)]);
    }
}

#[test]
fn a_deletion_or_a_whole_folder_is_no_edit() {
    let lab = lab();
    let mut request =
        request_for_tool(&json!({ "tool_name": "Write", "input": { "file_path": "a.ts", "content": "x" } }), &lab.root());
    assert!(lab.offer(&request, None, &[]).is_some());
    request.details["changes"][0]["kind"] = json!("delete");
    assert!(lab.offer(&request, None, &[]).is_none());
    request.details["changes"][0]["kind"] = json!("edit");
    request.details["grantRoot"] = json!("/");
    assert!(lab.offer(&request, None, &[]).is_none());
    request.details = json!({ "changes": [], "paths": ["a.ts"] });
    assert!(lab.offer(&request, None, &[]).is_none());
}

#[test]
fn tools_are_remembered_one_by_one() {
    let lab = lab();
    let store = ConsentStore::open(lab.file());
    let (offer, card) = lab.asked("mcp__db__query", json!({ "n": 1 }));
    assert_eq!(labels(&card), [("allowOnce", notices::ALLOW_ONCE), (ALWAYS, notices::ALWAYS_TOOL), ("deny", notices::DENY)]);
    assert_eq!(card.options[1].label_params["tool"], "db: query");
    say(&store, &offer.unwrap(), ALWAYS);
    let holds = |tool: &str, input: Value| lab.asked(tool, input).0.is_some_and(|offer| offer.is_allowed(&store, &project("p")));
    assert!(holds("mcp__db__query", json!({ "n": 2 })) && !holds("mcp__db__write", json!({ "n": 2 })));
    // A web page by its host, a tool of unimux by its action.
    say(&store, &lab.asked("WebFetch", json!({ "url": "https://docs.rs/a" })).0.unwrap(), ALWAYS);
    assert!(holds("WebFetch", json!({ "url": "https://docs.rs/b" })));
    assert!(!holds("WebFetch", json!({ "url": "https://docs.rs.evil.test/b" })));
    assert!(!holds("WebFetch", json!({ "url": "https://docs.rs@evil.test/b" })));
    say(&store, &lab.asked("mcp__unimux__ssh", json!({ "action": "hosts" })).0.unwrap(), ALWAYS);
    assert!(holds("mcp__unimux__ssh", json!({ "action": "hosts" })));
    assert!(!holds("mcp__unimux__ssh", json!({ "action": "test" })));
}

#[test]
fn tools_that_reach_everything_are_only_allowed_once() {
    let lab = lab();
    for (tool, input) in [
        ("Read", json!({ "file_path": "/etc/passwd" })),
        ("Glob", json!({ "pattern": "**" })),
        ("NotebookEdit", json!({ "notebook_path": "a.ipynb" })),
        ("mcp__unimux__unimux_more", json!({ "action": "call", "name": "ssh" })),
        ("mcp__shell__run", json!({ "command": "ls" })),
        ("mcp__chrome__evaluate", json!({ "script": "x" })),
        ("ExitPlanMode", json!({ "plan": "x" })),
    ] {
        let (offer, card) = lab.asked(tool, input);
        assert!(offer.is_none(), "{tool}");
        assert!(card.options.iter().all(|o| o.id != ALWAYS && o.id != ONCE), "{tool}");
    }
}

#[test]
fn only_plain_work_is_ordinary() {
    let lab = lab();
    let is_ordinary = |tool: &str, input: Value| lab.asked(tool, input).0.is_some_and(|offer| offer.is_ordinary);
    assert!(is_ordinary("Bash", json!({ "command": "npm run build" })));
    assert!(is_ordinary("Write", json!({ "file_path": "a.ts", "content": "" })));
    assert!(is_ordinary("WebSearch", json!({ "query": "x" })));
    for command in ["git push", "rm a", "node a.mjs", "npm install x", "cat .env", "npm run a && npm run b"] {
        assert!(!is_ordinary("Bash", json!({ "command": command })), "{command}");
    }
    assert!(!is_ordinary("Write", json!({ "file_path": "../a.ts", "content": "" })));
    for tool in ["mcp__db__query", "mcp__unimux__ssh", "WebFetch", "Read"] {
        assert!(!is_ordinary(tool, json!({ "url": "https://a.test", "action": "hosts" })), "{tool}");
    }
    // The same command somewhere else is no work on the project.
    let mut request = request_for_tool(&json!({ "tool_name": "Bash", "input": { "command": "npm run build" } }), &lab.root());
    request.details["cwd"] = json!(lab.dir.path().to_string_lossy());
    assert!(!lab.offer(&request, Some("Bash"), &[]).unwrap().is_ordinary);
}

#[test]
fn what_is_allowed_is_there_after_a_restart_until_it_is_taken_back() {
    let lab = lab();
    let store = ConsentStore::open(lab.file());
    let offers = ["npm run build", "node a.mjs"].map(|command| lab.command(command));
    offers.iter().for_each(|offer| say(&store, offer, "allowOnce"));
    // Twice the same is one.
    say(&store, &offers[0], "allowOnce");
    let again = ConsentStore::open(lab.file());
    assert_eq!(again.list(), store.list());
    assert_eq!(again.list().len(), 2);
    assert!(offers.iter().all(|offer| offer.is_allowed(&again, &project("p"))));
    let newest = again.list()[0].clone();
    assert!(matches!(&newest.allowed, Allowed::Command { command, .. } if command == "node a.mjs"));
    again.remove(&newest.id).unwrap();
    assert!(!offers[1].is_allowed(&again, &project("p")) && offers[0].is_allowed(&again, &project("p")));
    assert_eq!(ConsentStore::open(lab.file()).list(), again.list());
}

#[test]
fn a_broken_file_allows_nothing_and_an_unknown_entry_is_left_out() {
    let lab = lab();
    let store = ConsentStore::open(lab.file());
    say(&store, &lab.command("node a.mjs"), "allowOnce");
    let text = std::fs::read_to_string(lab.file()).unwrap();
    let mut read: Value = serde_json::from_str(&text).unwrap();
    read["consents"].as_array_mut().unwrap().push(json!({ "id": "x", "projectId": "p", "root": "/p", "at": 1, "kind": "all" }));
    std::fs::write(lab.file(), read.to_string()).unwrap();
    assert_eq!(ConsentStore::open(lab.file()).list().len(), 1);
    std::fs::write(lab.file(), &text[..text.len() / 2]).unwrap();
    assert!(ConsentStore::open(lab.file()).list().is_empty());
}

#[test]
fn a_yes_that_cannot_be_saved_is_not_held() {
    let lab = lab();
    std::fs::write(lab.dir.path().join("data"), "a file where the folder should be").unwrap();
    let store = ConsentStore::open(lab.file());
    let offer = lab.command("node a.mjs");
    assert!(store.add(&project("p"), offer.given_by("allowOnce").unwrap().clone(), 1).is_err());
    assert!(!offer.is_allowed(&store, &project("p")) && store.list().is_empty());
}

#[test]
fn an_agent_with_two_plain_answers_gets_none_from_unimux() {
    let lab = lab();
    let mut request =
        request_for_tool(&json!({ "tool_name": "Bash", "input": { "command": "npm run build" } }), Path::new(&lab.root()));
    let mut second = request.options[0].clone();
    second.id = "odd".into();
    request.options.insert(1, second);
    assert!(lab.offer(&request, None, &[]).is_none());
}
