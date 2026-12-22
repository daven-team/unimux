//! The typed answers of a prompt step: `name: type` lines declare them, an agent gives them through a tool or in its text.

use crate::condition::is_variable_name;
use serde_json::{Map, Number, Value};
use std::collections::BTreeMap;
use std::fmt;
use unimux_core::js_json::number_text;
use unimux_core::utf16::js_trim;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutputDecl {
    pub name: String,
    pub kind: OutputKind,
    /// Declared as `name?: type`; a value that was not given is `null`.
    pub optional: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OutputKind {
    Text,
    Number,
    Int,
    YesNo,
    List,
    OneOf(Vec<String>),
}

/// As in a declaration: `low|medium|high`.
impl fmt::Display for OutputKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            OutputKind::Text => "text",
            OutputKind::Number => "number",
            OutputKind::Int => "int",
            OutputKind::YesNo => "yes/no",
            OutputKind::List => "list",
            OutputKind::OneOf(options) => return f.write_str(&options.join("|")),
        })
    }
}

/// Blank lines are skipped.
pub fn parse_outputs(decls: &str) -> Result<Vec<OutputDecl>, String> {
    let mut found: Vec<OutputDecl> = Vec::new();
    for line in decls.lines().map(js_trim).filter(|line| !line.is_empty()) {
        let (name, kind) = line.split_once(':').ok_or_else(|| format!("\"{line}\" is not \"name: type\""))?;
        let (name, optional) = match js_trim(name) {
            name if name.ends_with('?') => (js_trim(&name[..name.len() - 1]), true),
            name => (name, false),
        };
        if !is_variable_name(name) {
            return Err(format!("\"{name}\" cannot be the name of an answer"));
        }
        if found.iter().any(|decl| decl.name == name) {
            return Err(format!("\"{name}\" is declared twice"));
        }
        found.push(OutputDecl { name: name.into(), kind: parse_kind(js_trim(kind))?, optional });
    }
    Ok(found)
}

fn parse_kind(kind: &str) -> Result<OutputKind, String> {
    Ok(match kind {
        "text" => OutputKind::Text,
        "number" => OutputKind::Number,
        "int" => OutputKind::Int,
        "yes/no" => OutputKind::YesNo,
        "list" => OutputKind::List,
        _ => {
            let options: Vec<String> = kind.split('|').map(|option| js_trim(option).to_string()).collect();
            let repeated = options.iter().enumerate().any(|(i, option)| options[..i].contains(option));
            if options.len() < 2 || repeated || options.contains(&String::new()) {
                return Err(format!("\"{kind}\" is not text, number, int, yes/no, list or a choice like a|b|c"));
            }
            OutputKind::OneOf(options)
        }
    })
}

/// One entry for every declaration, or one problem for every value that is missing or of the wrong type. Values that were not
/// asked for are left out.
pub fn check_answer(decls: &[OutputDecl], values: &Map<String, Value>) -> Result<BTreeMap<String, Value>, Vec<String>> {
    let (mut answer, mut problems) = (BTreeMap::new(), Vec::new());
    for OutputDecl { name, kind, optional } in decls {
        let given = values.get(name).filter(|value| match value {
            Value::Null => false,
            Value::String(text) => !js_trim(text).is_empty(),
            _ => true,
        });
        match given.map(|value| typed(kind, value)) {
            Some(Some(value)) => drop(answer.insert(name.clone(), value)),
            None if *optional => drop(answer.insert(name.clone(), Value::Null)),
            Some(None) => problems.push(format!("{name}: must be {}", expected(kind))),
            None => problems.push(format!("{name}: missing, must be {}", expected(kind))),
        }
    }
    if problems.is_empty() { Ok(answer) } else { Err(problems) }
}

fn expected(kind: &OutputKind) -> String {
    match kind {
        OutputKind::Text => "a text".into(),
        OutputKind::Number => "a number".into(),
        OutputKind::Int => "a whole number".into(),
        OutputKind::YesNo => "yes or no".into(),
        OutputKind::List => "a list: a, b, c (or [] for none)".into(),
        OutputKind::OneOf(options) => format!("one of: {}", options.join(", ")),
    }
}

fn typed(kind: &OutputKind, value: &Value) -> Option<Value> {
    let scalar = |value: &Value| !matches!(value, Value::Null | Value::Array(_) | Value::Object(_));
    match kind {
        OutputKind::Text => scalar(value).then(|| Value::String(value_text(value))),
        OutputKind::Number => as_number(value).map(Value::Number),
        OutputKind::Int => as_number(value).and_then(whole).map(Value::Number),
        OutputKind::YesNo => match value {
            Value::String(text) => as_yes_no(text).map(Value::Bool),
            value => value.as_bool().map(Value::Bool),
        },
        OutputKind::List => match value {
            Value::Array(items) => items.iter().all(scalar).then(|| value.clone()),
            Value::String(text) => match serde_json::from_str(text) {
                Ok(list @ Value::Array(_)) => typed(kind, &list),
                _ => Some(text.split(',').map(js_trim).filter(|item| !item.is_empty()).collect()),
            },
            _ => None,
        },
        OutputKind::OneOf(options) => {
            let text = scalar(value).then(|| value_text(value))?;
            let text = js_trim(&text);
            let same_letters = || options.iter().find(|option| option.to_lowercase() == text.to_lowercase());
            options.iter().find(|option| *option == text).or_else(same_letters).map(|option| Value::from(option.as_str()))
        }
    }
}

/// `3` and `3.0`, but not `2.5`.
fn whole(n: Number) -> Option<Number> {
    const EXACT: f64 = 9_007_199_254_740_992.0;
    if n.is_i64() || n.is_u64() {
        return Some(n);
    }
    n.as_f64().filter(|f| f.fract() == 0.0 && f.abs() <= EXACT).map(|f| Number::from(f as i64))
}

/// Reads the `name: value` lines of a text, also when they are written as Markdown (`- **risk**: high`). The last line with a
/// name wins.
pub fn parse_answer_text(decls: &[OutputDecl], text: &str) -> Result<BTreeMap<String, Value>, Vec<String>> {
    let mut values = Map::new();
    for (name, value) in text.lines().filter_map(|line| line.split_once(':')) {
        let label = name.trim_start_matches(|c: char| c.is_whitespace() || "-+>#".contains(c));
        let label = label.strip_prefix("* ").unwrap_or(label).trim_start();
        let name = label.trim_start_matches('*');
        let marks = &label[..label.len() - name.len()];
        // `**risk:** high` or `**risk: high**`; the marks of `**risk**: high` end before the colon.
        let value = if marks.is_empty() || name.contains('*') {
            value
        } else {
            value.strip_prefix(marks).or_else(|| value.trim_end().strip_suffix(marks)).unwrap_or(value)
        };
        let name = name.trim_matches(|c: char| c.is_whitespace() || "*`\"?".contains(c));
        if decls.iter().any(|decl| decl.name == name) {
            values.insert(name.into(), unwrapped(value).into());
        }
    }
    check_answer(decls, &values)
}

/// The value without the code, bold or quotation marks around all of it.
fn unwrapped(value: &str) -> &str {
    let value = js_trim(value);
    let inner = |mark: &str| value.strip_prefix(mark)?.strip_suffix(mark).filter(|inner| !inner.contains(mark));
    ["**", "`", "\"", "'"].into_iter().find_map(inner).unwrap_or(value)
}

/// `name: type` lines: what an agent whose answer was not understood is asked for.
pub fn answer_format(decls: &[OutputDecl]) -> String {
    let line = |decl: &OutputDecl| format!("{}{}: {}", decl.name, if decl.optional { "?" } else { "" }, decl.kind);
    decls.iter().map(line).collect::<Vec<_>>().join("\n")
}

/// A number, or a text that says one.
pub(crate) fn as_number(value: &Value) -> Option<Number> {
    match value {
        Value::Number(n) => Some(n.clone()),
        Value::String(text) => js_trim(text).parse().ok(),
        _ => None,
    }
}

pub(crate) fn as_yes_no(text: &str) -> Option<bool> {
    let text = js_trim(text);
    let is = |words: [&str; 2]| words.into_iter().any(|word| text.eq_ignore_ascii_case(word));
    if is(["yes", "true"]) { Some(true) } else { is(["no", "false"]).then_some(false) }
}

/// A value inside a text: lists joined with ", ", yes/no as words, nothing for a value that was not given.
pub(crate) fn value_text(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::Bool(yes) => if *yes { "yes" } else { "no" }.into(),
        Value::Number(n) => number_text(n),
        Value::String(text) => text.clone(),
        Value::Array(items) => items.iter().map(value_text).collect::<Vec<_>>().join(", "),
        Value::Object(_) => value.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn check(decls: &str, values: Value) -> Result<Value, Vec<String>> {
        check_answer(&parse_outputs(decls).unwrap(), values.as_object().unwrap()).map(|answer| json!(answer))
    }

    #[test]
    fn outputs_parse_and_check() {
        let d = parse_outputs("summary: text\nrisk: low|medium|high\nfiles: list\ncount: int\nmerge?: yes/no\nscore: number")
            .unwrap();
        assert_eq!(
            d.iter().map(|o| (o.name.as_str(), o.optional)).collect::<Vec<_>>(),
            vec![("summary", false), ("risk", false), ("files", false), ("count", false), ("merge", true), ("score", false)]
        );
        let given = json!({"summary": "s", "risk": "high", "files": "a.ts, b.ts", "count": "3", "score": 2.5});
        let ok = check_answer(&d, given.as_object().unwrap()).unwrap();
        assert_eq!(
            (ok["files"].clone(), ok["count"].clone(), ok["merge"].clone()),
            (json!(["a.ts", "b.ts"]), json!(3), Value::Null)
        );
        let given = json!({"summary": "s", "risk": "huge", "files": [], "count": 2.5, "score": "x"});
        let bad = check_answer(&d, given.as_object().unwrap()).unwrap_err();
        assert_eq!(bad.len(), 3);
        assert!(parse_outputs("a: colour").is_err());
    }

    #[test]
    fn answer_text() {
        let d = parse_outputs("risk: low|high\nmerge: yes/no").unwrap();
        let got = parse_answer_text(&d, "Here you go\nrisk: high\nmerge: no\nrisk: low").unwrap();
        assert_eq!((got["risk"].clone(), got["merge"].clone()), (json!("low"), json!(false)));
    }

    #[test]
    fn declarations() {
        for bad in
            ["risk", ": text", "a b: text", "not: text", "yes: text", "a: text\na: int", "a: x|", "a: x|x", "a:", "a: Text"]
        {
            assert!(parse_outputs(bad).is_err(), "{bad}");
        }
        assert_eq!(parse_outputs(" \r\n\n"), Ok(vec![]));
        let decls = "a: text\nb?: number\nc: int\nd: yes/no\ne: list\nf?: x|y z";
        assert_eq!(answer_format(&parse_outputs(&decls.replace('\n', "\r\n\r\n")).unwrap()), decls);
    }

    #[test]
    fn answers_are_read_by_their_type() {
        assert_eq!(check("a: int", json!({"a": 3.0, "extra": 1})), Ok(json!({"a": 3})));
        assert_eq!(check("a: yes/no", json!({"a": "Yes"})), Ok(json!({"a": true})));
        assert_eq!(check("a: Low|high", json!({"a": " low "})), Ok(json!({"a": "Low"})));
        assert_eq!(check("a: 1|2", json!({"a": 2})), Ok(json!({"a": "2"})));
        assert_eq!(check("a: text", json!({"a": 2})), Ok(json!({"a": "2"})));
        assert_eq!(check("a: list", json!({"a": "[\"x, y\", 2]"})), Ok(json!({"a": ["x, y", 2]})));
        assert_eq!(check("a: list", json!({"a": "[x] done, more"})), Ok(json!({"a": ["[x] done", "more"]})));
        for (decl, value) in [
            ("a: number", json!("NaN")),
            ("a: int", json!(1e300)),
            ("a: yes/no", json!(1)),
            ("a: list", json!([[1]])),
            ("a: text", json!([])),
        ] {
            assert!(check(decl, json!({"a": value})).is_err(), "{decl} {value}");
        }
    }

    #[test]
    fn a_blank_answer_was_not_given() {
        assert_eq!(check("a?: list\nb?: text", json!({"a": " ", "b": null})), Ok(json!({"a": null, "b": null})));
        assert_eq!(check("a: text\nb: list", json!({"a": ""})).unwrap_err().len(), 2);
        // An optional value of the wrong type is still a mistake.
        assert!(check("a?: int", json!({"a": "many"})).is_err());
    }

    #[test]
    fn answers_in_lines_that_are_bold_as_a_whole() {
        let read = |text: &str| parse_answer_text(&parse_outputs("a: text").unwrap(), text).map(|v| v["a"].clone());
        for text in ["**a: x**", "- **a: x**", "* **a: x** ", "* **a:** x", "*a: x*", "***a: x***", "**a: `x`**", "* a: x"] {
            assert_eq!(read(text), Ok(json!("x")), "{text}");
        }
        for (text, value) in
            [("**a**: see **b**", "see **b**"), ("**a: **/*.ts**", "**/*.ts"), ("a: x**", "x**"), ("* a: b*", "b*")]
        {
            assert_eq!(read(text), Ok(json!(value)), "{text}");
        }
    }

    #[test]
    fn markdown_answers() {
        let read = |decl: &str, text: &str| parse_answer_text(&parse_outputs(decl).unwrap(), text).map(|v| v["a"].clone());
        for text in ["a: x", "- a: x", "* **a**: x", "**a:** x", "- `a`: `x`", "> a : \"x\"", "a?: **x**", "a: y\r\na: x\r\n"] {
            assert_eq!(read("a?: text", text), Ok(json!("x")), "{text}");
        }
        for value in ["**/*.ts", "`x` and `y`", "see http://x", "'"] {
            assert_eq!(read("a: text", &format!("a: {value}")), Ok(json!(value)));
        }
        assert_eq!(read("a: list", "a: []"), Ok(json!([])));
        // A list below its name is not read, so it must not count as an empty one.
        assert!(read("a: list", "a:\n- x\n- y").is_err());
    }
}
