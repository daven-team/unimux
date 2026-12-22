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
            return Ok(Frontmatter { keys: parse_yaml(&text[first.len()..end])?, body: text[end + line.len()..].to_owned() });
        }
        end += line.len();
    }
    Err(invalid("the closing --- is missing"))
}

/// `---` at the start of a line; an indented one belongs to a YAML block text.
fn is_fence(line: &str) -> bool {
    line.trim_end() == "---"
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
}
