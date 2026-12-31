//! The conditions of workflow steps, evaluated without a model: `score > 5 and not (risk == "high" or tags contains 'bug')`.
//! `or` binds weaker than `and`, then `not`, then a comparison.

use crate::outputs::{as_number, as_yes_no};
use serde_json::{Number, Value};
use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};

/// Both limits keep the recursion of the parser and of `eval_condition` far from the end of the stack.
const MAX_BYTES: usize = 4_000;
const MAX_DEPTH: usize = 40;
const OPERATORS: [&str; 4] = ["and", "or", "not", "contains"];

#[derive(Debug, Clone, PartialEq)]
pub enum Condition {
    Or(Box<Condition>, Box<Condition>),
    And(Box<Condition>, Box<Condition>),
    Not(Box<Condition>),
    Cmp(Operand, CmpOp, Operand),
    Truthy(Operand),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CmpOp {
    Eq,
    Ne,
    Lt,
    Gt,
    Contains,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Operand {
    Literal(Value),
    Var(String),
}

/// `[A-Za-z_][A-Za-z0-9_]*` without the words of the language, which a condition could not read as a variable.
pub fn is_variable_name(name: &str) -> bool {
    is_word(name) && !OPERATORS.contains(&name) && as_yes_no(name).is_none()
}

fn is_word(text: &str) -> bool {
    text.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') && text.bytes().all(is_word_byte)
}

fn is_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

pub fn parse_condition(expr: &str) -> Result<Condition, String> {
    if expr.len() > MAX_BYTES {
        return Err("the condition is too long".into());
    }
    let mut parser = Parser { tokens: tokens(expr)?, at: 0, depth: 0 };
    let condition = parser.or()?;
    match parser.next() {
        None => Ok(condition),
        Some(token) => Err(unexpected(&token)),
    }
}

/// An unknown variable or a comparison of the wrong types is an error, also where the other side of an `and` or `or` already
/// decides: a mistake shows up in every run.
pub fn eval_condition(c: &Condition, vars: &BTreeMap<String, Value>) -> Result<bool, String> {
    Ok(match c {
        Condition::Or(a, b) => {
            let (a, b) = (eval_condition(a, vars)?, eval_condition(b, vars)?);
            a || b
        }
        Condition::And(a, b) => {
            let (a, b) = (eval_condition(a, vars)?, eval_condition(b, vars)?);
            a && b
        }
        Condition::Not(a) => !eval_condition(a, vars)?,
        Condition::Cmp(a, op, b) => compare(a.value(vars)?, *op, b.value(vars)?)?,
        Condition::Truthy(a) => truthy(a.value(vars)?),
    })
}

impl Condition {
    pub(crate) fn variables(&self) -> BTreeSet<String> {
        match self {
            Condition::Or(a, b) | Condition::And(a, b) => a.variables().into_iter().chain(b.variables()).collect(),
            Condition::Not(a) => a.variables(),
            Condition::Cmp(a, _, b) => a.name().into_iter().chain(b.name()).collect(),
            Condition::Truthy(a) => a.name().into_iter().collect(),
        }
    }
}

impl Operand {
    fn name(&self) -> Option<String> {
        match self {
            Operand::Literal(_) => None,
            Operand::Var(name) => Some(name.clone()),
        }
    }

    fn value<'a>(&'a self, vars: &'a BTreeMap<String, Value>) -> Result<&'a Value, String> {
        match self {
            Operand::Literal(value) => Ok(value),
            Operand::Var(name) => vars.get(name).ok_or_else(|| format!("unknown variable \"{name}\"")),
        }
    }
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64() != Some(0.0),
        Value::String(s) => !s.is_empty(),
        Value::Array(list) => !list.is_empty(),
        Value::Object(map) => !map.is_empty(),
    }
}

/// `null` is an optional output that was not given: it equals only itself, and is neither less, greater nor a container.
fn compare(a: &Value, op: CmpOp, b: &Value) -> Result<bool, String> {
    let ordering = |wanted: Ordering| {
        if a.is_null() || b.is_null() {
            return Ok(false);
        }
        match (as_number(a), as_number(b)) {
            (Some(a), Some(b)) => Ok(number_order(&a, &b) == Some(wanted)),
            _ => Err("< and > compare numbers only".to_string()),
        }
    };
    match op {
        CmpOp::Eq => Ok(equal(a, b)),
        CmpOp::Ne => Ok(!equal(a, b)),
        CmpOp::Lt => ordering(Ordering::Less),
        CmpOp::Gt => ordering(Ordering::Greater),
        CmpOp::Contains => match (a, b) {
            (Value::Null, _) | (_, Value::Null) => Ok(false),
            (Value::Array(list), item) => Ok(list.iter().any(|v| equal(v, item))),
            (Value::String(text), Value::String(part)) => Ok(text.contains(part.as_str())),
            (Value::String(text), Value::Number(part)) => Ok(text.contains(&part.to_string())),
            _ => Err("contains looks for a text in a text or in a list".into()),
        },
    }
}

/// Run variables and script output are texts, so a text is compared with a number or a yes/no by what it says.
fn equal(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Bool(yes), Value::String(text)) | (Value::String(text), Value::Bool(yes)) => as_yes_no(text) == Some(*yes),
        (Value::Number(_), Value::Number(_) | Value::String(_)) | (Value::String(_), Value::Number(_)) => {
            matches!((as_number(a), as_number(b)), (Some(a), Some(b)) if number_order(&a, &b) == Some(Ordering::Equal))
        }
        (Value::Array(a), Value::Array(b)) => a.len() == b.len() && a.iter().zip(b).all(|(a, b)| equal(a, b)),
        _ => a == b,
    }
}

fn number_order(a: &Number, b: &Number) -> Option<Ordering> {
    match (a.as_i64(), b.as_i64()) {
        (Some(a), Some(b)) => Some(a.cmp(&b)),
        _ => a.as_f64()?.partial_cmp(&b.as_f64()?),
    }
}

#[derive(Debug, Clone, PartialEq)]
enum Token<'a> {
    Value(Value),
    Word(&'a str),
    Cmp(CmpOp),
    Open,
    Close,
}

fn unexpected(token: &Token) -> String {
    match token {
        Token::Value(value) => format!("unexpected {value}"),
        Token::Word(word) => format!("unexpected \"{word}\""),
        Token::Cmp(_) => "unexpected comparison".into(),
        Token::Open => "unexpected \"(\"".into(),
        Token::Close => "unexpected \")\"".into(),
    }
}

fn tokens(expr: &str) -> Result<Vec<Token<'_>>, String> {
    let mut found = Vec::new();
    let mut rest = expr.trim_start();
    while let Some(first) = rest.chars().next() {
        let word = rest.bytes().take_while(|b| is_word_byte(*b)).count();
        let (token, len) = if let Some(op) = rest.get(..2).and_then(|two| match two {
            "==" => Some(CmpOp::Eq),
            "!=" => Some(CmpOp::Ne),
            _ => None,
        }) {
            (Token::Cmp(op), 2)
        } else {
            match first {
                '<' => (Token::Cmp(CmpOp::Lt), 1),
                '>' => (Token::Cmp(CmpOp::Gt), 1),
                '(' => (Token::Open, 1),
                ')' => (Token::Close, 1),
                '"' | '\'' => {
                    let end = rest[1..].find(first).ok_or("a text without its closing quote")?;
                    (Token::Value(Value::from(&rest[1..=end])), end + 2)
                }
                '-' | '0'..='9' => {
                    let len = 1 + rest[1..].bytes().take_while(|b| is_word_byte(*b) || *b == b'.').count();
                    let number = rest[..len].parse().map_err(|_| format!("\"{}\" is not a number", &rest[..len]))?;
                    (Token::Value(Value::Number(number)), len)
                }
                _ if word > 0 => (
                    match &rest[..word] {
                        "true" | "yes" => Token::Value(Value::Bool(true)),
                        "false" | "no" => Token::Value(Value::Bool(false)),
                        "contains" => Token::Cmp(CmpOp::Contains),
                        word => Token::Word(word),
                    },
                    word,
                ),
                other => return Err(format!("unexpected \"{other}\"")),
            }
        };
        found.push(token);
        rest = rest[len..].trim_start();
    }
    Ok(found)
}

struct Parser<'a> {
    tokens: Vec<Token<'a>>,
    at: usize,
    depth: usize,
}

impl<'a> Parser<'a> {
    fn next(&mut self) -> Option<Token<'a>> {
        let token = self.tokens.get(self.at).cloned();
        self.at += 1;
        token
    }

    fn take(&mut self, word: &str) -> bool {
        let found = self.tokens.get(self.at) == Some(&Token::Word(word));
        self.at += usize::from(found);
        found
    }

    fn deeper(&mut self, parse: impl FnOnce(&mut Self) -> Result<Condition, String>) -> Result<Condition, String> {
        if self.depth == MAX_DEPTH {
            return Err("the condition is nested too deep".into());
        }
        self.depth += 1;
        let inner = parse(self);
        self.depth -= 1;
        inner
    }

    fn or(&mut self) -> Result<Condition, String> {
        let mut left = self.and()?;
        while self.take("or") {
            left = Condition::Or(Box::new(left), Box::new(self.and()?));
        }
        Ok(left)
    }

    fn and(&mut self) -> Result<Condition, String> {
        let mut left = self.not()?;
        while self.take("and") {
            left = Condition::And(Box::new(left), Box::new(self.not()?));
        }
        Ok(left)
    }

    fn not(&mut self) -> Result<Condition, String> {
        if self.take("not") { Ok(Condition::Not(Box::new(self.deeper(Self::not)?))) } else { self.comparison() }
    }

    fn comparison(&mut self) -> Result<Condition, String> {
        let operand = |side: Condition| match side {
            Condition::Truthy(operand) => Ok(operand),
            _ => Err("a comparison needs a value on both sides"),
        };
        let left = self.primary()?;
        let Some(&Token::Cmp(op)) = self.tokens.get(self.at) else { return Ok(left) };
        self.at += 1;
        Ok(Condition::Cmp(operand(left)?, op, operand(self.primary()?)?))
    }

    /// A value, or a condition in parentheses.
    fn primary(&mut self) -> Result<Condition, String> {
        match self.next() {
            Some(Token::Value(value)) => Ok(Condition::Truthy(Operand::Literal(value))),
            Some(Token::Word(word)) if !OPERATORS.contains(&word) => Ok(Condition::Truthy(Operand::Var(word.into()))),
            Some(Token::Open) => {
                let inner = self.deeper(Self::or)?;
                match self.next() {
                    Some(Token::Close) => Ok(inner),
                    Some(token) => Err(unexpected(&token)),
                    None => Err("a \"(\" without its \")\"".into()),
                }
            }
            Some(token) => Err(unexpected(&token)),
            None => Err("the condition ends too early".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn vars() -> BTreeMap<String, Value> {
        [
            ("score", json!(7)),
            ("ok", json!(true)),
            ("tags", json!(["ui", "bug"])),
            ("title", json!("Fix login")),
            ("note", Value::Null),
            ("count", json!("42")),
            ("answer", json!("No")),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v))
        .collect()
    }

    fn eval(expr: &str) -> Result<bool, String> {
        eval_condition(&parse_condition(expr)?, &vars())
    }

    #[test]
    fn evaluates() {
        for (expr, want) in [
            ("score > 5 and ok", true),
            ("not ok or score < 3", false),
            ("tags contains \"bug\"", true),
            ("title contains 'login'", true),
            ("ok == yes", true),
            ("(score > 9) or (title != \"x\")", true),
            ("note", false),
            ("score", true),
        ] {
            assert_eq!(eval_condition(&parse_condition(expr).unwrap(), &vars()), Ok(want), "{expr}");
        }
    }

    #[test]
    fn errors() {
        assert!(parse_condition("score >").is_err());
        assert!(parse_condition("score === 1").is_err());
        assert!(eval_condition(&parse_condition("missing == 1").unwrap(), &vars()).is_err());
        assert!(eval_condition(&parse_condition("title > 1").unwrap(), &vars()).is_err());
    }

    #[test]
    fn precedence() {
        for (expr, same) in [
            ("ok or ok and note", "ok or (ok and note)"),
            ("not note and note", "(not note) and note"),
            ("not score == 7", "not (score == 7)"),
            ("ok or note or ok", "(ok or note) or ok"),
            ("(score) == ((7))", "score == 7"),
        ] {
            assert_eq!(parse_condition(expr), parse_condition(same), "{expr}");
        }
        assert_eq!((eval("ok or ok and note"), eval("(ok or ok) and note")), (Ok(true), Ok(false)));
    }

    #[test]
    fn texts_compare_with_numbers_and_yes_no_by_what_they_say() {
        for (expr, want) in [
            ("count > 40", true),
            ("count == 42.0", true),
            ("title == 42", false),
            ("answer == no", true),
            ("answer != false", false),
            ("title == yes", false),
            ("score == \"7\"", true),
            ("score > -1.5", true),
            ("score contains 7", false),
        ] {
            assert_eq!(eval(expr).unwrap_or(false), want, "{expr}");
        }
        assert!(eval("score contains 7").is_err());
    }

    #[test]
    fn an_optional_answer_that_was_not_given_is_only_equal_to_itself() {
        for expr in ["note > 1", "note < 1", "note == \"\"", "note == no", "note contains \"x\"", "tags contains note"] {
            assert_eq!(eval(expr), Ok(false), "{expr}");
        }
        assert_eq!((eval("not note"), eval("note != 1")), (Ok(true), Ok(true)));
    }

    #[test]
    fn a_mistake_shows_up_even_when_the_other_side_decides() {
        assert!(eval("ok or missing").is_err());
        assert!(eval("note and title > 1").is_err());
    }

    #[test]
    fn broken_conditions() {
        for expr in [
            "",
            " ",
            "ok ok",
            "(ok",
            "ok)",
            "()",
            "and ok",
            "ok and",
            "not",
            "score < 5 < 6",
            "score <= 5",
            "ok && ok",
            "!ok",
            "5x > 1",
            "'open",
            "(ok and ok) == yes",
            "score > not ok",
            "zażółć == 1",
            "- 5 < 1",
            "1.2.3",
            "contains",
        ] {
            assert!(parse_condition(expr).is_err(), "{expr}");
        }
        for deep in ["(".repeat(3_000), "not ".repeat(900) + "ok", "ok or ".repeat(5_000) + "ok"] {
            assert!(parse_condition(&deep).is_err());
        }
        assert_eq!(eval(&("note or ".repeat(490) + "ok")), Ok(true));
        assert_eq!(eval(&format!("{}ok{}", "(".repeat(40), ")".repeat(40))), Ok(true));
    }

    #[test]
    fn variable_names() {
        assert!(["a", "_x", "fileCount2"].into_iter().all(is_variable_name));
        assert!(!["", "2a", "a-b", "a b", "ż", "not", "contains", "yes", "true"].into_iter().any(is_variable_name));
    }
}
