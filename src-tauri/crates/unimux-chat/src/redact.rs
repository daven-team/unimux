//! Secrets become `***`: in what somebody wrote or a program said only what surely is one ([`redact`]), in one-line labels,
//! commands and diagnostics also the value of every name that sounds like a secret ([`mask`]).
use std::sync::LazyLock;

use regex::{Captures, Regex};
use unimux_core::secrets::{has_key_start, is_p_option, is_secret_name, is_switch};

/// What a redacted value becomes.
pub const MASK: &str = "***";

/// `text` with every non-empty value of `secrets` (longest first) and every value after `Bearer ` or `token=` (ASCII case
/// ignored, so `access_token=` too) replaced by `***`, with logins in addresses, the values of `-u`, `--password` and
/// `--password=`, and keys known by their beginning. A value ends at whitespace, a quote, `,`, `&` or `;`. The rest of a message
/// stays as it was written: it may be code, and `key: id` in it is no secret.
pub fn redact(text: &str, secrets: &[String]) -> String {
    let mut values: Vec<&str> = secrets.iter().map(String::as_str).filter(|s| !s.is_empty()).collect();
    values.sort_by_key(|s| std::cmp::Reverse(s.len()));
    values.dedup();
    let mut out = text.to_string();
    for value in values {
        if out.contains(value) {
            out = out.replace(value, MASK);
        }
    }
    let out = mask_after(&out, "bearer ");
    mask_named(&mask_known(&mask_after(&out, "token="), false), false)
}

/// A value in quotes, also without the closing one, or a word of a command.
const VALUE: &str = r#"("[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s"'`;|&]+)"#;

fn regex(pattern: &str) -> Regex {
    Regex::new(&pattern.replace("VALUE", VALUE)).expect("a valid pattern")
}

/// An option with its value, in a message and in a command. In a message the line ends both.
fn option(pattern: &str) -> [Regex; 2] {
    [r"[^\S\r\n]+", r"\s+"].map(|space| regex(&pattern.replace("SPACE", space)))
}

/// `text` with the value masked after every option of `pattern` where `is_secret` says so. The first group of `pattern` is what
/// stands before the option, its last two are the space and the value. What is no secret is read again: it may be an option
/// itself, or have one in its quotes.
fn mask_options(text: &str, pattern: &Regex, is_secret: impl Fn(&Captures, &str) -> bool) -> String {
    let (mut out, mut from, mut at) = (String::with_capacity(text.len()), 0, 0);
    while let Some(found) = pattern.captures_at(text, at) {
        let group = |back: usize| found.get(found.len() - back).expect("a group of the pattern");
        let (space, value) = (group(2), group(1));
        if is_secret(&found, &text[..found.get(1).expect("the start").end()]) {
            out.push_str(&text[from..value.start()]);
            out.push_str(&quoted(value.as_str()));
            (from, at) = (value.end(), value.end());
        } else {
            at = space.start();
        }
    }
    out + &text[from..]
}

static ADDRESS: LazyLock<Regex> = LazyLock::new(|| regex(r#"://(?:[^\s"'/?#]*|[^\s"'/@:]*:([^\s"'@]*))@"#));
static LOGIN: LazyLock<[Regex; 2]> =
    LazyLock::new(|| option(r#"(^|[\s"'`(])(-u|-U|--user|--userpwd|--proxy-user)(SPACE|=|)VALUE"#));
static PASSWORD: LazyLock<[Regex; 2]> = LazyLock::new(|| option(r#"(^|[\s"'`(])-p(SPACE|=|)VALUE"#));
static OPTION: LazyLock<[Regex; 2]> = LazyLock::new(|| option(r#"(^|[\s"'`(])(--?)([A-Za-z][A-Za-z0-9_.-]*)(SPACE)VALUE"#));
/// The sign tells an assignment from `==`, `=>` and `::`. A value stands in the line of its name.
static NAME: LazyLock<Regex> = LazyLock::new(|| regex(r#"([A-Za-z0-9_.-]+)\\?["']?[^\S\r\n]*([=:][=:>]*)[^\S\r\n]*\\?"#));
static NAMED_VALUE: LazyLock<Regex> = LazyLock::new(|| {
    regex(r#"(?i)^((?:(?:bearer|basic|token|apikey) )?)(\$\{[^}]*\}?|"[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s"'`,;&#(){}\[\]]+)"#)
});
static WORD: LazyLock<Regex> = LazyLock::new(|| regex(r"[A-Za-z0-9_.~+-]+=*"));
static REFERENCE: LazyLock<Regex> = LazyLock::new(|| regex(r"^(?:\$\{[^}]*\}?|\$(?:env:)?[A-Za-z0-9_]+|%[A-Za-z0-9_]+%)$"));

/// Values that say how, not what.
const PLAIN_VALUES: [&str; 8] = ["true", "false", "none", "null", "oauth", "basic", "bearer", "env"];
/// Commands whose `-p` is a password. The nearest known command before the option decides.
const LOGIN_COMMANDS: [&str; 5] = ["login", "sshpass", "mongo", "mongosh", "mongodump"];
/// The same, but the password stands right behind the `-p`: a word after a space is something else.
const GLUED_COMMANDS: [&str; 4] = ["mysql", "mysqldump", "mysqladmin", "mariadb"];
/// Words that go on with a sentence after the name of an option (`--password is gone`), in the languages of the app. Any other
/// word may be a password. `src/shared/secretMask.ts` has the same.
const SENTENCE_WORDS: &str = "\
    a al als an and ao aos are as au auch auf aus aux avant avec bei bis but by can cannot ce como con czy da das de del \
    dem den der des did die do doch does dos du durch e ein eine einen el elle em en entfällt est esta este está et foi \
    for from fue für gibt goes gone has hat have i ich if il im in instead into is ist it its jak jako jest jeśli już já \
    kann können la las le les lo los lub ma mais mają mit może można musi muss must na ne nem nicht nie no non not now nur \
    não o od oder ohne on once only or oraz ou para pas pero peut po pod podaj podaje pode por pour przed przez przy puede \
    que qui sans se sem ser sera será sich sie sin sind sirve się soll sollte son sont steht sur só są służy tak takes te \
    that the then this to tylko um uma un una und une usado uses using usunięto użyj von vor w was wenn were when where \
    which will wird with without works wurde wymaga y z za zawsze ze został została zostało zu zum zur à é és";
/// Commands whose `-p` is something else.
const OTHER_COMMANDS: [&str; 41] = [
    "bun",
    "bunx",
    "cargo",
    "claude",
    "codex",
    "compose",
    "cp",
    "docker",
    "gemini",
    "git",
    "grep",
    "install",
    "jest",
    "ls",
    "mkdir",
    "nc",
    "node",
    "npm",
    "npx",
    "opencode",
    "patch",
    "perl",
    "pi",
    "playwright",
    "pnpm",
    "pnpx",
    "podman",
    "ps",
    "pytest",
    "read",
    "rsync",
    "scp",
    "sed",
    "ssh",
    "tar",
    "tsc",
    "unzip",
    "uv",
    "uvx",
    "vitest",
    "yarn",
];

/// `text` with everything that looks like a secret replaced by `***`: values with a secret name, logins in addresses, the
/// values of `-u`, `--user`, `-p` and `--password`, and keys known by their beginning. Mask before a text is cut: half a key
/// has lost what tells it. `maskSecrets` of `src/shared/secretMask.ts` does the same (`test/fixtures/secret-masking.json`).
pub fn mask(text: &str) -> String {
    mask_keys(&mask_named(&mask_known(text, true), true))
}

/// Logins in addresses and in options, and keys known by their beginning. Unless `is_command`, `text` is prose or code: `-p` is
/// a password only behind a command that takes one.
fn mask_known(text: &str, is_command: bool) -> String {
    let at = usize::from(is_command);
    let text = ADDRESS.replace_all(text, |c: &Captures| {
        // `localhost:3000/@vite` has a port and no login.
        let is_port = c.get(1).is_some_and(|rest| {
            let digits = rest.as_str().trim_start_matches(|c: char| c.is_ascii_digit());
            digits.starts_with('/') && digits.len() < rest.len()
        });
        if is_port || c[0].len() == "://@".len() { c[0].to_string() } else { format!("://{MASK}@") }
    });
    let text = mask_options(&text, &LOGIN[at], |c, _| {
        let value = &c[4];
        let is_login = value.contains(':') && !value.contains("://") && !is_path(value) && !is_number(value);
        // `-url=...` is another option, and only the short one stands without a space.
        let is_other = c[3].is_empty() && (!c[2].eq("-u") || value.split(':').next().is_some_and(|name| name.contains('=')));
        is_login && !is_other && !is_placeholder(value) && (is_command || !is_word(value))
    });
    let text = mask_options(&text, &PASSWORD[at], |c, before| {
        let (is_glued, value) = (c[2].is_empty(), &c[3]);
        if value.starts_with('-') || is_reference(value) || is_placeholder(value) {
            return false;
        }
        match nearest_command(before) {
            Some(Takes::Password) => true,
            Some(Takes::GluedPassword) => is_glued || is_command || !is_word(value),
            Some(Takes::Other) => false,
            None => {
                let is_other = is_glued && is_p_option(&format!("-p{value}"));
                is_command && !is_other && !is_path(value) && !is_number(value) && !is_sentence(before, value)
            }
        }
    });
    let text = mask_options(&text, &OPTION[at], |c, before| {
        let (name, value) = (&c[3], &c[5]);
        let is_other = is_switch(name) || value.starts_with('-') || is_plain(name, value) || is_placeholder(value);
        is_secret_name(name) && !is_other && !is_sentence(before, value)
    });
    mask_keys(&text)
}

fn mask_keys(text: &str) -> String {
    let is_key = |word: &str| has_key_start(word.trim_start_matches('-'));
    WORD.replace_all(text, |c: &Captures| if is_key(&c[0]) { MASK.to_string() } else { c[0].to_string() }).into_owned()
}

/// `name=value`, `name: value`, `"name":"value"`, `?name=value&`. What follows a name that is no secret may be such a name again.
/// Unless `is_command` only `--name=value` counts, which is hardly ever prose.
fn mask_named(text: &str, is_command: bool) -> String {
    let (mut out, mut from) = (String::with_capacity(text.len()), 0);
    for head in NAME.captures_iter(text) {
        let (all, name) = (head.get(0).expect("the whole match"), head[1].trim_start_matches('-'));
        if all.start() < from || !matches!(&head[2], "=" | ":" | ":=") || !is_secret_name(name) {
            continue;
        }
        if !is_command && !(all.as_str().starts_with('-') && &head[2] == "=" && !all.as_str().contains(char::is_whitespace)) {
            continue;
        }
        let Some(tail) = NAMED_VALUE.captures(&text[all.end()..]) else { continue };
        if !is_command && is_placeholder(&tail[2]) {
            continue;
        }
        if is_plain(name, &tail[2]) || all.as_str().contains(':') && is_path(&tail[2]) {
            continue;
        }
        out.push_str(&text[from..all.end()]);
        out.push_str(&tail[1]);
        out.push_str(&quoted(&tail[2]));
        from = all.end() + tail[0].len();
    }
    out + &text[from..]
}

/// The mask in the quotes of `value`.
fn quoted(value: &str) -> String {
    let Some(quote) = value.chars().next().filter(|c| matches!(c, '"' | '\'')) else { return MASK.to_string() };
    let inside = &value[1..];
    // In a text in a text the closing quote has a backslash before it.
    let end = inside.strip_suffix(quote).map_or("", |inside| if inside.ends_with('\\') { "\\" } else { "" });
    let close = if inside.ends_with(quote) { quote.to_string() } else { String::new() };
    format!("{quote}{MASK}{end}{close}")
}

fn unquoted(value: &str) -> &str {
    value.trim_matches(|c| matches!(c, '"' | '\'' | '\\'))
}

/// Whether `value` tells nothing: no letter or digit, a word that says how, a reference, or the number or the name of an error
/// (`code: 1`, `code: ENOENT`).
fn is_plain(name: &str, value: &str) -> bool {
    let word = unquoted(value);
    let is_error = |b: u8| b.is_ascii_uppercase() || b == b'_';
    let is_exit_code =
        name.eq_ignore_ascii_case("code") && (word.bytes().all(|b| b.is_ascii_digit()) || word.bytes().all(is_error));
    !word.chars().any(char::is_alphanumeric)
        || word == MASK
        || is_exit_code
        || PLAIN_VALUES.contains(&word.to_ascii_lowercase().as_str())
        || is_reference(value)
}

/// Letters, of which only the first may be a capital.
fn is_word(value: &str) -> bool {
    let word = value.trim_start_matches(['<', '[', '(']).trim_end_matches(['.', ',', ':', '?', '!', '>', ']', ')']);
    word.chars().enumerate().all(|(i, c)| c.is_alphabetic() && (i == 0 || !c.is_uppercase()))
}

/// Whether `value` surely goes on with a sentence that names an option: one of the words that do, and `before` is neither in a
/// code span nor a command. In doubt it is a password: a hidden word costs less than a shown one.
fn is_sentence(before: &str, value: &str) -> bool {
    let word = value.trim_end_matches(['.', ',', ':', '?', '!']).to_lowercase();
    SENTENCE_WORDS.split(' ').any(|known| known == word)
        && before.matches('`').count().is_multiple_of(2)
        && nearest_command(before).is_none()
}

/// What a help text writes for a value: `<key>`, `[KEY]`, `(optional)`, `(default: ...`, `...`.
fn is_placeholder(value: &str) -> bool {
    let value = unquoted(value);
    let word = value.trim_end_matches(['.', ',', ':', '?', '!']);
    word.is_empty() && value.starts_with("...")
        || word == "(default"
        || !word.contains(|c: char| c.is_ascii_digit())
            && [('<', '>'), ('[', ']'), ('(', ')')].iter().any(|(open, close)| word.starts_with(*open) && word.ends_with(*close))
}

fn is_reference(value: &str) -> bool {
    REFERENCE.is_match(unquoted(value))
}

/// A file or folder.
fn is_path(value: &str) -> bool {
    let value = unquoted(value).as_bytes();
    let drive = value.len() > 2 && value[0].is_ascii_alphabetic() && value[1] == b':' && matches!(value[2], b'\\' | b'/');
    drive || ["/", "./", "../", "~/", ".\\", "..\\", "\\\\"].iter().any(|start| value.starts_with(start.as_bytes()))
}

/// A port, the ports of a container, or the numbers of a user and a group.
fn is_number(value: &str) -> bool {
    let value = unquoted(value).trim_end_matches("/tcp").trim_end_matches("/udp").as_bytes();
    value.iter().any(u8::is_ascii_digit) && value.iter().all(|b| b.is_ascii_digit() || b".:-".contains(b))
}

/// What `-p` means to a command.
#[derive(Clone, Copy)]
enum Takes {
    Password,
    GluedPassword,
    Other,
}

/// The nearest known command in the last command of `text`.
fn nearest_command(text: &str) -> Option<Takes> {
    let command = text.rsplit([';', '|', '&', '\n']).next().unwrap_or_default();
    command.split_whitespace().rev().find_map(|word| {
        let name = word.trim_matches(['"', '\'', '`', '(']).rsplit(['/', '\\']).next().unwrap_or_default().to_ascii_lowercase();
        let name = name.strip_suffix(".exe").or_else(|| name.strip_suffix(".cmd")).unwrap_or(&name);
        let is_in = |commands: &[&str]| commands.contains(&name);
        match () {
            () if is_in(&LOGIN_COMMANDS) => Some(Takes::Password),
            () if is_in(&GLUED_COMMANDS) => Some(Takes::GluedPassword),
            () if is_in(&OTHER_COMMANDS) => Some(Takes::Other),
            () => None,
        }
    })
}

fn ends_value(c: char) -> bool {
    c.is_whitespace() || matches!(c, '"' | '\'' | ',' | '&' | ';')
}

/// Masks the value after every (ASCII case-insensitive) `marker`.
fn mask_after(text: &str, marker: &str) -> String {
    // ASCII lowercasing keeps every byte offset, so positions in `lower` are positions in `text`.
    let lower = text.to_ascii_lowercase();
    let mut out = String::with_capacity(text.len());
    let mut pos = 0;
    while let Some(found) = lower[pos..].find(marker) {
        let start = pos + found + marker.len();
        out.push_str(&text[pos..start]);
        let end = text[start..].find(ends_value).map_or(text.len(), |e| start + e);
        if end > start {
            out.push_str(MASK);
        }
        pos = end;
    }
    out.push_str(&text[pos..]);
    out
}

#[cfg(test)]
mod tests {
    use crate::redact;

    #[test]
    fn diagnostics_never_contain_secret_values() {
        let text = redact::redact("argv --x Bearer abc123 env KEY=s3cret-value token=zzz", &["s3cret-value".into()]);
        assert_eq!(text, "argv --x Bearer *** env KEY=*** token=***");
    }

    #[test]
    fn markers_ignore_case_and_values_end_at_separators() {
        let text = redact::redact(
            "Authorization: bearer x.y.z\n?access_token=abc&x=1 \"TOKEN=q\" token= żółw",
            &[String::new(), "żółw".into()],
        );
        assert_eq!(text, "Authorization: bearer ***\n?access_token=***&x=1 \"TOKEN=***\" token= ***");
    }

    #[test]
    fn what_looks_like_a_secret_is_masked_as_the_app_does_it() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../test/fixtures/secret-masking.json");
        let cases: Vec<[String; 2]> = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        assert!(cases.len() > 40);
        for [text, masked] in &cases {
            assert_eq!(redact::mask(text), *masked, "{text}");
            assert_eq!(redact::mask(masked), *masked, "masked twice: {text}");
        }
    }

    #[test]
    fn a_message_keeps_its_prose_and_code() {
        for text in [
            "The primary key: id (uuid). Sort key: created_at.",
            "const key = row.id; if (code === \"ENOENT\") return { pass: true, pin: next() };",
            "code: ERR_MODULE_NOT_FOUND",
            "Fixed the login token:\n- renewed on 401",
            "Set `password: string` in the form, and pass --password only once.",
            "Use -p for the port, --token is gone, see sk-learn and npm_config_cache.",
            "Opcja --password została usunięta",
            "opcja --token służy do logowania. Hasło --password podaj sam.",
            "Options:\n  --api-key\n  The key of the account",
            "--api-key <key>  The key, --secret [KEY], --password=<your-password>",
            "--token (optional), --api-key (default: none)",
            "mysql -p asks for it, mysql -p\nhunter2 is the next line, and -u means: the user, curl -u <user>:<password>",
            "Pass --token\n--api-key\nand --password=$PASSWORD or --no-auth",
        ] {
            assert_eq!(redact::redact(text, &[]), text);
        }
    }

    #[test]
    fn a_message_never_has_what_surely_is_a_secret() {
        for (text, masked) in [
            ("run `curl -u admin:hunter2 https://x.test`", "run `curl -u *** https://x.test`"),
            ("in .env: postgres://me:pw@db.test/app", "in .env: postgres://***@db.test/app"),
            ("mysql -phunter2 app", "mysql -p*** app"),
            ("tool --password hunter2", "tool --password ***"),
            ("mysql --password=hunter2 app", "mysql --password=*** app"),
            ("tool --api-key=abc123", "tool --api-key=***"),
            ("`tool --password=hunter --secret=\"two words\"`", "`tool --password=*** --secret=\"***\"`"),
            ("--token\n--password hunter2", "--token\n--password ***"),
            ("tool --password \"hunter\" --secret Hunter2x", "tool --password \"***\" --secret ***"),
            ("Run `sshpass -p hunter ssh host` or login -p hunter", "Run `sshpass -p *** ssh host` or login -p ***"),
            ("then mongosh -p hunter, tool --password Hunter", "then mongosh -p *** tool --password ***"),
            ("Start it with tool --verbose --password hunter", "Start it with tool --verbose --password ***"),
            ("key: sk-ant-api03-AbCdEf0123456789", "key: ***"),
            ("Authorization: Bearer abc.def", "Authorization: Bearer ***"),
        ] {
            assert_eq!(redact::redact(text, &[]), masked);
        }
    }

    #[test]
    fn longer_secrets_go_first() {
        assert_eq!(redact::redact("key=abcdef", &["abc".into(), "abcdef".into()]), "key=***");
    }
}
