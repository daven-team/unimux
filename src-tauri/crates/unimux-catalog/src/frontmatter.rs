//! Markdown files with YAML frontmatter: split, join and the name rule shared by agents and skills.
use serde_json::{Map, Value};

use crate::problems::{CatalogProblem, ProblemCode};

/// The largest agent file that is read (256 KB); a bigger one is listed with a problem.
pub const MAX_AGENT_FILE: u64 = 262_144;

const MAX_NAME_CHARS: usize = 64;

#[derive(Debug, Clone, PartialEq)]
pub struct Frontmatter {
    /// The YAML mapping, in the order of the file.
    pub keys: Map<String, Value>,
    /// Everything after the line of the closing `---`, with LF line endings.
    pub body: String,
}

fn invalid(detail: impl Into<String>) -> CatalogProblem {
    CatalogProblem::new(ProblemCode::InvalidFrontmatter, None, detail)
}

/// Splits a file into its frontmatter and body. A BOM is dropped and CRLF becomes LF (files saved by Windows editors).
pub fn split(text: &str) -> Result<Frontmatter, CatalogProblem> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text).replace("\r\n", "\n");
    let mut lines = text.split_inclusive('\n');
    let first = lines.next().unwrap_or_default();
    if !is_fence(first) {
        return Err(invalid("the file does not start with ---"));
    }
    let mut end = first.len();
    for line in lines {
        if is_fence(line) {
            return Ok(Frontmatter { keys: parse_keys(&text[first.len()..end])?, body: text[end + line.len()..].to_owned() });
        }
        end += line.len();
    }
    Err(invalid("the closing --- is missing"))
}

/// `---` at the start of a line; an indented one belongs to a YAML block text.
fn is_fence(line: &str) -> bool {
    line.trim_end() == "---"
}

/// Claude Code accepts what YAML does not: a one-line text with a `: ` in it, as in `description: Use it when ... Examples: ...`.
/// Such a text is quoted and the whole is read once more. Whatever is still wrong then is reported as the strict parser saw it.
fn parse_keys(yaml: &str) -> Result<Map<String, Value>, CatalogProblem> {
    parse_yaml(yaml).or_else(|problem| parse_with_quotes(yaml).ok_or(problem))
}

fn parse_with_quotes(yaml: &str) -> Option<Map<String, Value>> {
    let lines: Vec<&str> = yaml.lines().collect();
    let mut quoted = Vec::new();
    let mut text = String::with_capacity(yaml.len() + 16);
    for (i, line) in lines.iter().enumerate() {
        // An indented line after it belongs to the value, which then is no one-line text.
        let next = lines[i + 1..].iter().find(|next| !next.trim().is_empty());
        let one_line = next.is_none_or(|next| !next.starts_with([' ', '\t']));
        // Only a line that is wrong by itself: `maxTurns: 5` has to stay a number.
        match plain_entry(line).filter(|_| one_line && parse_yaml(line).is_err()) {
            Some((key, value)) => {
                text.push_str(&format!("{key}: '{}'\n", value.replace('\'', "''")));
                quoted.push((key, value));
            }
            None => {
                text.push_str(line);
                text.push('\n');
            }
        }
    }
    let keys = parse_yaml(&text).ok()?;
    // A line that only looked like an entry (inside a text or a list over several lines) is not one of the keys.
    let kept = quoted.iter().all(|(key, value)| keys.get(*key).and_then(Value::as_str) == Some(*value));
    (kept && !quoted.is_empty()).then_some(keys)
}

/// The key and the value of a top-level `key: value` line whose value is not quoted and starts no other YAML form.
fn plain_entry(line: &str) -> Option<(&str, &str)> {
    let (key, value) = line.split_once(':')?;
    let is_key = !key.is_empty() && key.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'));
    let value = value.strip_prefix([' ', '\t'])?.trim();
    let other_form = value.starts_with([',', '[', ']', '{', '}', '#', '&', '*', '!', '|', '>', '\'', '"', '%', '@', '`'])
        || ["-", "?", ":"]
            .iter()
            .any(|mark| value.strip_prefix(mark).is_some_and(|rest| rest.is_empty() || rest.starts_with(' ')));
    (is_key && !value.is_empty() && !other_form).then_some((key, value))
}

fn parse_yaml(yaml: &str) -> Result<Map<String, Value>, CatalogProblem> {
    // The YAML value first: it refuses duplicate keys, which a JSON map would drop without a word.
    let parsed: serde_yaml_ng::Value = serde_yaml_ng::from_str(yaml).map_err(|e| invalid(e.to_string()))?;
    if parsed.is_null() {
        return Ok(Map::new());
    }
    if !parsed.is_mapping() {
        return Err(invalid("the frontmatter is not a list of keys"));
    }
    serde_yaml_ng::from_str(yaml).map_err(|e| invalid(e.to_string()))
}

/// The file text of `keys` and `body`: LF, no BOM. `split` gives both back.
pub fn join(keys: &Map<String, Value>, body: &str) -> String {
    let yaml = if keys.is_empty() {
        String::new()
    } else {
        // JSON values with text keys always have a YAML form.
        serde_yaml_ng::to_string(keys).expect("JSON values are valid YAML")
    };
    format!("---\n{yaml}---\n{}", body.replace("\r\n", "\n"))
}

/// `^[a-z0-9]+(-[a-z0-9]+)*$` with 1 to 64 characters.
pub fn is_kebab_name(s: &str) -> bool {
    s.len() <= MAX_NAME_CHARS
        && s.split('-').all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kebab_names() {
        for ok in ["a", "a1", "code-review-2", "007", &"x".repeat(64)] {
            assert!(is_kebab_name(ok), "{ok}");
        }
        for bad in ["", "-", "-a", "a-", "a--b", "A", "a_b", "a b", "a\n", "../a", "zażółć", &"x".repeat(65)] {
            assert!(!is_kebab_name(bad), "{bad}");
        }
    }

    #[test]
    fn split_finds_only_whole_line_fences() {
        let f = split("---\na: |\n  x\n  ---\n  y\n--- \n\n---\nbody").unwrap();
        assert_eq!(f.keys["a"], "x\n---\ny\n");
        assert_eq!(f.body, "\n---\nbody");
        assert_eq!(split("---\na: 1\n---").unwrap().body, "");
        assert_eq!(split("---\n---\nb").unwrap(), Frontmatter { keys: Map::new(), body: "b".into() });
        assert_eq!(split(&join(&Map::new(), "b")).unwrap().body, "b");
    }

    #[test]
    fn split_refuses_broken_files() {
        for bad in
            ["", "text", "---\na: 1\n", "----\na: 1\n---\n", "---\n- a\n---\n", "---\na: [1\n---\n", "---\na: 1\na: 2\n---\n"]
        {
            assert_eq!(split(bad).unwrap_err().code, ProblemCode::InvalidFrontmatter, "{bad:?}");
        }
    }

    #[test]
    fn one_line_texts_with_a_colon_are_read_like_claude_code_does() {
        let description = r"Use this agent when it's late. Examples:\n<example>Context: a #1 bug. user: 'Fix it'</example>";
        let text =
            format!("---\nname: a\ndescription: {description}  \nmaxTurns: 5\nbackground: true\nhooks:\n  x: 1\n---\nb: c: d\n");
        let f = split(&text).unwrap();
        assert_eq!(
            Value::Object(f.keys.clone()),
            serde_json::json!({ "name": "a", "description": description, "maxTurns": 5, "background": true, "hooks": { "x": 1 } })
        );
        assert_eq!(f.keys.keys().collect::<Vec<_>>(), ["name", "description", "maxTurns", "background", "hooks"]);
        assert_eq!(f.body, "b: c: d\n");
        assert_eq!(split(&join(&f.keys, &f.body)).unwrap(), f);
    }

    #[test]
    fn nothing_but_a_one_line_text_is_guessed() {
        for bad in [
            // Another fault next to a text that could be quoted.
            "a: b: c\nd: [1",
            "a: b: c\na: 2",
            "a: b: c\n- d",
            // Over several lines, nested, or another YAML form.
            "a: b: c\n  more",
            "a:\n  b: c: d",
            "a: @b: c",
            "a: \"b\" c: d",
            "a: - b: c",
            // The second line is inside a quoted text.
            "a: \"b\nc: d: e\"\nf: g: h",
        ] {
            let strict = parse_yaml(bad).unwrap_err();
            assert_eq!(split(&format!("---\n{bad}\n---\n")).unwrap_err(), strict, "{bad:?}");
        }
    }
}
