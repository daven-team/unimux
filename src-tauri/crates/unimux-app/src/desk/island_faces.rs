//! Which face stands for an agent on the desktop: `builtInFace` of src/shared/agentFaces.ts, `faceOf` and `faceColor` of
//! src/renderer/src/agent/agentFace.ts. `test/fixtures/desk-faces.json` keeps both alike.

use unimux_agents::conv::text::fold_str;

use super::service::Agent;
use super::view::{Face, Mood};

const FACES: [&str; 8] = ["owl", "cat", "bear", "robot", "sprout", "hedgehog", "frog", "rabbit"];
/// `--face-1` to `--face-8`.
const TINTS: [&str; 8] = ["#a9a4f0", "#cba4e6", "#e3a3c4", "#dda68c", "#cdbb95", "#a9c08f", "#6fbfc0", "#8cc0d6"];

/// The agents that come with their provider: face and tint.
const BUILT_IN: [(&str, &str, usize); 15] = [
    ("claude", "cat", 1),
    ("codex", "robot", 8),
    ("gemini", "owl", 5),
    ("opencode", "frog", 6),
    ("cursor", "rabbit", 3),
    ("grok", "bear", 4),
    ("antigravity", "hedgehog", 2),
    ("copilot", "sprout", 7),
    ("cline", "bear", 2),
    ("kimi", "cat", 6),
    ("mistral", "owl", 8),
    ("devin", "robot", 4),
    ("pi", "sprout", 6),
    ("qwen", "hedgehog", 5),
    ("goose", "rabbit", 7),
];

/// The pictures of earlier builds.
const OLD_ICONS: [(&str, &str); 16] = [
    ("agent", "robot"),
    ("sparkle", "cat"),
    ("search", "owl"),
    ("eye", "owl"),
    ("shield", "bear"),
    ("checklist", "bear"),
    ("edit", "rabbit"),
    ("note", "rabbit"),
    ("snippet", "hedgehog"),
    ("terminal", "robot"),
    ("branch", "sprout"),
    ("database", "hedgehog"),
    ("chart", "frog"),
    ("dashboard", "frog"),
    ("palette", "cat"),
    ("tag", "frog"),
];

/// The start of a word tells the job; the first line that finds one wins.
const JOBS: [(&str, &str); 11] = [
    ("bear", "secur|bezpiecz|audit|pentest|vulnerab"),
    ("hedgehog", "sql|database|postgres|mysql|migrat|migrac|baz"),
    ("bear", "test|qa|verif"),
    ("owl", "review|recenz|critic|inspect|bug|debug|bled|blad|research|search|investigat|explor|find|hunt"),
    ("frog", "releas|wydan|publish|version|changelog"),
    ("sprout", "refactor|refaktor|git|merg|commit"),
    ("frog", "dashboard|chart|report|raport|metric|analy|statist"),
    ("cat", "design|ui|ux|css|styl|frontend|front"),
    ("rabbit", "docs|document|dokument|writ|note|translat|tlumacz|blog|copy"),
    ("robot", "devops|ops|infra|shell|script|deploy|docker|server|backend"),
    ("hedgehog", "cod|kod|develop|dev|engineer|program|implement|build"),
];

/// The colour names Claude Code writes into an agent file, as the tint they are.
const CLAUDE_COLORS: [(&str, usize); 8] =
    [("purple", 0), ("pink", 2), ("red", 3), ("orange", 3), ("yellow", 4), ("green", 5), ("cyan", 6), ("blue", 7)];

/// `--surface-window`, on which a colour has to be read.
const WINDOW: [f64; 3] = [19.0, 20.0, 22.0];
const CONTRAST: f64 = 4.5;

fn hash(text: &str) -> usize {
    text.chars().fold(0, |sum, c| (sum * 31 + c as usize) % 65_521)
}

/// The face and the colour of the agent of a provider, built in or added by the user.
fn of_provider(provider: &str) -> (&'static str, &'static str) {
    if let Some((_, face, tint)) = BUILT_IN.iter().find(|(id, ..)| *id == provider) {
        return (face, TINTS[tint - 1]);
    }
    let is_free = |face: &str, tint: usize| !BUILT_IN.iter().any(|(_, f, t)| *f == face && *t == tint);
    let all = FACES.iter().flat_map(|face| (1..=TINTS.len()).map(move |tint| (*face, tint)));
    let free: Vec<(&str, usize)> = all.filter(|(face, tint)| is_free(face, *tint)).collect();
    let (face, tint) = free[hash(provider) % free.len()];
    (face, TINTS[tint - 1])
}

fn finds_job(text: &str, words: &str) -> bool {
    let text = fold_str(text);
    let is_letter = |unit: u16| (u16::from(b'a')..=u16::from(b'z')).contains(&unit);
    (0..text.len()).filter(|at| *at == 0 || !is_letter(text[at - 1])).any(|at| {
        let rest = &text[at..];
        words.split('|').any(|word| rest.len() >= word.len() && word.bytes().zip(rest).all(|(a, b)| u16::from(a) == *b))
    })
}

fn face_of(written: Option<&str>, name: &str, description: &str) -> &'static str {
    if let Some(written) = written {
        if let Some(face) = FACES.iter().find(|face| **face == written) {
            return face;
        }
        if let Some((_, face)) = OLD_ICONS.iter().find(|(icon, _)| *icon == written) {
            return face;
        }
    }
    for text in [name, description] {
        if let Some((face, _)) = JOBS.iter().find(|(_, words)| finds_job(text, words)) {
            return face;
        }
    }
    FACES[hash(name) / TINTS.len() % FACES.len()]
}

fn luminance(rgb: [f64; 3]) -> f64 {
    let part = |c: f64| {
        let c = c / 255.0;
        if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
    };
    0.2126 * part(rgb[0]) + 0.7152 * part(rgb[1]) + 0.0722 * part(rgb[2])
}

fn read_hex(hex: &str) -> Option<[f64; 3]> {
    let digits = hex.strip_prefix('#').filter(|d| d.len() == 6 && d.bytes().all(|b| b.is_ascii_hexdigit()))?;
    let part = |at: usize| u8::from_str_radix(&digits[at..at + 2], 16).map(f64::from).ok();
    Some([part(0)?, part(2)?, part(4)?])
}

/// Made lighter until it can be read: a file may name any colour.
fn readable(color: [f64; 3]) -> String {
    let back = luminance(WINDOW) + 0.05;
    let hex = |rgb: [f64; 3]| format!("#{:02x}{:02x}{:02x}", rgb[0] as u8, rgb[1] as u8, rgb[2] as u8);
    let mut white = 0.0;
    while white <= 1.0 {
        // `Math.round`: a half goes up.
        let mixed = color.map(|part| (part + (255.0 - part) * white + 0.5).floor());
        if (luminance(mixed) + 0.05) / back >= CONTRAST + 0.5 {
            return hex(mixed);
        }
        white += 0.05;
    }
    hex(color)
}

/// An agent with a file: `file` is its name there, which the user does not see when it has another one.
fn of_file(agent: &Agent, file: &str) -> (&'static str, String) {
    let face = face_of(agent.icon.as_deref(), file, &agent.description);
    let color = match agent.color.as_deref().and_then(read_hex) {
        Some(color) => readable(color),
        None => {
            let named = agent.claude_color.as_deref().and_then(|name| CLAUDE_COLORS.iter().find(|(own, _)| *own == name));
            TINTS[named.map_or(hash(file) % TINTS.len(), |(_, tint)| *tint)].to_string()
        }
    };
    (face, color)
}

/// The face of an agent by its ref, also of one whose file is gone.
pub fn face(agents: &[Agent], agent_ref: &str, mood: Mood) -> Face {
    let (scope, name) = agent_ref.split_once(':').unwrap_or(("", agent_ref));
    let name = name.rsplit(':').next().unwrap_or(name);
    let (face, color) = if scope == "builtin" {
        let (face, color) = of_provider(name);
        (face, color.to_string())
    } else {
        match agents.iter().find(|agent| agent.agent_ref == agent_ref) {
            Some(agent) => of_file(agent, name),
            None => (face_of(None, name, ""), TINTS[hash(name) % TINTS.len()].to_string()),
        }
    };
    Face { face: face.into(), color, mood }
}

/// The face of a cell that runs the CLI of a provider without an agent of its own.
pub fn of_cli(provider: &str, mood: Mood) -> Face {
    let (face, color) = of_provider(provider);
    Face { face: face.into(), color: color.into(), mood }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;

    /// Every line was written by the faces of the window (`test/desk-faces.test.ts`).
    #[test]
    fn an_agent_has_the_face_it_has_in_the_window() {
        let text =
            std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../test/fixtures/desk-faces.json")).unwrap();
        let rows: Vec<Value> = serde_json::from_str(&text).unwrap();
        assert!(rows.len() > 30);
        for row in rows {
            let text = |key: &str| row[key].as_str().map(str::to_string);
            let agent = Agent {
                agent_ref: text("ref").unwrap(),
                icon: text("icon"),
                color: text("color"),
                claude_color: text("claudeColor"),
                description: text("description").unwrap_or_default(),
                ..Agent::default()
            };
            let known = if row["gone"] == true { vec![] } else { vec![agent.clone()] };
            let is = face(&known, &agent.agent_ref, Mood::Idle);
            assert_eq!(
                (is.face.as_str(), is.color.as_str()),
                (row["face"].as_str().unwrap(), row["tint"].as_str().unwrap()),
                "{row}"
            );
        }
    }
}
