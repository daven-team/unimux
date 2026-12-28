//! Find and replace across a project (1.1.4 src/shared/search.ts and src/main/search.ts): the pattern of the search box,
//! the per-line matches with UTF-16 lines, columns and previews, the replacement tokens, the include / exclude globs, the
//! depth-first walk in name order with its budgets (20000 files, 10 s, 5000 matches), a cancel flag per window, and the
//! replace through the editor's conflict-safe writer. A few threads read and match the files ahead of the walk, whose
//! thread takes their results in name order; the cancel flag and the 10 s reach into a match under way. Every line is
//! matched as UTF-16 code units, like the JS strings of 1.1.4. Golden rows: test/golden/search-*.jsonl.

use std::collections::VecDeque;
use std::panic::{AssertUnwindSafe, catch_unwind, resume_unwind};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::RecvTimeoutError;
use std::sync::{Mutex, mpsc};
use std::time::{Duration, Instant};

use memchr::{memchr2, memchr2_iter, memmem};
use serde_json::{Map, Value, json};

use crate::collate::compare_names;
use crate::fsx::{self, DirentKind};
use crate::jspath::{self, Flavor};
use crate::jsregex::{JsRegex, Stopped, Watch, v8_message};
use crate::preview::{self, PREVIEW_BYTES, Preview};
use crate::project::{self, IGNORED_FOLDERS};
use crate::save::{self, SaveResult};

pub const MAX_MATCHES: usize = 5000;
pub const MAX_LINE_LENGTH: usize = 5000;
pub const MAX_FILES: usize = 20000;
pub const TIME_BUDGET_MS: f64 = 10000.0;
/// The most threads one search uses; [`workers`] takes fewer on a small PC.
const MAX_WORKERS: usize = 8;
/// Files started ahead of the one whose result is taken next, per worker.
const AHEAD: usize = 4;
/// The walk waits this long for the next result before it looks at the clock: a file may be stuck in one match.
const STUCK: Duration = Duration::from_millis(500);
/// A file matched for less than this is finished even when the time is up: it may have come late from a slow disk.
const QUICK: Duration = Duration::from_millis(50);
const PREVIEW_BEFORE: usize = 60;
const PREVIEW_AFTER: usize = 160;

const INVALID_REGEX: &str = "Nieprawidłowe wyrażenie regularne: ";
const F: Flavor = Flavor::native();

/// What 1.1.4 threw (a TypeError of a malformed request): the IPC call fails.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Thrown(pub String);

/// `!!value` of JS.
pub fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// `SearchOptions` as the renderer sent them.
#[derive(Debug, Clone, Default)]
pub struct SearchOptions {
    pub query: String,
    /// The query was a truthy value that is no string (a regex search only): `String(value)` may be empty (`[]`), and
    /// 1.1.4 still compiled it, since its empty check was `!options.query`.
    pub query_object: bool,
    pub case_sensitive: bool,
    pub whole_word: bool,
    pub regex: bool,
    pub include: Option<String>,
    pub exclude: Option<String>,
    pub include_ignored: bool,
}

impl SearchOptions {
    /// Reads the options like 1.1.4 used them; what made its code throw is a [`Thrown`].
    pub fn from_json(v: &Value) -> Result<Self, Thrown> {
        let Some(o) = v.as_object() else {
            return Err(Thrown(format!(
                "Cannot read properties of {} (reading 'query')",
                if v.is_null() { "null" } else { "undefined" }
            )));
        };
        let get = |k: &str| o.get(k).unwrap_or(&Value::Null);
        // Only escapeRegExp called `.replace` on the query; a regex search gave any value to `new RegExp`, which took
        // `String(value)`.
        let (query, query_object) = match get("query") {
            Value::String(s) => (s.clone(), false),
            q if !truthy(q) => (String::new(), false),
            q if truthy(get("regex")) => (js_string(q), true),
            _ => return Err(Thrown("text.replace is not a function".into())),
        };
        let spec = |k: &str| match get(k) {
            Value::Null => Ok(None),
            Value::String(s) => Ok(Some(s.clone())),
            _ => Err(Thrown("(spec ?? '').split is not a function".into())),
        };
        Ok(Self {
            query,
            query_object,
            case_sensitive: truthy(get("caseSensitive")),
            whole_word: truthy(get("wholeWord")),
            regex: truthy(get("regex")),
            include: spec("include")?,
            exclude: spec("exclude")?,
            include_ignored: truthy(get("includeIgnored")),
        })
    }
}

/// `String(value)` of a JSON value: numbers as JS prints them, arrays joined with `,` (null as empty), objects as
/// `[object Object]`.
fn js_string(v: &Value) -> String {
    match v {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => match n.as_f64() {
            Some(0.0) => "0".into(), // -0 too
            Some(f) => ryu_js::Buffer::new().format(f).to_string(),
            None => n.to_string(),
        },
        Value::String(s) => s.clone(),
        Value::Array(items) => {
            items.iter().map(|x| if x.is_null() { String::new() } else { js_string(x) }).collect::<Vec<_>>().join(",")
        }
        Value::Object(_) => "[object Object]".into(),
    }
}

/// `escapeRegExp`: `.*+?^${}()|[]\` get a backslash.
pub fn escape_regexp(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 8);
    for c in text.chars() {
        if ".*+?^${}()|[]\\".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// `buildPattern`: the compiled search, `Err(None)` for an empty query, `Err(Some(message))` for an invalid expression.
pub fn build_pattern(options: &SearchOptions) -> Result<JsRegex, Option<String>> {
    if options.query.is_empty() && !options.query_object {
        return Err(None);
    }
    let body = if options.regex { options.query.clone() } else { escape_regexp(&options.query) };
    let icase = !options.case_sensitive;
    let unicode =
        if options.whole_word { format!("(?<![\\p{{L}}\\p{{N}}_])(?:{body})(?![\\p{{L}}\\p{{N}}_])") } else { body.clone() };
    if let Ok(re) = JsRegex::new(&unicode, icase, true) {
        return Ok(re);
    }
    let legacy = if options.whole_word { format!("(?<![\\w])(?:{body})(?![\\w])") } else { body };
    match JsRegex::new(&legacy, icase, false) {
        Ok(re) => Ok(re),
        Err(reason) => Err(Some(v8_message(&legacy, if icase { "gi" } else { "g" }, &reason))),
    }
}

/// `text.split(/\r\n|\r|\n/)` on UTF-16: (start, end) of every line.
fn line_spans(text: &[u16]) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    let mut start = 0;
    let mut i = 0;
    while i < text.len() {
        match text[i] {
            0x0d => {
                spans.push((start, i));
                i += if text.get(i + 1) == Some(&0x0a) { 2 } else { 1 };
                start = i;
            }
            0x0a => {
                spans.push((start, i));
                i += 1;
                start = i;
            }
            _ => i += 1,
        }
    }
    spans.push((start, text.len()));
    spans
}

/// A JS string slice as a Rust string (a lone surrogate half becomes U+FFFD, one unit for one).
fn lossy(units: &[u16]) -> String {
    String::from_utf16_lossy(units)
}

/// `SearchMatch`.
#[derive(Debug, Clone, PartialEq)]
pub struct SearchMatch {
    pub line: usize,
    pub column: usize,
    pub text: String,
    pub preview: String,
    pub match_start: usize,
    pub match_length: usize,
}

impl SearchMatch {
    pub fn to_json(&self) -> Value {
        json!({
            "line": self.line, "column": self.column, "text": self.text, "preview": self.preview,
            "matchStart": self.match_start, "matchLength": self.match_length,
        })
    }
}

/// Every non-empty match of `line`, in order (`regex.exec` from `lastIndex` with the empty-match skip), until `f` answers
/// false; `watch` can end it in the middle of a match.
fn for_each_match(
    regex: &JsRegex,
    line: &[u16],
    watch: Option<&Watch>,
    mut f: impl FnMut(&regress::Match) -> bool,
) -> Result<(), Stopped> {
    let mut last = 0;
    let next = |from: usize| match watch {
        Some(watch) => regex.exec_until(line, from, watch),
        None => Ok(regex.exec(line, from)),
    };
    while let Some(m) = next(last)? {
        if m.start() == m.end() {
            last = regex.after_empty(line, m.end());
            continue;
        }
        last = m.end();
        if !f(&m) {
            break;
        }
    }
    Ok(())
}

/// Adds the matches of one line (none of a line longer than 5000 units); true when `limit` stopped it.
fn search_line(
    line: &[u16],
    number: usize,
    regex: &JsRegex,
    limit: usize,
    watch: Option<&Watch>,
    matches: &mut Vec<SearchMatch>,
) -> Result<bool, Stopped> {
    if line.len() > MAX_LINE_LENGTH {
        return Ok(false);
    }
    let mut truncated = false;
    for_each_match(regex, line, watch, |m| {
        if matches.len() >= limit {
            truncated = true;
            return false;
        }
        let from = m.start().saturating_sub(PREVIEW_BEFORE);
        let to = line.len().min(m.end() + PREVIEW_AFTER);
        let mut preview = String::new();
        if from > 0 {
            preview.push('…');
        }
        preview.push_str(&lossy(&line[from..to]));
        if to < line.len() {
            preview.push('…');
        }
        matches.push(SearchMatch {
            line: number,
            column: m.start(),
            text: lossy(&line[m.range()]),
            preview,
            match_start: m.start() - from + usize::from(from > 0),
            match_length: m.end() - m.start(),
        });
        true
    })?;
    Ok(truncated)
}

/// `searchText(text, regex, limit)`: the matches of every line (lines longer than 5000 units skipped) and whether the
/// limit stopped it.
pub fn search_text(text: &[u16], regex: &JsRegex, limit: usize) -> (Vec<SearchMatch>, bool) {
    let mut matches = Vec::new();
    for (i, (start, end)) in line_spans(text).into_iter().enumerate() {
        if search_line(&text[start..end], i + 1, regex, limit, None, &mut matches) == Ok(true) {
            return (matches, true);
        }
    }
    (matches, false)
}

/// What every match of a plain query contains, looked for in the bytes of a text: only the lines that have it are given to
/// the regular expression, which decides alone what matches.
pub struct Needle {
    /// In lower case when `any_case`.
    bytes: Vec<u8>,
    any_case: bool,
    /// The byte of `bytes` the search goes by: the one seen least often in code.
    anchor: usize,
}

impl Needle {
    /// `None`: every line has to be tried (a regular expression, or a query of other letters than ASCII ones without case).
    pub fn new(options: &SearchOptions) -> Option<Self> {
        if options.regex {
            return None;
        }
        // Without case only the longest ASCII part is used: other letters have more than the two forms of ASCII ones.
        let text = if options.case_sensitive {
            options.query.as_str()
        } else {
            options.query.split(|c: char| !c.is_ascii()).max_by_key(|part| part.len()).unwrap_or("")
        };
        if text.is_empty() {
            return None;
        }
        const COMMON: &[u8] = b"zqxjkvbwyfgmphdculrsinoate ";
        let bytes = if options.case_sensitive { text.as_bytes().to_vec() } else { text.to_ascii_lowercase().into_bytes() };
        let rank = |b: u8| COMMON.iter().position(|&c| c == b).map_or(0, |i| i + 1);
        let anchor = (0..bytes.len()).min_by_key(|&i| rank(bytes[i])).unwrap_or(0);
        Some(Self { bytes, any_case: !options.case_sensitive, anchor })
    }

    /// Without case, `k` and `s` also match the Kelvin sign and the long s, the only letters outside ASCII that fold into
    /// it: a text with one of them is searched line by line.
    fn covers(&self, text: &str) -> bool {
        let has = |b: u8| self.any_case && self.bytes.contains(&b);
        !(has(b'k') && text.contains('\u{212a}') || has(b's') && text.contains('\u{17f}'))
    }

    fn find(&self, text: &[u8]) -> Option<usize> {
        if !self.any_case {
            return memmem::find(text, &self.bytes);
        }
        let byte = self.bytes[self.anchor];
        memchr2_iter(byte, byte.to_ascii_uppercase(), text).find_map(|at| {
            let start = at.checked_sub(self.anchor)?;
            text.get(start..start + self.bytes.len())?.eq_ignore_ascii_case(&self.bytes).then_some(start)
        })
    }
}

/// [`search_text`] of a decoded file: the same answer, without looking at the lines `needle` rules out. [`Stopped`]
/// when nobody needs the rest (`halted`), when the matching takes long and the search is `overdue`, or when a pattern goes
/// round in one place; a text of a few quick lines is finished.
pub fn search_file_text(
    text: &str,
    needle: Option<&Needle>,
    regex: &JsRegex,
    limit: usize,
    halted: &dyn Fn() -> bool,
    overdue: &dyn Fn() -> bool,
) -> Result<(Vec<SearchMatch>, bool), Stopped> {
    let needle = needle.filter(|n| n.covers(text));
    let bytes = text.as_bytes();
    // The end of the line at `start`, and where the next one starts.
    let line_at = |start: usize| match memchr2(b'\r', b'\n', &bytes[start..]) {
        Some(n) => {
            let end = start + n;
            (end, Some(end + if bytes[end] == b'\r' && bytes.get(end + 1) == Some(&b'\n') { 2 } else { 1 }))
        }
        None => (bytes.len(), None),
    };
    let mut matches = Vec::new();
    let mut units: Vec<u16> = Vec::new();
    let (mut start, mut number) = (0, 1);
    let stop = || halted() || overdue();
    let watch = Watch::new(&stop);
    loop {
        if halted() {
            return Err(Stopped);
        }
        let (mut end, mut next) = line_at(start);
        if let Some(n) = needle {
            let Some(hit) = n.find(&bytes[start..]).map(|at| start + at) else { break };
            while let Some(following) = next.filter(|&n| n <= hit) {
                start = following;
                number += 1;
                (end, next) = line_at(start);
            }
        }
        units.clear();
        units.extend(text[start..end].encode_utf16());
        if search_line(&units, number, regex, limit, Some(&watch), &mut matches)? {
            return Ok((matches, true));
        }
        let Some(following) = next else { break };
        start = following;
        number += 1;
    }
    Ok((matches, false))
}

/// `expandReplacement`: `$1`, `$&`, `$<name>` and `$$` of `replacement` for the match `m` of `line`.
pub fn expand_replacement(replacement: &[u16], m: &regress::Match, line: &[u16], out: &mut Vec<u16>) {
    let r = replacement;
    let mut i = 0;
    while i < r.len() {
        if r[i] != u16::from(b'$') || i + 1 >= r.len() {
            out.push(r[i]);
            i += 1;
            continue;
        }
        let next = r[i + 1];
        if next == u16::from(b'$') {
            out.push(next);
            i += 2;
        } else if next == u16::from(b'&') {
            out.extend_from_slice(&line[m.range()]);
            i += 2;
        } else if next == u16::from(b'<')
            && let Some(close) = r[i + 2..].iter().position(|&c| c == u16::from(b'>')).filter(|&n| n > 0)
        {
            let name = String::from_utf16_lossy(&r[i + 2..i + 2 + close]);
            if let Some((_, Some(range))) = m.named_groups().find(|(n, _)| *n == name) {
                out.extend_from_slice(&line[range]);
            }
            i += close + 3;
        } else if (u16::from(b'0')..=u16::from(b'9')).contains(&next) {
            let mut digits = 1;
            if r.get(i + 2).is_some_and(|c| (u16::from(b'0')..=u16::from(b'9')).contains(c)) {
                digits = 2;
            }
            let group = r[i + 1..i + 1 + digits].iter().fold(0usize, |v, &d| v * 10 + usize::from(d - u16::from(b'0')));
            if group >= 1 && group <= m.captures.len() {
                if let Some(range) = m.group(group) {
                    out.extend_from_slice(&line[range]);
                }
            } else {
                out.extend_from_slice(&r[i..i + 1 + digits]);
            }
            i += 1 + digits;
        } else {
            out.push(r[i]);
            i += 1;
        }
    }
}

/// The occurrence a single replacement targets (`only`); a field of the wrong type never matches (`!==`).
#[derive(Debug, Clone, Default)]
pub struct Only {
    pub line: Option<f64>,
    pub column: Option<f64>,
    pub text: Option<String>,
}

/// `replaceInText`: replaces matches line by line, every line ending kept. Answers the new UTF-16 text and the count.
pub fn replace_in_text(
    text: &[u16],
    regex: &JsRegex,
    replacement: &[u16],
    expand: bool,
    only: Option<&Only>,
) -> (Vec<u16>, usize) {
    let mut out = Vec::with_capacity(text.len());
    let mut count = 0;
    let spans = line_spans(text);
    for (i, &(start, end)) in spans.iter().enumerate() {
        let line = &text[start..end];
        let line_number = (i + 1) as f64;
        let skip = line.len() > MAX_LINE_LENGTH || only.is_some_and(|o| o.line != Some(line_number));
        let mut last = 0;
        if !skip {
            let done = for_each_match(regex, line, None, |m| {
                if let Some(o) = only
                    && (o.column != Some(m.start() as f64) || o.text.as_deref() != Some(lossy(&line[m.range()]).as_str()))
                {
                    return true;
                }
                out.extend_from_slice(&line[last..m.start()]);
                if expand {
                    expand_replacement(replacement, m, line, &mut out);
                } else {
                    out.extend_from_slice(replacement);
                }
                last = m.end();
                count += 1;
                true
            });
            debug_assert_eq!(done, Ok(()), "nothing stops a replacement");
        }
        out.extend_from_slice(&line[last..]);
        // The line break that followed (the original one).
        let next = spans.get(i + 1).map_or(text.len(), |s| s.0);
        out.extend_from_slice(&text[end..next]);
    }
    (out, count)
}

/// `String.prototype.trim`'s white space and line terminators.
fn js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'
    )
}

/// One compiled glob of `compileGlobs`.
struct GlobMatcher {
    re: JsRegex,
    whole_path: bool,
}

/// `compileGlobs(spec)`: a glob list (`*.ts, src/**`) as a path predicate; `None` when the list is empty. A pattern without a
/// slash matches file names anywhere.
pub struct Globs(Vec<GlobMatcher>);

pub fn compile_globs(spec: Option<&str>) -> Option<Globs> {
    let mut matchers = Vec::new();
    for part in spec.unwrap_or("").split(',') {
        let pattern = part.trim_matches(js_space).replace('\\', "/");
        if pattern.is_empty() {
            continue;
        }
        let body = if pattern.ends_with('/') { format!("{pattern}**") } else { pattern };
        let mut source = String::from("^");
        let mut chars = body.chars().peekable();
        while let Some(c) = chars.next() {
            match c {
                '*' if chars.peek() == Some(&'*') => {
                    chars.next();
                    source.push_str(".*");
                }
                '*' => source.push_str("[^/]*"),
                '?' => source.push_str("[^/]"),
                // A NUL stood for `**` in 1.1.4's replacement chain, so a typed one means the same.
                '\0' => source.push_str(".*"),
                '.' | '+' | '^' | '$' | '{' | '}' | '(' | ')' | '|' | '[' | ']' | '\\' => {
                    source.push('\\');
                    source.push(c);
                }
                c => source.push(c),
            }
        }
        source.push('$');
        // Every metacharacter is escaped, so the expression always compiles.
        let re = JsRegex::new(&source, true, false).expect("an escaped glob compiles");
        matchers.push(GlobMatcher { re, whole_path: body.contains('/') });
    }
    (!matchers.is_empty()).then_some(Globs(matchers))
}

impl Globs {
    pub fn matches(&self, path: &str) -> bool {
        let path = path.replace('\\', "/");
        let whole: Vec<u16> = path.encode_utf16().collect();
        let name: Vec<u16> = path.rsplit('/').next().unwrap_or(&path).encode_utf16().collect();
        self.0.iter().any(|g| g.re.exec(if g.whole_path { &whole } else { &name }, 0).is_some())
    }
}

/// `readSearchableText`: the decoded text of a small text file (UTF-8, or UTF-16 with its BOM). `None` (binary, unreadable
/// or larger than the preview limit) counts as skipped.
fn read_searchable_text(path: &str) -> Option<String> {
    let mut file = fsx::open_read(path).ok()?;
    let stat = fsx::fstat(&file).ok()?;
    if !stat.is_file || stat.size > PREVIEW_BYTES as u64 {
        return None;
    }
    let data = fsx::read_start(&mut file, stat.size as usize).ok()?;
    let encoding = preview::encoding_of(&data);
    if encoding == encoding_rs::UTF_8 && data.contains(&0) {
        return None;
    }
    preview::decode_fatal(encoding, &data, false).filter(|text| !preview::has_binary_controls(text))
}

fn path_join(directory: &str, name: &str) -> String {
    if directory.is_empty() { name.to_string() } else { format!("{directory}/{name}") }
}

/// The answer of a search a newer one replaced (nobody shows it).
fn cancelled() -> Value {
    json!({ "ok": true, "files": [], "matches": 0, "scanned": 0, "skipped": 0, "truncated": true })
}

/// The files of a project to search, depth first in name order; folders are listed as the walk comes to them.
struct Walk<'a> {
    base: String,
    options: &'a SearchOptions,
    include: Option<Globs>,
    exclude: Option<Globs>,
    /// Folders still to visit, the next one last.
    folders: Vec<String>,
    /// The files left of the folder the walk is in.
    files: std::vec::IntoIter<String>,
}

impl Walk<'_> {
    fn next(&mut self, aborted: &dyn Fn() -> bool) -> Option<String> {
        loop {
            if aborted() {
                return None;
            }
            if let Some(file) = self.files.next() {
                return Some(file);
            }
            let directory = self.folders.pop()?;
            let Ok(mut items) = fsx::readdir(&jspath::resolve(F, &[&self.base, &directory])) else { continue };
            items.sort_by(|a, b| compare_names(&a.name, &b.name));
            let mut folders = Vec::new();
            let mut files = Vec::new();
            for item in items {
                let path = path_join(&directory, &item.name);
                if item.kind == DirentKind::Dir {
                    let ignored = !self.options.include_ignored && IGNORED_FOLDERS.contains(&item.name.as_str());
                    if !ignored && !self.exclude.as_ref().is_some_and(|g| g.matches(&format!("{path}/"))) {
                        folders.push(path);
                    }
                } else if item.kind == DirentKind::File
                    && self.include.as_ref().is_none_or(|g| g.matches(&path))
                    && !self.exclude.as_ref().is_some_and(|g| g.matches(&path))
                {
                    files.push(path);
                }
            }
            // Depth first in name order: in reverse, so the first folder is searched first.
            self.folders.extend(folders.into_iter().rev());
            self.files = files.into_iter();
        }
    }
}

/// How many threads search: half of the PC's at most, the rest is for the terminals and the agents in them.
fn workers() -> usize {
    let cores = std::thread::available_parallelism().map_or(4, |n| n.get());
    (cores / 2).clamp(2, MAX_WORKERS)
}

/// What a worker says about a file: its matches (more than the limit leaves room for, maybe) or `None`, skipped.
type FileResult = std::thread::Result<Option<Vec<SearchMatch>>>;

/// `searchProject(root, options, now, signal)`: every small text file of the project, depth first in name order; links are
/// never followed. `now` is the clock in ms; `cancel` stops a search that a newer one replaced. A file that is still being
/// matched when the time is up is skipped.
pub fn search_project(root: &str, options: &Value, now: &dyn Fn() -> f64, cancel: Option<&AtomicBool>) -> Result<Value, Thrown> {
    let options = SearchOptions::from_json(options)?;
    let regex = match build_pattern(&options) {
        Ok(r) => r,
        Err(Some(error)) => return Ok(json!({ "ok": false, "error": format!("{INVALID_REGEX}{error}") })),
        Err(None) => return Ok(json!({ "ok": true, "files": [], "matches": 0, "scanned": 0, "skipped": 0, "truncated": false })),
    };
    let needle = Needle::new(&options);
    let aborted = || cancel.is_some_and(|c| c.load(Ordering::SeqCst));
    let mut walk = Walk {
        base: jspath::resolve(F, &[root]),
        options: &options,
        include: compile_globs(options.include.as_deref()),
        exclude: compile_globs(options.exclude.as_deref()),
        folders: vec![String::new()],
        files: Vec::new().into_iter(),
    };
    let mut files: Vec<(String, Vec<SearchMatch>)> = Vec::new();
    let (mut scanned, mut skipped, mut truncated) = (0usize, 0usize, false);
    // The matches taken so far: a worker looks for no more than what is left (or was, a moment ago) of the limit.
    let matches = AtomicUsize::new(0);
    // The answer is complete: files started ahead are not needed any more.
    let complete = AtomicBool::new(false);
    // The time is up while a file is still being matched, and whether a file was given up.
    let (overdue, given_up) = (AtomicBool::new(false), AtomicBool::new(false));
    let started = now();

    let workers = workers();
    let (job_tx, job_rx) = mpsc::channel::<(usize, String)>();
    let job_rx = Mutex::new(job_rx);
    let (done_tx, done_rx) = mpsc::channel::<(usize, FileResult)>();
    let failed = std::thread::scope(|scope| {
        for _ in 0..workers {
            let tx = done_tx.clone();
            let (rx, matches, complete, aborted, regex, needle) =
                (&job_rx, &matches, &complete, &aborted, &regex, needle.as_ref());
            let (overdue, given_up) = (&overdue, &given_up);
            scope.spawn(move || {
                let halted = || complete.load(Ordering::Relaxed) || aborted();
                loop {
                    let job = rx.lock().expect("the job queue").recv();
                    let Ok((index, path)) = job else { break };
                    // A panic is handed over: the walk would wait for this file forever.
                    let result = catch_unwind(AssertUnwindSafe(|| {
                        if halted() {
                            return None;
                        }
                        let text = read_searchable_text(&path)?;
                        let left = MAX_MATCHES.saturating_sub(matches.load(Ordering::Relaxed));
                        let began = Instant::now();
                        let late = || overdue.load(Ordering::Relaxed) && began.elapsed() > QUICK;
                        let found = search_file_text(&text, needle, regex, left, &halted, &late);
                        if found.is_err() {
                            given_up.store(true, Ordering::Relaxed);
                        }
                        found.ok().map(|(matches, _)| matches)
                    }));
                    if tx.send((index, result)).is_err() {
                        break;
                    }
                }
            });
        }
        drop(done_tx);
        // Files started and not taken yet, in name order, with what is known about them.
        let mut ahead: VecDeque<(String, Option<FileResult>)> = VecDeque::new();
        let mut queued = 0;
        let mut walked = false;
        let failed = loop {
            // The budget is checked before each file is started, in name order.
            while !walked && ahead.len() < workers * AHEAD {
                let Some(file) = walk.next(&aborted) else {
                    walked = true;
                    break;
                };
                if queued >= MAX_FILES || now() - started > TIME_BUDGET_MS {
                    truncated = true;
                    walked = true;
                    break;
                }
                job_tx.send((queued, jspath::resolve(F, &[&walk.base, &file]))).expect("the workers run");
                ahead.push_back((file, None));
                queued += 1;
            }
            if aborted() {
                break None;
            }
            // Results are taken in name order, so the limits cut at the same place whichever file is done first.
            let Some((file, result)) = ahead.pop_front() else { break None };
            let Some(result) = result else {
                ahead.push_front((file, None));
                let (index, result) = match done_rx.recv_timeout(STUCK) {
                    Ok(done) => done,
                    Err(RecvTimeoutError::Timeout) => {
                        if now() - started > TIME_BUDGET_MS {
                            overdue.store(true, Ordering::Relaxed);
                        }
                        continue;
                    }
                    Err(RecvTimeoutError::Disconnected) => unreachable!("the workers answer"),
                };
                ahead[index - scanned].1 = Some(result);
                continue;
            };
            let found = match result {
                Ok(found) => found,
                Err(panic) => break Some(panic),
            };
            scanned += 1;
            let Some(mut found) = found else {
                skipped += 1;
                continue;
            };
            let before = matches.load(Ordering::Relaxed);
            found.truncate(MAX_MATCHES - before);
            if !found.is_empty() {
                matches.store(before + found.len(), Ordering::Relaxed);
                files.push((file, found));
            }
            if matches.load(Ordering::Relaxed) >= MAX_MATCHES {
                truncated = true;
                break None;
            }
        };
        complete.store(true, Ordering::Relaxed);
        drop(job_tx);
        failed
    });
    if let Some(panic) = failed {
        resume_unwind(panic);
    }
    if aborted() {
        return Ok(cancelled());
    }
    let truncated = truncated || given_up.into_inner();
    let matches = matches.into_inner();
    files.sort_by(|a, b| compare_names(&a.0, &b.0));
    let files: Vec<Value> = files
        .into_iter()
        .map(|(path, found)| json!({ "path": path, "matches": found.iter().map(SearchMatch::to_json).collect::<Vec<_>>() }))
        .collect();
    Ok(json!({ "ok": true, "files": files, "matches": matches, "scanned": scanned, "skipped": skipped, "truncated": truncated }))
}

/// `replaceInProject(root, request)`: replaces in one match, one file or every matching file. Every file is read fresh and
/// written back through the editor's writer only if it did not change in between (line endings and BOM kept).
pub fn replace_in_project(root: &str, request: &Value) -> Result<Value, Thrown> {
    let Some(request) = request.as_object() else {
        return Err(Thrown("Cannot destructure the request".into()));
    };
    let field = |k: &str| request.get(k).unwrap_or(&Value::Null);
    let options_value = field("options");
    let scope = field("scope");
    let Some(replacement) = field("replacement").as_str() else {
        return Ok(json!({ "ok": false, "error": "Nieprawidłowy tekst zamiany." }));
    };
    let options = SearchOptions::from_json(options_value)?;
    let regex = match build_pattern(&options) {
        Ok(r) => r,
        Err(error) => {
            let error = error.map_or_else(|| "Wpisz, czego szukać.".to_string(), |e| format!("{INVALID_REGEX}{e}"));
            return Ok(json!({ "ok": false, "error": error }));
        }
    };
    // `scope.kind` threw for null / undefined only; any other non-object has no fields (`kind` and `path` undefined).
    if scope.is_null() {
        return Err(Thrown("Cannot read properties of undefined (reading 'kind')".into()));
    }
    let empty = Map::new();
    let scope = scope.as_object().unwrap_or(&empty);
    let kind = scope.get("kind").and_then(Value::as_str);
    let paths: Vec<Value> = if kind == Some("all") {
        let found = search_project(root, options_value, &clock(), None)?;
        if found["ok"] != Value::Bool(true) {
            return Ok(found);
        }
        found["files"].as_array().map(|f| f.iter().map(|file| file["path"].clone()).collect()).unwrap_or_default()
    } else {
        vec![scope.get("path").cloned().unwrap_or(Value::Null)]
    };
    let only = (kind == Some("match")).then(|| Only {
        line: scope.get("line").and_then(Value::as_f64),
        column: scope.get("column").and_then(Value::as_f64),
        text: scope.get("text").and_then(Value::as_str).map(str::to_string),
    });
    let replacement: Vec<u16> = replacement.encode_utf16().collect();
    let mut results = Vec::new();
    let mut replaced = 0;
    for path_value in paths {
        let path = path_value.as_str();
        let read = project::read_project_file(root, path, PREVIEW_BYTES);
        let text = match read {
            Preview::Text { text, truncated: false, .. } => text,
            Preview::Error { message } => {
                results.push(json!({ "path": path_value, "replaced": 0, "error": message }));
                continue;
            }
            _ => {
                results.push(
                    json!({ "path": path_value, "replaced": 0, "error": "Plik jest binarny albo zbyt duży do bezpiecznej zamiany." }),
                );
                continue;
            }
        };
        let units: Vec<u16> = text.encode_utf16().collect();
        let (edited, count) = replace_in_text(&units, &regex, &replacement, options.regex, only.as_ref());
        if count == 0 {
            let mut row = Map::new();
            row.insert("path".into(), path_value.clone());
            row.insert("replaced".into(), json!(0));
            if only.is_some() {
                row.insert("error".into(), json!("Plik zmienił się od wyszukiwania. Wyszukaj ponownie."));
            }
            results.push(Value::Object(row));
            continue;
        }
        // A replacement may leave half a surrogate pair (a `.` without `u`): the writer refuses such a text like 1.1.4.
        let (new_text, ill_formed) = match String::from_utf16(&edited) {
            Ok(s) => (s, false),
            Err(_) => (String::from_utf16_lossy(&edited), true),
        };
        let written =
            save::write_text(&|| project::project_file_path(root, path, None), Some(&new_text), ill_formed, Some(&text));
        match written {
            SaveResult::Ok => {
                results.push(json!({ "path": path_value, "replaced": count }));
                replaced += count;
            }
            other => {
                let error = other.to_json()["error"].clone();
                results.push(json!({ "path": path_value, "replaced": 0, "error": error }));
            }
        }
    }
    Ok(json!({ "ok": true, "replaced": replaced, "files": results }))
}

/// The clock of [`search_project`] in ms (1.1.4: `Date.now`; a monotonic clock, so a wall clock change never cuts a search).
pub fn clock() -> impl Fn() -> f64 {
    let origin = std::time::Instant::now();
    move || origin.elapsed().as_secs_f64() * 1000.0
}
