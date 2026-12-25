//! The two text helpers of src/shared/git.ts the runner needs for its error messages: `redactSecrets` and `trimGitText`
//! (the rest of shared/git.ts is G2). JavaScript semantics are kept: `\s` / `trim()` use the ECMAScript white space set (not
//! Unicode White_Space: U+FEFF is in, U+0085 is out), `/i` folds ASCII letters only (non-unicode regexes), `\b` is the ASCII
//! word boundary, and lengths and cuts count UTF-16 units. Checked against test/golden/git-text.jsonl.

use std::sync::LazyLock;

use regex::Regex;

/// ECMAScript `\s` (WhiteSpace + LineTerminator) as a regex class body.
pub(crate) const JS_SPACE: &str =
    r"\t\n\x0B\x0C\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}";

/// Is `c` in ECMAScript's `\s` (what String.prototype.trim removes)?
pub fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}'
    )
}

/// `String.prototype.trim`.
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_space)
}

/// An ASCII word matched case-insensitively the way a non-unicode JS `/i` regex does (ASCII letters only).
fn ascii_ci(word: &str) -> String {
    word.chars()
        .map(|c| {
            if c.is_ascii_alphabetic() {
                format!("[{}{}]", c.to_ascii_lowercase(), c.to_ascii_uppercase())
            } else {
                c.to_string()
            }
        })
        .collect()
}

static URL_USER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(&format!(r"([a-zA-Z][a-zA-Z0-9+.\-]*://)[^{JS_SPACE}/@]+@")).expect("url regex"));
static AUTH_HEADER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"({}:[{JS_SPACE}]*(?:{}|{}|{})[{JS_SPACE}]+)[^{JS_SPACE}]+",
        ascii_ci("authorization"),
        ascii_ci("basic"),
        ascii_ci("bearer"),
        ascii_ci("token")
    ))
    .expect("auth regex")
});
static TOKENS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?-u:\b)(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_\-]{16,})(?-u:\b)")
        .expect("token regex")
});
static ANSI: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\x1b\[[0-9;?]*[ -/]*[@-~]").expect("ansi regex"));
/// A line of progress of git, git-lfs or a server ("Updating files: 90% (2208/2453)", "remote: Counting objects: 5, done.").
/// The words before the colon are translated by git, so only the shape counts.
static PROGRESS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:remote: *)?(?:[^:%]+: +[0-9]{1,3}% \([0-9]+/[0-9]+\)(?:,.*)?|[^:%]+: +[0-9]+, [^ ,:]+\.|Total [0-9]+ \(delta [0-9]+\), reused .*)$")
        .expect("progress regex")
});
/// A line that names what went wrong (git does not translate these words; "!" marks a refused ref of a push or a fetch).
static REASON: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[ \t]*(?:! \[|(?:remote: *)?(?i-u:error|fatal):)").expect("reason regex"));
static BLANK_RUNS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\n{3,}").expect("blank regex"));

/// `redactSecrets`: credentials in URLs, Authorization headers and GitHub / GitLab tokens become `***`.
pub fn redact_secrets(value: &str) -> String {
    let a = URL_USER.replace_all(value, "${1}***@");
    let b = AUTH_HEADER.replace_all(&a, "${1}***");
    TOKENS.replace_all(&b, "***").into_owned()
}

fn starts_with_hint(line: &str) -> bool {
    line.len() >= 5 && line.as_bytes()[..5].eq_ignore_ascii_case(b"hint:")
}

/// `withoutProgress`: the one place that takes the progress out of git's output. A line that was drawn over itself with
/// carriage returns keeps what it showed last, and a line of progress goes away (no ANSI expected in `value`).
pub fn without_progress(value: &str) -> String {
    let is_progress = |part: &str| PROGRESS.is_match(part.trim_matches(' '));
    let mut lines: Vec<String> = Vec::new();
    for line in value.split('\n') {
        let parts: Vec<&str> = line.split('\r').collect();
        let kept: Vec<&str> = parts.iter().copied().filter(|part| !is_progress(part)).collect();
        match kept.iter().rev().find(|part| !js_trim(part).is_empty()) {
            Some(last) => lines.push((*last).to_string()),
            None if kept.len() == parts.len() => lines.push(kept.concat()),
            None => {}
        }
    }
    lines.join("\n")
}

/// `trimGitText(value, max = 600)`: what the user sees of git's output. No credentials, no ANSI, no progress, no `hint:` lines (unless they
/// are all there is), collapsed blank lines, the tail when it is long (`…` + the last `max` UTF-16 units, trimmed at the start).
pub fn trim_git_text(value: &str, max: usize) -> String {
    let redacted = redact_secrets(value);
    let clean = without_progress(&ANSI.replace_all(&redacted, ""));
    let without_hints: Vec<&str> = clean.split('\n').filter(|line| !starts_with_hint(line)).collect();
    let without_hints = without_hints.join("\n");
    let chosen = if js_trim(&without_hints).is_empty() { &clean } else { &without_hints };
    let collapsed = BLANK_RUNS.replace_all(chosen, "\n\n");
    tail_of(js_trim(&collapsed), max)
}

/// The text, or `…` and its last `max` UTF-16 units.
fn tail_of(text: &str, max: usize) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    if units.len() <= max {
        return text.to_string();
    }
    let tail = String::from_utf16_lossy(&units[units.len() - max..]);
    format!("…{}", tail.trim_start_matches(is_js_space))
}

/// The end of a long text after `…`: whole lines, unless the line that is cut is most of it.
fn last_lines(text: &str, max: usize) -> String {
    let tail = tail_of(text, max);
    match tail.split_once('\n') {
        Some((_, lines)) if tail != text && lines.encode_utf16().count() >= max / 2 => format!("…\n{lines}"),
        _ => tail,
    }
}

/// How much of a failed run is kept, and how much of the line with the reason. Git ends one message of its own at 4 KB, so all
/// of it fits with what stands around it.
const ERROR_UNITS: usize = 8000;
const REASON_CHARS: usize = 300;

/// The error of a failed run: like [`trim_git_text`], but a long one never loses the first line that says what is wrong. Git
/// names the reason first and lists the files after it, so the tail alone would be a list of files.
pub fn git_error_text(value: &str) -> String {
    let text = trim_git_text(value, usize::MAX);
    let tail = last_lines(&text, ERROR_UNITS);
    let Some(reason) = text.split('\n').find(|line| REASON.is_match(line)) else { return tail };
    if tail == text || tail.split('\n').skip(1).any(|line| line == reason) {
        return tail;
    }
    let mut head: String = js_trim(reason).chars().take(REASON_CHARS).collect();
    if head.len() < js_trim(reason).len() {
        head.push('…');
    }
    let rest = last_lines(&text, ERROR_UNITS.saturating_sub(head.encode_utf16().count()));
    format!("{head}\n{rest}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_urls_headers_and_tokens() {
        assert_eq!(redact_secrets("fatal: https://user:s3cr3t@host/x.git"), "fatal: https://***@host/x.git");
        assert_eq!(redact_secrets("Authorization: Bearer abc.def"), "Authorization: Bearer ***");
        assert_eq!(redact_secrets("AUTHORIZATION:basic   Zm9v"), "AUTHORIZATION:basic   ***");
        assert_eq!(redact_secrets("x ghp_0123456789abcdefghijABCD y"), "x *** y");
        // the ASCII word boundary of a non-unicode JS regex: a Polish letter is not a word character
        assert_eq!(redact_secrets("żghp_0123456789abcdefghijABCD"), "ż***");
        assert_eq!(redact_secrets("aghp_0123456789abcdefghijABCD"), "aghp_0123456789abcdefghijABCD");
    }

    #[test]
    fn progress_never_reaches_the_user() {
        let pull =
            "Updating files:  90% (2208/2453)\rUpdating files:  91% (2233/2453)\rUpdating files: 100% (2453/2453), done.\n";
        assert_eq!(git_error_text(pull), "");
        assert_eq!(
            git_error_text(&format!("{pull}error: unable to create file a: Filename too long\n")),
            "error: unable to create file a: Filename too long"
        );
        // an error printed over a progress that had not ended
        assert_eq!(
            git_error_text("Aktualizowanie plików:  40% (4/10)\rerror: disk full\nfatal: x"),
            "error: disk full\nfatal: x"
        );
        let remote = "Cloning into '.'...\nremote: Enumerating objects: 15, done.\x1b[K\nremote: Counting objects:  50% (1/2)\x1b[K\rremote: Counting objects: 100% (2/2), done.\x1b[K\nremote: Total 15 (delta 1), reused 9 (delta 0), pack-reused 0\nReceiving objects:  40% (6/15), 1.20 MiB | 2.00 MiB/s\rfatal: early EOF\n";
        assert_eq!(git_error_text(remote), "Cloning into '.'...\nfatal: early EOF");
        // the last state of a line that redrew itself, and lines that only look a little like progress
        assert_eq!(git_error_text("- lint\r\\ lint\rlint: failed   \r\n"), "lint: failed");
        for kept in ["coverage: 80% (8/10) is too low", "errors: 5", "fatal: 100%", "a.txt: 3, b.txt: 4"] {
            assert_eq!(git_error_text(kept), kept);
        }
    }

    #[test]
    fn a_long_error_keeps_the_line_that_says_what_is_wrong() {
        // git 2.51: a pull over untracked files
        let list = |count: usize| (0..count).map(|i| format!("\tnew-file-number-{i:03}.txt\n")).collect::<String>();
        let files = list(400);
        let reason = "error: The following untracked working tree files would be overwritten by merge:";
        let end = "Please move or remove them before you merge.\nAborting";
        let from = "From D:/lab/b\n   61ab924..ebeae8b  main       -> origin/main\n";
        // Git's longest list of files (4 KB) comes whole, with all that stands around it.
        let common = format!("{from}{reason}\n{}{end}", list(170));
        assert_eq!(git_error_text(&common), common);
        let out = git_error_text(&format!("{from}{reason}\n{files}{end}\n"));
        assert!(out.starts_with(&format!("{reason}\n…\n\tnew-file-number-")), "{out}");
        assert!(out.ends_with(&format!("\tnew-file-number-399.txt\n{end}")), "{out}");
        assert!(out.encode_utf16().count() <= 8003, "{out}");
        // a short one stays whole, and a reason the tail has is not said twice
        assert_eq!(git_error_text(&format!("{reason}\n\ta\n{end}\n")), format!("{reason}\n\ta\n{end}"));
        let late = git_error_text(&format!("{files}error: hook failed\n"));
        assert_eq!((late.starts_with("…\n\tnew-file-number-"), late.matches("hook failed").count()), (true, 1), "{late}");
        assert!(git_error_text(&files).starts_with("…\n\tnew-file-number-"));
        // the refused ref of a push, a server's own words, and a reason that is one very long line
        for line in [
            " ! [rejected]        main -> main (fetch first)",
            "remote: error: GH006: Protected branch update failed",
            "ERROR: no access",
        ] {
            assert!(git_error_text(&format!("{line}\n{files}{end}")).starts_with(line.trim()), "{line}");
        }
        // a hook that prints one very long line before its last one
        let hook = "husky - pre-commit hook exited with code 1";
        let report = git_error_text(&format!("{}END-OF-REPORT\n{hook}", "x".repeat(9000)));
        assert!(report.starts_with("…x") && report.ends_with(&format!("xEND-OF-REPORT\n{hook}")), "{report}");
        assert_eq!(report.encode_utf16().count(), 8001);
        let wide = git_error_text(&format!("fatal: {}end", "x".repeat(9000)));
        assert!(wide.starts_with("fatal: x") && wide.ends_with("xend") && wide.encode_utf16().count() <= 8005, "{wide}");
    }

    #[test]
    fn trims_like_the_reference() {
        assert_eq!(git_error_text("hint: a\nhint: b"), "hint: a\nhint: b");
        assert_eq!(git_error_text("error: x\r\nhint: y\n\n\n\nfatal: z\n"), "error: x\n\nfatal: z");
        assert_eq!(git_error_text("\x1b[31mred\x1b[0m"), "red");
        let long = format!("{}end", "a".repeat(8100));
        let out = git_error_text(&long);
        assert!(out.starts_with('…'));
        assert_eq!(out.encode_utf16().count(), 8001);
    }
}
