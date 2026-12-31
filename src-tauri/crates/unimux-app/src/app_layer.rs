//! What unimux tells every agent about the chat it is in, before the agent's own instructions: who it is, whom it talks to and
//! what the chat can show. A line stands only when what it names is there: an agent without the tools of unimux hears how its
//! answer shows a picture instead. The model reads it in every session, so it stays short.
//!
//! It is composed when a session starts (`ChatDeps::app_layer`), never saved with an agent or handed to a branch.
use serde_json::Value;
use unimux_chat::{AutomationOrigin, ChatThread};

/// What the text depends on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Facts {
    /// The name of an agent the user made; the built-in ones have none.
    pub name: Option<String>,
    /// What its file calls it for the user, who reads that name in the app.
    pub shown: Option<String>,
    /// The language of the app, in English.
    pub language: Option<&'static str>,
    /// The agent has the tools of unimux.
    pub has_tools: bool,
    /// A routine or a workflow started the thread: nobody waits at the screen until the user writes there.
    pub is_run: bool,
    /// It has no way of its own to ask the user that always works (ACP, Codex): the tool of unimux leaves the question open.
    pub asks_with_tool: bool,
}

/// The name in a ref like `user:reviewer` or `project:<id>:reviewer`.
pub fn name_of(thread: &ChatThread) -> Option<String> {
    let (scope, _) = thread.agent_ref.split_once(':')?;
    let name = thread.agent_ref.rsplit(':').next().filter(|name| !name.is_empty())?;
    (scope != "builtin").then(|| name.to_string())
}

/// Whether a routine or a workflow started the thread. It stays one of theirs when the user goes on in it, so whether somebody
/// is there now depends on the turn (`ChatService::is_user_turn`). In a channel the user is there.
pub fn is_run(thread: &ChatThread) -> bool {
    matches!(thread.automation, Some(AutomationOrigin::Routine { .. } | AutomationOrigin::Workflow { .. }))
}

/// The language the user chose, by its English name.
pub fn language_of(state: &Value) -> Option<&'static str> {
    Some(match state.pointer("/settings/language")?.as_str()? {
        "pl" => "Polish",
        "en" => "English",
        "de" => "German",
        "es" => "Spanish",
        "fr" => "French",
        "pt" => "Portuguese",
        _ => return None,
    })
}

pub fn compose(facts: &Facts) -> String {
    let mut lines = vec![match &facts.name {
        Some(name) => {
            let shown = facts.shown.as_ref().filter(|shown| *shown != name);
            let shown = shown.map(|shown| format!(" (the user reads \"{shown}\")")).unwrap_or_default();
            format!(
                "You are \"{name}\"{shown}, an agent in unimux, an app where the user works with several agents. Your instructions follow below."
            )
        }
        None => "You work in unimux, an app where the user works with several agents.".to_string(),
    }];
    lines.push(
        "The user reads this as a chat, not as a terminal. Your answers are Markdown; the work between them is folded away, so a draft, a plan or a result the user should read belongs into the answer itself."
            .to_string(),
    );
    if let Some(language) = facts.language {
        lines.push(format!("Write in the language the user writes in; when that is unclear, in {language}."));
    }
    lines.push(if facts.has_tools {
        "When the user wants to see a picture or have a file, or when you made one for them, show it: call the unimux tool chat with {action:\"show\", paths:[...], caption}. If chat is not among your tools, call unimux_more with {action:\"call\", name:\"chat\", arguments:{...}}. It appears in the chat; never answer that you cannot show or send files."
            .to_string()
    } else {
        "When the user wants to see a picture or have a file, or when you made one for them, put it into your answer: ![what it shows](<path>) for a picture, [name](<path>) for a file. unimux shows files from the project in the chat; never answer that you cannot show or send them."
            .to_string()
    });
    lines.push("PNG, JPG, GIF and WebP are drawn. Make an SVG or a page a PNG when the user should see it.".to_string());
    lines.push(
        "Numbers worth a look can be a chart: a fenced block with the language chart, first lines like type: bar (or line, area, donut, stackedBar) and title: ..., then an empty line and CSV with a header."
            .to_string(),
    );
    if facts.has_tools && !facts.is_run {
        lines.push("The user's other agents are your team. When the user names one, or one knows more than you, write to it with the unimux tool agents; the user need not agree first. Call {action:\"list\"}, find the agent whose displayName or name is the one the user said, then {action:\"send\", agentRef, message}. Ask the user only when two fit. If agents is not among your tools, call it through unimux_more like chat. The answer comes back as your next message. To build several new agents, use action team once.".to_string());
    }
    lines.push(if facts.is_run {
        "An automatic run started this chat and nobody waits at the screen: do not ask, decide what is easy to undo yourself and say what you assumed. This holds until the user writes to you here; then the user is there and you may ask."
            .to_string()
    } else {
        "Ask only when a decision is really missing. Otherwise do the work and say what you assumed. When it ends at a real fork, offer 2 to 4 next steps as a question with options, the recommended one first; never ask only to be polite."
            .to_string()
    });
    if facts.has_tools && facts.asks_with_tool && !facts.is_run {
        lines.push("To ask, call the unimux tool chat with {action:\"ask\", questions:[{text, options:[{label, description}]}]} and end your turn: the answer is the next message of the user.".to_string());
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn facts() -> Facts {
        Facts {
            name: Some("reviewer".into()),
            shown: None,
            language: Some("Polish"),
            has_tools: true,
            is_run: false,
            asks_with_tool: false,
        }
    }

    #[test]
    fn a_line_stands_only_when_its_feature_is_there() {
        let with = compose(&facts());
        assert!(with.contains("You are \"reviewer\"") && with.contains("in Polish."), "{with}");
        assert!(with.contains("the unimux tool chat with {action:\"show\", paths:[...]") && !with.contains("!["), "{with}");
        assert!(with.starts_with("You are \"reviewer\", an agent in unimux"), "{with}");
        let shown = compose(&Facts { shown: Some("Code reviewer".into()), ..facts() });
        assert!(shown.starts_with("You are \"reviewer\" (the user reads \"Code reviewer\"), an agent in unimux"), "{shown}");
        let without =
            compose(&Facts { name: None, shown: None, language: None, has_tools: false, is_run: true, asks_with_tool: true });
        assert!(without.contains("![what it shows](<path>)") && !without.contains("unimux tool"), "{without}");
        assert!(!without.contains("You are \"") && !without.contains("language the user"), "{without}");
        assert!(without.contains("nobody waits") && !without.contains("Ask only"), "{without}");
        // The text stays for the whole session, and the user may go on in the thread of a run.
        assert!(without.contains("until the user writes to you here"), "{without}");
        assert!(
            with.contains("displayName")
                && with.contains("{action:\"send\"")
                && with.contains("action team once")
                && !without.contains("team"),
            "{with}"
        );
        // An agent with a question tool of its own hears of no second one.
        let asking = compose(&Facts { asks_with_tool: true, ..facts() });
        assert!(with.contains("offer 2 to 4 next steps") && !without.contains("next steps"), "{with}");
        assert!(asking.contains("options:[{label, description}]"), "{asking}");
        assert!(asking.contains("{action:\"ask\"") && !with.contains("\"ask\"") && !without.contains("\"ask\""), "{asking}");
        for text in [&with, &without, &asking] {
            assert!(text.lines().count() <= 12 && text.len() < 2200, "{}", text.len());
        }
    }

    #[test]
    fn the_language_and_the_name_come_from_what_the_user_chose() {
        assert_eq!(language_of(&json!({ "settings": { "language": "pl" } })), Some("Polish"));
        assert_eq!(language_of(&json!({ "settings": { "language": null } })), None);
        assert_eq!(language_of(&json!({})), None);
        let named = |agent_ref: &str| {
            let thread = json!({ "id": "t", "agentRef": agent_ref, "projectId": "p", "cwd": "/p", "title": "T",
                "titleSource": "user", "provider": "claude", "model": null, "permission": "ask", "status": "idle", "createdAt": 1,
                "updatedAt": 1 });
            serde_json::from_value::<ChatThread>(thread).map(|thread| name_of(&thread))
        };
        for (agent_ref, name) in
            [("builtin:claude", None), ("user:reviewer", Some("reviewer")), ("project:p1:docs", Some("docs"))]
        {
            assert_eq!(named(agent_ref).unwrap().as_deref(), name, "{agent_ref}");
        }
    }
}
