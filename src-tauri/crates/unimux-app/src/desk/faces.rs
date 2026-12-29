//! Which character and which colour an agent has on the desktop: the same as in the window (`builtInFace` of
//! src/shared/agentFaces.ts, `faceOf` and `faceColor` of agentFace.ts). Both must give what `test/golden/agent-looks.jsonl` and
//! `test/fixtures/face-tints.json` say.

use unicode_normalization::UnicodeNormalization;
use unicode_normalization::char::is_combining_mark;

const FACES: [&str; 8] = ["owl", "cat", "bear", "robot", "sprout", "hedgehog", "frog", "rabbit"];

/// `FACE_COLORS`.
const TINTS: [&str; 10] =
    ["#7686ee", "#a878e4", "#cf6fa2", "#d77433", "#c89224", "#509f55", "#219e9b", "#3f94d5", "#e0626c", "#b4855d"];

/// `DEFAULTS`: what a file leaves open is one of the first eight characters and tints.
const DEFAULTS: usize = 8;

/// `BUILT_IN_FACES`: the character and the number of the tint, from 1.
const BUILT_IN: [(&str, &str, usize); 15] = [
    ("claude", "cat", 2),
    ("codex", "robot", 10),
    ("gemini", "owl", 4),
    ("opencode", "frog", 3),
    ("cursor", "rabbit", 7),
    ("grok", "bear", 8),
    ("antigravity", "hedgehog", 9),
    ("copilot", "sprout", 6),
    ("cline", "bear", 5),
    ("kimi", "cat", 7),
    ("mistral", "owl", 8),
    ("devin", "robot", 3),
    ("pi", "sprout", 1),
    ("qwen", "hedgehog", 6),
    ("goose", "rabbit", 1),
];

/// `OLD_ICON_FACES`: the pictures of earlier builds.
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

/// `CLAUDE_TINTS`, by the number of the tint.
const CLAUDE_COLORS: [(&str, usize); 8] =
    [("purple", 2), ("pink", 3), ("red", 9), ("orange", 4), ("yellow", 5), ("green", 6), ("cyan", 7), ("blue", 8)];

/// `FACE_WORDS`: how a word starts that tells the job.
const WORDS: [(&str, &str); 11] = [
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

/// What a file says about the look of its agent.
#[derive(Debug, Clone, Default)]
pub struct Written<'a> {
    /// The name of the file, which stays when the shown name changes.
    pub name: &'a str,
    pub description: &'a str,
    pub icon: Option<&'a str>,
    /// `#rrggbb`.
    pub color: Option<&'a str>,
    /// The word Claude Code writes.
    pub claude_color: Option<&'a str>,
}

fn known<T: Copy>(table: &[(&str, T)], key: &str) -> Option<T> {
    table.iter().find(|(name, _)| *name == key).map(|(_, value)| *value)
}

fn hash(text: &str) -> usize {
    text.chars().fold(0u32, |sum, char| (sum * 31 + char as u32) % 65_521) as usize
}

/// The character and the colour of the agent that comes with a provider. One the user added gets a pair none of ours has.
pub fn built_in(provider: &str) -> (&'static str, &'static str) {
    if let Some((_, face, tint)) = BUILT_IN.iter().find(|(id, ..)| *id == provider) {
        return (face, TINTS[tint - 1]);
    }
    let is_free = |face: &str, tint: usize| !BUILT_IN.iter().any(|(_, f, t)| *f == face && *t == tint);
    let free: Vec<(&str, &str)> = FACES
        .iter()
        .flat_map(|face| (1..=TINTS.len()).filter(|tint| is_free(face, *tint)).map(|tint| (*face, TINTS[tint - 1])))
        .collect();
    free[hash(provider) % free.len()]
}

/// The character and the colour of an agent with a file.
pub fn of_file(file: &Written) -> (&'static str, String) {
    (face_of(file), color_of(file))
}

fn face_of(file: &Written) -> &'static str {
    let named = |icon: &str| FACES.into_iter().find(|face| *face == icon).or_else(|| known(&OLD_ICONS, icon));
    if let Some(face) = file.icon.and_then(named) {
        return face;
    }
    [file.name, file.description]
        .into_iter()
        .find_map(|text| {
            let text = folded(text);
            WORDS.iter().find(|(_, words)| words.split('|').any(|word| has_word(&text, word))).map(|(face, _)| *face)
        })
        .unwrap_or_else(|| FACES[hash(file.name) / DEFAULTS % DEFAULTS])
}

/// Whether a word of `text` starts with `word`.
fn has_word(text: &str, word: &str) -> bool {
    text.match_indices(word).any(|(at, _)| !text[..at].ends_with(|before: char| before.is_ascii_lowercase()))
}

/// `foldText`: lowercase without accents.
fn folded(text: &str) -> String {
    let fold = |char: char| -> String {
        let folded: String = char.nfd().filter(|c| !is_combining_mark(*c)).flat_map(char::to_lowercase).collect();
        let lower: String = char.to_lowercase().collect();
        let fits = |s: &String| s.encode_utf16().count() == char.len_utf16();
        let single = [folded, lower].into_iter().find(fits).unwrap_or_else(|| char.to_string());
        if single == "ł" { "l".into() } else { single }
    };
    text.chars().map(fold).collect()
}

fn color_of(file: &Written) -> String {
    if let Some(rgb) = file.color.and_then(rgb) {
        return nearest(rgb).into();
    }
    let tint = file.claude_color.and_then(|color| known(&CLAUDE_COLORS, color));
    TINTS[tint.map_or_else(|| hash(file.name) % DEFAULTS, |tint| tint - 1)].into()
}

/// `#rrggbb` as shares of 1.
fn rgb(text: &str) -> Option<[f64; 3]> {
    let hex = text.strip_prefix('#').filter(|hex| hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()))?;
    let part = |at: usize| u8::from_str_radix(&hex[at..at + 2], 16).ok().map(|part| f64::from(part) / 255.0);
    Some([part(0)?, part(2)?, part(4)?])
}

/// `nearestTint`: a file may name any colour, there are pictures of these tints only. A pale or a dark blue is a blue too, a
/// grey gets the brown, and lightness counts a little, which tells brown from orange.
fn nearest(color: [f64; 3]) -> &'static str {
    let place = |[l, a, b]: [f64; 3]| {
        let share = 0.13 / a.hypot(b);
        [l * 0.25, a * share, b * share]
    };
    let color = seen(color);
    if color[1].hypot(color[2]) < 0.02 {
        return TINTS[9];
    }
    let own = place(color);
    let away = |tint: &str| {
        let there = place(seen(rgb(tint).expect("a tint")));
        own.iter().zip(there).map(|(own, there)| (own - there).powi(2)).sum::<f64>()
    };
    TINTS.into_iter().min_by(|one, other| away(one).total_cmp(&away(other))).expect("the tints")
}

/// Lightness and the two axes of colour as the eye sees them (OKLab).
fn seen(color: [f64; 3]) -> [f64; 3] {
    let [r, g, b] = color.map(|part| if part <= 0.04045 { part / 12.92 } else { ((part + 0.055) / 1.055).powf(2.4) });
    let x = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b).cbrt();
    let y = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b).cbrt();
    let z = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b).cbrt();
    [
        0.2104542553 * x + 0.793617785 * y - 0.0040720468 * z,
        1.9779984951 * x - 2.428592205 * y + 0.4505937099 * z,
        0.0259040371 * x + 0.7827717662 * y - 0.808675766 * z,
    ]
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;

    use super::*;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Line {
        provider: Option<String>,
        name: Option<String>,
        #[serde(default)]
        description: String,
        icon: Option<String>,
        color: Option<String>,
        claude_color: Option<String>,
        face: String,
        shown: String,
    }

    #[test]
    fn an_agent_looks_on_the_desktop_as_in_the_window() {
        let text = include_str!("../../../../../test/golden/agent-looks.jsonl");
        assert!(text.lines().count() > 40);
        for line in text.lines() {
            let one: Line = serde_json::from_str(line).expect(line);
            let (face, shown) = match (&one.provider, &one.name) {
                (Some(provider), _) => {
                    let (face, color) = built_in(provider);
                    (face, color.to_string())
                }
                (None, name) => of_file(&Written {
                    name: name.as_deref().expect(line),
                    description: &one.description,
                    icon: one.icon.as_deref(),
                    color: one.color.as_deref(),
                    claude_color: one.claude_color.as_deref(),
                }),
            };
            assert_eq!((face, shown), (one.face.as_str(), one.shown), "{line}");
        }
    }

    #[test]
    fn a_colour_of_a_file_becomes_the_nearest_tint() {
        #[derive(Deserialize)]
        struct Row {
            color: String,
            tint: usize,
        }
        let rows: Vec<Row> = serde_json::from_str(include_str!("../../../../../test/fixtures/face-tints.json")).unwrap();
        assert!(rows.len() > 150);
        for Row { color, tint } in rows {
            assert_eq!(nearest(rgb(&color).expect(&color)), TINTS[tint - 1], "{color}");
        }
    }
}
