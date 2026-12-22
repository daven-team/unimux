//! Whether a chart source can be drawn: the accept / refuse decision of `parseChart` in `src/shared/chartFormat.ts` (the
//! format is described in `docs/dashboard-charts.md`). The window parses the text again to draw it, so only the decision is
//! ported. Parity: `test/golden/dashboard-chart.jsonl`.

use std::collections::HashMap;
use unimux_core::utf16::{self, is_js_space_char, js_trim, js_trim_start};

/// Counted in UTF-16 code units, like `text.length`.
const SOURCE_MAX: usize = 20_000;
const ROWS_MAX: usize = 500;
const SERIES_MAX: usize = 8;
const TYPES: [&str; 5] = ["bar", "line", "area", "donut", "stackedBar"];
const STACKS: [&str; 2] = ["normal", "percent"];

/// `Err` holds a short English reason (agents read it).
pub fn validate_chart(source: &str) -> Result<(), String> {
    if utf16::len(source) > SOURCE_MAX {
        return Err(format!("chart source over {SOURCE_MAX} characters"));
    }
    let text = source.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = text.split('\n').collect();
    let lines = strip_fence(&lines);

    let mut settings = HashMap::new();
    let mut header = lines.len();
    for (i, line) in lines.iter().enumerate() {
        let line = js_trim(line);
        if line.is_empty() {
            continue;
        }
        let Some((key, value)) = setting(line) else {
            header = i;
            break;
        };
        settings.insert(key, value);
    }
    // An empty value counts as not set.
    let setting = |key: &str| settings.get(key).copied().filter(|value| !value.is_empty());

    let kind = setting("type").unwrap_or("bar");
    if !TYPES.contains(&kind) {
        return Err(format!("unknown chart type \"{kind}\""));
    }
    let csv = lines[header..].join("\n");
    let table = parse_delimited(&csv, detect_delimiter(&csv));
    let columns = table.first().map_or(&[][..], Vec::as_slice);
    if columns.len() < 2 {
        return Err("a chart needs at least two columns".into());
    }
    let rows = table.len() - 1;
    if rows == 0 {
        return Err("a chart needs at least one data row".into());
    }
    if let Some(x) = setting("x")
        && !columns.iter().any(|name| name == x)
    {
        return Err(format!("x column \"{x}\" not found"));
    }
    if setting("stack").is_some_and(|stack| !STACKS.contains(&stack)) {
        return Err("stack must be normal or percent".into());
    }
    if columns.len() - 1 > SERIES_MAX {
        return Err(format!("at most {SERIES_MAX} series"));
    }
    if rows > ROWS_MAX {
        return Err(format!("at most {ROWS_MAX} rows"));
    }
    Ok(())
}

/// Drops the blank lines around the text, then the ```` ```chart ```` line and the closing ```` ``` ```` line.
fn strip_fence<'a, 'b>(lines: &'b [&'a str]) -> &'b [&'a str] {
    let filled = |line: &&str| !js_trim(line).is_empty();
    let Some(start) = lines.iter().position(filled) else { return &[] };
    let end = lines.iter().rposition(filled).map_or(start, |last| last + 1);
    let lines = &lines[start..end];
    match lines {
        [open, rest @ ..] if js_trim(open).strip_prefix("```").is_some_and(|word| js_trim_start(word) == "chart") => match rest {
            [inner @ .., close] if js_trim(close) == "```" => inner,
            _ => rest,
        },
        _ => lines,
    }
}

/// `/^([A-Za-z][A-Za-z0-9]*):(?:\s+(.*))?$/` on a trimmed line; `.` stops at U+2028 and U+2029.
fn setting(line: &str) -> Option<(&str, &str)> {
    let (key, rest) = line.split_once(':')?;
    if !key.starts_with(|c: char| c.is_ascii_alphabetic()) || !key.chars().all(|c| c.is_ascii_alphanumeric()) {
        return None;
    }
    if !rest.is_empty() && !rest.starts_with(is_js_space_char) {
        return None;
    }
    let value = js_trim_start(rest);
    (!value.contains(['\u{2028}', '\u{2029}'])).then_some((key, value))
}

/// `detectDelimiter` of `src/shared/csv.ts`: the candidate every one of the first lines has most often; the comma on a tie.
fn detect_delimiter(csv: &str) -> char {
    let lines: Vec<&str> = csv.split('\n').take(5).filter(|line| !line.is_empty()).collect();
    let (mut best, mut best_score) = (',', 0);
    for candidate in [',', ';', '\t', '|'] {
        let score = lines.iter().map(|line| line.matches(candidate).count()).min().unwrap_or(0);
        if score > best_score {
            (best, best_score) = (candidate, score);
        }
    }
    best
}

/// `parseDelimited` of `src/shared/csv.ts` (line ends are `\n` here) with trimmed cells and without blank rows.
pub(crate) fn parse_delimited(csv: &str, delimiter: char) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut field = String::new();
    let mut quoted = false;
    let mut chars = csv.chars().peekable();
    while let Some(c) = chars.next() {
        if quoted {
            if c != '"' {
                field.push(c);
            } else if chars.next_if_eq(&'"').is_some() {
                field.push('"');
            } else {
                quoted = false;
            }
        } else if c == '"' && field.is_empty() {
            quoted = true;
        } else if c == delimiter {
            row.push(std::mem::take(&mut field));
        } else if c == '\n' {
            row.push(std::mem::take(&mut field));
            rows.push(std::mem::take(&mut row));
        } else {
            field.push(c);
        }
    }
    row.push(field);
    rows.push(row);
    for cell in rows.iter_mut().flatten() {
        *cell = js_trim(cell).to_owned();
    }
    rows.retain(|row| row.iter().any(|cell| !cell.is_empty()));
    rows
}
