//! What an agent hears about a question that the user skipped, and about a request that ran out: nobody answered, which is no
//! decision of the user. Claude hears it as the reason of the denial and Codex as the answer to its question. The other
//! requests of Codex and those of ACP agents take a bare "declined", so the next message of the thread tells them.
use unimux_mcp::apptools::NO_ANSWER;
use unimux_mcp::catalog::McpClientKind;

use crate::event::{ApprovalKind, ApprovalRequest};

const QUESTION_NOT_ANSWERED: &str = "Nobody answered this question in time. This is not a decision of the user. Go on only with what is easy to undo and name the assumption you made. Stop when the answer would change the work.";
const QUESTION_STAYS: &str = " The question stays open in the chat: a late answer comes to you as a message.";
const SECRET_CLOSED: &str = " The question is closed: ask again if you still need the answer.";

/// What the agent hears when the user skips a question: no "no" to what it does.
pub(crate) const SKIPPED: &str = "The user skipped this question without an answer. That is not a refusal of your work. Decide yourself what is easy to undo and name the assumption you made; ask again only when you cannot go on without the answer.";

/// How many requests one message names, and how much of each.
const NAMED: usize = 5;
const NAME_CHARS: usize = 200;

/// The note of the decision when the time for an answer is over: what a question of the app tools says too.
pub(crate) fn note_for(request: &ApprovalRequest) -> String {
    let after = match request.kind {
        ApprovalKind::Question if request.has_secret() => SECRET_CLOSED,
        ApprovalKind::Question if request.lasting_questions().is_some() => QUESTION_STAYS,
        ApprovalKind::Question => "",
        _ => return NO_ANSWER.to_string(),
    };
    format!("{QUESTION_NOT_ANSWERED}{after}")
}

/// Whether the answer to `request` carries the note to the agent.
pub(crate) fn is_told(client: McpClientKind, request: &ApprovalRequest) -> bool {
    match client {
        // The answer to a question of unimux is the result of the tool that asked.
        _ if request.app.is_some() => true,
        McpClientKind::Claude => true,
        // A form of an MCP server is a question too: it has details, and its refusal has no text.
        McpClientKind::Codex => request.kind == ApprovalKind::Question && request.details.is_null(),
        McpClientKind::Acp => false,
    }
}

/// `message` behind the word about the `requests` that ran out, by their summaries.
pub(crate) fn with_word(requests: &[String], message: &str) -> String {
    if requests.is_empty() {
        return message.to_string();
    }
    let name = |request: &String| {
        let line = request.split_whitespace().collect::<Vec<_>>().join(" ");
        if line.chars().count() <= NAME_CHARS { line } else { line.chars().take(NAME_CHARS).collect::<String>() + "..." }
    };
    let mut names: Vec<String> = requests.iter().rev().take(NAMED).rev().map(name).collect();
    if requests.len() > NAMED {
        names.insert(0, format!("{} more", requests.len() - NAMED));
    }
    format!(
        "[unimux: nobody answered in time when you asked for the following, so it was declined. That was not a decision of the user; ask again if you still need it: {}]\n\n{message}",
        names.join("; ")
    )
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;
    use crate::event::ApprovalQuestion;
    use crate::ids::RequestId;

    fn request(kind: ApprovalKind, details: Value) -> ApprovalRequest {
        ApprovalRequest {
            request_id: RequestId::new(),
            kind,
            summary: "x".into(),
            details,
            options: Vec::new(),
            questions: None,
            app: None,
        }
    }

    #[test]
    fn only_some_answers_carry_the_reason() {
        use McpClientKind::{Acp, Claude, Codex};
        let command = request(ApprovalKind::Command, json!({ "command": "ls" }));
        let question = request(ApprovalKind::Question, Value::Null);
        let form = request(ApprovalKind::Question, json!({ "server": "db" }));
        let told = |client| [&command, &question, &form].map(|r| is_told(client, r));
        assert_eq!((told(Claude), told(Codex), told(Acp)), ([true; 3], [false, true, false], [false; 3]));
    }

    #[test]
    fn the_note_of_a_question_says_whether_it_stays_open() {
        let asked = |details: Value, secret: bool| {
            let question = ApprovalQuestion { secret, ..ApprovalQuestion::new("q", "Which one?") };
            note_for(&ApprovalRequest { questions: Some(vec![question]), ..request(ApprovalKind::Question, details) })
        };
        assert!(asked(Value::Null, false).ends_with(QUESTION_STAYS));
        assert!(asked(Value::Null, true).ends_with(SECRET_CLOSED));
        assert_eq!(asked(json!({ "requestedSchema": { "type": "object" } }), false), QUESTION_NOT_ANSWERED);
        assert_eq!(note_for(&request(ApprovalKind::Command, Value::Null)), NO_ANSWER);
    }

    #[test]
    fn the_word_names_the_requests_and_leaves_the_message_whole() {
        assert_eq!(with_word(&[], "go on"), "go on");
        let text = with_word(&["npm   test".into(), "x".repeat(500)], "go on");
        assert!(text.starts_with("[unimux: nobody answered in time") && text.ends_with("]\n\ngo on"), "{text}");
        assert!(text.contains(": npm test; xxx") && text.len() < 600, "{text}");
        let many: Vec<String> = (0..8).map(|n| format!("r{n}")).collect();
        assert!(with_word(&many, "").contains(": 3 more; r3; r4; r5; r6; r7]"));
    }
}
