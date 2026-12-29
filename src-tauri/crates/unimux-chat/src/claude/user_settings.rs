//! What the settings files of Claude Code say about its models, read without starting it.
use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use unimux_providers::is_chat_model;

/// What decides which models there are, and which one runs when nobody chooses.
const OF_MODELS: [&str; 5] = ["model", "env", "availableModels", "modelOverrides", "apiKeyHelper"];
/// Commands of the user that a start may run to get at an account; one of them opens the browser.
const HELPERS: [&str; 5] = ["apiKeyHelper", "awsAuthRefresh", "awsCredentialExport", "gcpAuthRefresh", "otelHeadersHelper"];
/// With these the account is one of a cloud, whose own tools may ask the user to sign in.
const CLOUDS: [&str; 2] = ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"];

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct UserSettings {
    /// All they say about models: another text may mean other models. It may hold secrets, so only a digest of it is kept.
    pub of_models: String,
    /// A start may run a program that asks the user something.
    pub runs_helper: bool,
}

fn read(file: &Path) -> Value {
    let text = std::fs::read_to_string(file).unwrap_or_default();
    serde_json::from_str(text.trim_start_matches('\u{feff}')).unwrap_or_default()
}

/// The settings for every project in `files`; `env` is what a session gets on top of the environment of the app.
pub(crate) fn of_user(files: &[PathBuf], env: &[(String, String)]) -> UserSettings {
    let all: Vec<Value> = files.iter().map(|file| read(file)).collect();
    let of_models: Vec<Vec<&Value>> = all.iter().map(|settings| OF_MODELS.map(|key| &settings[key]).to_vec()).collect();
    let is_on = |value: &str| !matches!(value.trim(), "" | "0" | "false");
    let is_cloud = |name: &str| {
        let in_env = env.iter().find(|(key, _)| key == name).map(|(_, value)| value.clone()).or_else(|| std::env::var(name).ok());
        let in_files = all.iter().any(|settings| match &settings["env"][name] {
            Value::Null => false,
            value => is_on(value.as_str().unwrap_or(&value.to_string())),
        });
        in_files || in_env.is_some_and(|value| is_on(&value))
    };
    let has_helper =
        |settings: &Value| HELPERS.iter().any(|key| settings[key].as_str().is_some_and(|run| !run.trim().is_empty()));
    UserSettings {
        of_models: json!(of_models).to_string(),
        runs_helper: all.iter().any(has_helper) || CLOUDS.into_iter().any(is_cloud),
    }
}

/// The model the settings of the project in `root` name for its sessions.
pub(crate) fn model_of_project(root: &Path) -> Option<String> {
    // Those of the user alone go before those of everybody.
    let files = ["settings.local.json", "settings.json"].map(|name| read(&root.join(".claude").join(name)));
    let named = |of: &dyn Fn(&Value) -> Option<String>| files.iter().find_map(of);
    let text = |value: &Value| value.as_str().map(str::to_string);
    let model =
        named(&|settings| text(&settings["env"]["ANTHROPIC_MODEL"])).or_else(|| named(&|settings| text(&settings["model"])))?;
    (is_chat_model(&model) && model != super::session::NO_MODEL).then_some(model)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_a_start_would_run_and_what_changes_the_models_is_read_from_the_files() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        let said = |settings: Value| {
            std::fs::write(&file, format!("\u{feff}{settings}")).unwrap();
            of_user(std::slice::from_ref(&file), &[])
        };
        let plain = said(json!({ "theme": "dark" }));
        assert!(!plain.runs_helper);
        assert_eq!(said(json!({ "theme": "light", "permissions": { "allow": ["Bash(ls)"] } })), plain);
        assert_ne!(said(json!({ "model": "sonnet" })).of_models, plain.of_models);
        assert_ne!(said(json!({ "env": { "ANTHROPIC_BASE_URL": "https://gw.example" } })).of_models, plain.of_models);
        for key in HELPERS {
            assert!(said(json!({ key: "run-me" })).runs_helper, "{key}");
            assert!(!said(json!({ key: "" })).runs_helper, "{key}");
        }
        assert!(said(json!({ "env": { "CLAUDE_CODE_USE_BEDROCK": "1" } })).runs_helper);
        assert!(said(json!({ "env": { "CLAUDE_CODE_USE_VERTEX": 1 } })).runs_helper);
        assert!(!said(json!({ "env": { "CLAUDE_CODE_USE_VERTEX": "0" } })).runs_helper);
        assert!(of_user(&[], &[("CLAUDE_CODE_USE_BEDROCK".into(), "true".into())]).runs_helper);
    }

    #[test]
    fn a_project_names_its_own_model() {
        let dir = tempfile::tempdir().unwrap();
        let of = || model_of_project(dir.path());
        assert_eq!(of(), None);
        std::fs::create_dir(dir.path().join(".claude")).unwrap();
        let write =
            |name: &str, settings: Value| std::fs::write(dir.path().join(".claude").join(name), settings.to_string()).unwrap();
        write("settings.json", json!({ "model": "sonnet" }));
        assert_eq!(of().as_deref(), Some("sonnet"));
        write("settings.local.json", json!({ "model": "haiku" }));
        assert_eq!(of().as_deref(), Some("haiku"));
        write("settings.json", json!({ "model": "sonnet", "env": { "ANTHROPIC_MODEL": "claude-opus-5-5" } }));
        assert_eq!(of().as_deref(), Some("claude-opus-5-5"));
        write("settings.json", json!({ "model": "--help" }));
        write("settings.local.json", json!({ "model": "default" }));
        assert_eq!(of(), None);
    }
}
