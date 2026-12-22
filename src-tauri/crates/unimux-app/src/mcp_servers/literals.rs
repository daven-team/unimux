//! Finds secrets written out in the arguments and the address of an imported server (`--api-key sk-...`,
//! `Authorization: Bearer ...`, `?token=...`, `postgres://user:password@host`, `-u user:password`, a key on its own), so that the import can ask
//! for them instead of keeping them. When in doubt it is a secret: the user types it once more, and nothing else is lost.

use std::ops::Range;

use unimux_agents::launch::user_mcp::replace_references;

/// Parts of a name whose value is a secret; the name in small letters, without `-`, `_` and the like.
const SECRET_PARTS: [&str; 13] = [
    "token",
    "secret",
    "passw",
    "passphrase",
    "pwd",
    "apikey",
    "accesskey",
    "privatekey",
    "authorization",
    "credential",
    "cookie",
    "bearer",
    "signature",
];
const SECRET_NAMES: [&str; 6] = ["auth", "code", "pass", "pat", "pin", "sig"];
/// Last words of a name that are enough: `DB_PASS`, `X-Auth`, `GITHUB_PAT`.
const SECRET_ENDS: [&str; 3] = ["auth", "pass", "pat"];
/// Names with such a part that say where the secret is, or how long it may be.
const OTHER_ENDS: [&str; 17] = [
    "file", "path", "dir", "folder", "url", "uri", "endpoint", "name", "header", "type", "env", "var", "id", "tokens", "limit",
    "length", "ttl",
];
/// Switches that take no value: `--no-auth server.js`.
const SWITCH_STARTS: [&str; 7] = ["no", "disable", "skip", "allow", "enable", "use", "with"];
/// Values that say how, not what.
const PLAIN_VALUES: [&str; 8] = ["true", "false", "none", "null", "oauth", "basic", "bearer", "env"];
const SCHEMES: [&str; 4] = ["bearer ", "basic ", "token ", "apikey "];
/// Options whose value is `name:password`.
const LOGIN_FLAGS: [&str; 5] = ["-u", "-U", "--user", "--userpwd", "--proxy-user"];
/// First words of the options with one dash that are no `-p<password>`: `-port`, `-project-id`.
const P_OPTIONS: [&str; 39] = [
    "pack",
    "package",
    "page",
    "parallel",
    "param",
    "parent",
    "pass",
    "passphrase",
    "passwd",
    "password",
    "pat",
    "path",
    "pattern",
    "persist",
    "pid",
    "pin",
    "ping",
    "pipe",
    "pkg",
    "plain",
    "platform",
    "plugin",
    "policy",
    "poll",
    "pool",
    "port",
    "prefix",
    "preset",
    "pretty",
    "preview",
    "print",
    "private",
    "profile",
    "project",
    "prompt",
    "protocol",
    "provider",
    "proxy",
    "public",
];
/// Commands that run a package, and what may stand between them and its name. Their `-p` is a package.
const RUNNERS: [&str; 9] = ["npx", "pnpx", "bunx", "uvx", "npm", "pnpm", "yarn", "bun", "uv"];
const RUNNER_COMMANDS: [&str; 5] = ["exec", "dlx", "x", "run", "tool"];
/// How well-known keys begin (`eyJ`: a JWT).
const KEY_STARTS: [&str; 24] = [
    "sk-",
    "sk_",
    "pk_",
    "rk_",
    "xai-",
    "ghp_",
    "gho_",
    "ghu_",
    "ghs_",
    "github_pat_",
    "glpat-",
    "AIza",
    "AKIA",
    "ASIA",
    "eyJ",
    "xox",
    "npm_",
    "hf_",
    "ntn_",
    "secret_",
    "lin_api_",
    "figd_",
    "dop_v1_",
    "pat-",
];
/// The shortest text that counts as such a key, and the shortest run of mixed letters and digits that does without one.
const MIN_KEY: usize = 12;
const MIN_RANDOM: usize = 16;

/// `text` with the answer of `ask` in the place of every secret in it. `ask` gets what the secret is called (`--api-key`).
/// `previous` is the argument before this one. References (`${NAME}`) stay.
pub fn hide(text: &str, previous: Option<&str>, mut ask: impl FnMut(&str) -> String) -> String {
    let mut found = find(text, previous);
    found.sort_by_key(|(range, _)| range.start);
    let (mut out, mut at) = (String::with_capacity(text.len()), 0);
    for (range, name) in found {
        out.push_str(&text[at..range.start]);
        out.push_str(&ask(&name));
        at = range.end;
    }
    out.push_str(&text[at..]);
    out
}

/// Whether the text around the references of `text`, the value of the variable or header `name`, can be kept: an address or
/// `Bearer `, but nothing like a password. Next to a secret name only a scheme can.
pub fn is_plain_around_references(name: &str, text: &str) -> bool {
    // A default value does not stay (`import` drops it).
    let text = &replace_references(text.trim(), |name, _| Some(format!("${{{name}}}")));
    if is_secret_name(name) && !without_references(&text[scheme_len(text)..]).trim().is_empty() {
        return false;
    }
    let rest = without_references(text);
    let odd = |word: &str| {
        let digits = word.bytes().filter(u8::is_ascii_digit).count();
        word.len() > 3 && digits > 0 && digits < word.len()
    };
    find(text, None).is_empty() && !rest.split(|c: char| !c.is_ascii_alphanumeric()).any(odd)
}

/// Which of `words`, a command and its arguments, are the package after the `-p` of `npx` and the like.
pub fn packages(words: &[&str]) -> Vec<bool> {
    let (mut is_runner, mut before) = (false, "");
    let mut out = Vec::with_capacity(words.len());
    for &word in words {
        let is_package = is_runner && matches!(before, "-p" | "--package");
        let command = word.rsplit(['/', '\\']).next().unwrap_or_default().to_ascii_lowercase();
        let command = [".cmd", ".exe", ".ps1"].iter().find_map(|e| command.strip_suffix(e)).unwrap_or(&command);
        let goes_on = is_package || word.starts_with('-') || RUNNER_COMMANDS.contains(&word);
        is_runner = RUNNERS.contains(&command) || is_runner && goes_on;
        out.push(is_package);
        before = word;
    }
    out
}

/// The length of the scheme (`Bearer `) `text` begins with.
pub fn scheme_len(text: &str) -> usize {
    let is = |s: &&&str| text.get(..s.len()).is_some_and(|start| start.eq_ignore_ascii_case(s));
    SCHEMES.iter().find(is).map_or(0, |s| s.len())
}

fn without_references(text: &str) -> String {
    replace_references(text, |_, _| Some(" ".into()))
}

fn is_name_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.')
}

fn is_secret_name(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    let last = name.rsplit(|c: char| !c.is_ascii_alphanumeric()).next().unwrap_or_default();
    let has_secret_end = SECRET_ENDS.contains(&last);
    let name: String = name.chars().filter(char::is_ascii_alphanumeric).collect();
    let is_secret = has_secret_end
        || SECRET_PARTS.iter().any(|p| name.contains(p))
        || name.ends_with("key")
        || SECRET_NAMES.contains(&name.as_str());
    is_secret && !OTHER_ENDS.iter().any(|e| name.ends_with(e))
}

/// A file or folder of this computer.
fn is_path(text: &str) -> bool {
    let drive = text.as_bytes().get(1) == Some(&b':') && matches!(text.as_bytes().get(2), Some(b'\\' | b'/'));
    drive || ["/", "./", "../", "~/", ".\\", "..\\", "\\\\"].iter().any(|start| text.starts_with(start))
}

/// The words of the line of `sh -c`; a quoted text is a part of its word.
fn words(line: &str) -> Vec<Range<usize>> {
    let (mut words, mut start, mut quote) = (Vec::new(), None, None);
    for (at, c) in line.char_indices() {
        let ends = quote.is_none() && (c.is_whitespace() || matches!(c, ';' | '&' | '|'));
        if ends {
            words.extend(start.take().map(|start| start..at));
            continue;
        }
        start = start.or(Some(at));
        match quote {
            Some(open) if open == c => quote = None,
            None if matches!(c, '"' | '\'') => quote = Some(c),
            _ => {}
        }
    }
    words.extend(start.map(|start| start..line.len()));
    words
}

/// `range` of `text` without the quotes around it.
fn unquoted(text: &str, range: Range<usize>) -> Range<usize> {
    let word = &text[range.clone()];
    let is_quoted = word.len() > 1 && ['"', '\''].iter().any(|q| word.starts_with(*q) && word.ends_with(*q));
    if is_quoted { range.start + 1..range.end - 1 } else { range }
}

/// A port, an address with ports or a version: `8080:80/tcp`.
fn is_number(text: &str) -> bool {
    let text = without_references(text);
    let text = text.trim().trim_end_matches("/tcp").trim_end_matches("/udp");
    text.bytes().any(|b| b.is_ascii_digit()) && text.bytes().all(|b| b.is_ascii_digit() || b" .:-".contains(&b))
}

/// The secrets of `text`; no two overlap.
fn find(text: &str, previous: Option<&str>) -> Vec<(Range<usize>, String)> {
    let mut found = Found { text, secrets: Vec::new() };
    if let Some(flag) = previous.filter(|p| p.starts_with('-') && !p.contains(['=', ':', ' ']) && !text.starts_with("--")) {
        let name = flag.trim_start_matches('-');
        if is_secret_name(name) && !SWITCH_STARTS.iter().any(|s| name.to_ascii_lowercase().starts_with(s)) {
            found.value(0..text.len(), name);
        }
    }
    // The line of `sh -c` goes on after the value of its first variable.
    let is_script = previous.is_some_and(|p| ["-c", "/c", "-command"].iter().any(|c| p.eq_ignore_ascii_case(c)));
    found.login_options(previous, is_script);
    // Before the values with a name: a password may look like one (`pass:word`).
    found.logins();
    found.named_values(is_script);
    found.keys();
    found.secrets
}

struct Found<'a> {
    text: &'a str,
    secrets: Vec<(Range<usize>, String)>,
}

impl Found<'_> {
    fn has(&self, at: usize) -> bool {
        self.secrets.iter().any(|(range, _)| range.contains(&at))
    }

    /// The value at `range` is a secret called `name`: all of it but a scheme in front, unless it is only references.
    fn value(&mut self, range: Range<usize>, name: &str) {
        let start = range.start + scheme_len(&self.text[range.clone()]);
        let value = &self.text[start..range.end];
        let is_known = without_references(value).trim().is_empty() || PLAIN_VALUES.contains(&value.to_ascii_lowercase().as_str());
        if is_known {
            return;
        }
        // One secret in the place of all that overlap.
        let mut all = start..range.end;
        self.secrets.retain(|(range, _)| {
            let overlaps = range.start < all.end && all.start < range.end;
            if overlaps {
                all = all.start.min(range.start)..all.end.max(range.end);
            }
            !overlaps
        });
        self.secrets.push((all, name.to_string()));
    }

    /// `-u name:password`, `-p password` and `-ppassword`.
    fn login_options(&mut self, previous: Option<&str>, is_script: bool) {
        let text = self.text;
        if !is_script {
            return self.login_option(0..text.len(), previous.unwrap_or_default());
        }
        let ranges = words(text);
        let line: Vec<&str> = ranges.iter().map(|r| &text[r.clone()]).collect();
        let packages = packages(&line);
        for (i, range) in ranges.into_iter().enumerate().filter(|(i, _)| !packages[*i]) {
            self.login_option(range, i.checked_sub(1).map_or("", |i| line[i]));
        }
    }

    fn login_option(&mut self, range: Range<usize>, previous: &str) {
        let word = &self.text[range.clone()];
        let value_at = |at: usize| unquoted(self.text, range.start + at..range.end);
        let login = if LOGIN_FLAGS.contains(&previous) {
            Some(value_at(0))
        } else if let Some((flag, _)) = word.split_once('=').filter(|(flag, _)| LOGIN_FLAGS.contains(flag)) {
            Some(value_at(flag.len() + 1))
        } else {
            // `-url=http://x` is another option.
            let name = word.strip_prefix("-u").and_then(|w| w.split_once(':')).map(|(name, _)| name);
            name.filter(|n| !n.is_empty() && !n.contains('=')).map(|_| value_at(2))
        };
        if let Some(login) = login {
            let value = &self.text[login.clone()];
            // An address, a folder, or the numbers of a user and a group.
            let is_other = value.contains("://") || is_path(value) || is_number(value);
            if let Some(colon) = value.find(':').filter(|_| !is_other) {
                self.value(login.start + colon + 1..login.end, "password");
            }
            return;
        }
        let password = if previous == "-p" {
            Some(value_at(0)).filter(|r| !word.starts_with('-') && !is_path(&self.text[r.clone()]))
        } else {
            let first = |w: &str| w.split(|c: char| !c.is_ascii_alphabetic()).next().unwrap_or_default().to_string();
            let is_option = |w: &str| P_OPTIONS.iter().any(|o| *o == w || w.strip_suffix('s') == Some(*o));
            let is_attached = |w: &&str| !w[2..].is_empty() && !is_option(&first(&w[1..]));
            let word = Some(word).filter(|w| w.starts_with("-p")).filter(is_attached);
            word.map(|w| value_at(if w[2..].starts_with('=') { 3 } else { 2 }))
        };
        if let Some(password) = password.filter(|r| !is_number(&self.text[r.clone()])) {
            self.value(password, "password");
        }
    }

    /// `name=value`, `name: value`, `"name":"value"`, `?name=value&`.
    fn named_values(&mut self, is_script: bool) {
        let text = self.text;
        for (at, separator) in text.char_indices().filter(|(_, c)| matches!(c, '=' | ':')) {
            let before = text[..at].trim_end();
            let quoted = before.len() - before.trim_end_matches(['"', '\'', '\\']).len();
            let before = &before[..before.len() - quoted];
            let start =
                before.rfind(|c| !is_name_char(c)).map_or(0, |i| i + before[i..].chars().next().map_or(1, char::len_utf8));
            let (name, front) = (before[start..].trim_start_matches('-'), text[..start].chars().next_back());
            if self.has(at) || !is_secret_name(name) || (separator == ':' && matches!(front, Some('/' | '\\'))) {
                continue;
            }
            let after = &text[at + 1..];
            let from = at + 1 + (after.len() - after.trim_start_matches([' ', '\\']).len());
            let rest = &text[from..];
            if separator == ':' && is_path(rest) {
                continue;
            }
            if let Some(quote) = rest.chars().next().filter(|c| matches!(c, '"' | '\'')) {
                let inside = &rest[1..];
                let end = inside.find(quote).map_or(inside.len(), |i| inside[..i].trim_end_matches('\\').len());
                self.value(from + 1..from + 1 + end, name);
                continue;
            }
            let end = match front {
                None if !is_script => rest.len(),
                Some(quote @ ('"' | '\'')) if quoted == 0 => rest.find(quote).unwrap_or(rest.len()),
                _ => {
                    let scheme = scheme_len(rest);
                    let ends = |c: char| c.is_whitespace() || matches!(c, '&' | '#' | ';' | ',' | '"' | '\'');
                    rest[scheme..].find(ends).map_or(rest.len(), |i| scheme + i)
                }
            };
            self.value(from..from + end, name);
        }
    }

    /// `scheme://user:password@host`, and `https://key@host`.
    fn logins(&mut self) {
        let text = self.text;
        for (at, _) in text.match_indices("://") {
            let from = at + 3;
            let region = &text[from..];
            let region = &region[..region.find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'')).unwrap_or(region.len())];
            let host = &region[..region.find(['/', '?', '#']).unwrap_or(region.len())];
            // A password may have a `/` in it: then what follows the colon is no port.
            let is_port = |p: &str| without_references(p).trim().bytes().all(|b| b.is_ascii_digit());
            let has_odd_port = host.rsplit_once(':').is_some_and(|(_, port)| !is_port(port) && !port.ends_with(']'));
            let Some(end) = host.rfind('@').or_else(|| region.rfind('@').filter(|_| has_odd_port)) else { continue };
            match region[..end].find(':') {
                Some(colon) => self.value(from + colon + 1..from + end, "password"),
                None if text[..at].to_ascii_lowercase().ends_with("http")
                    || text[..at].to_ascii_lowercase().ends_with("https") =>
                {
                    self.value(from..from + end, "password");
                }
                None => {}
            }
        }
    }

    /// Words that look like a key wherever they stand.
    fn keys(&mut self) {
        let text = self.text;
        // The names of folders may look like anything.
        let is_file = is_path(text) && !text.contains("://");
        let is_word = |c: char| is_name_char(c) || matches!(c, '~' | '+');
        let mut from = 0;
        while let Some(start) = text[from..].find(is_word).map(|i| from + i) {
            let end = text[start..].find(|c| !is_word(c)).map_or(text.len(), |i| start + i);
            from = end;
            let start = start + (end - start - text[start..end].trim_start_matches('-').len());
            let word = &text[start..end];
            // A version of a package or an image, and the name of a reference.
            let is_version = text[..start].ends_with('@') || text[..start].ends_with("sha256:");
            let is_reference = text[..start].ends_with("${");
            let is_key = has_key_start(word) || !is_file && !is_version && is_random(word);
            let is_found = self.secrets.iter().any(|(range, _)| range.start < end && start < range.end);
            if is_key && !is_reference && !is_found {
                let end = end + (text[end..].len() - text[end..].trim_start_matches('=').len());
                self.secrets.push((start..end, "secret".into()));
            }
        }
    }
}

fn has_key_start(word: &str) -> bool {
    let is_mixed = word.bytes().any(|b| b.is_ascii_digit() || b.is_ascii_uppercase());
    word.len() >= MIN_KEY && is_mixed && KEY_STARTS.iter().any(|s| word.starts_with(s))
}

fn is_random(word: &str) -> bool {
    let hex: String = word.chars().filter(|c| *c != '-').collect();
    let mixed = |part: &str| {
        let digits = part.bytes().filter(u8::is_ascii_digit).count();
        part.len() >= MIN_RANDOM && digits >= 2 && part.len() - digits >= 2
    };
    (hex.len() >= 32 && hex.bytes().all(|b| b.is_ascii_hexdigit())) || word.split(|c: char| !c.is_ascii_alphanumeric()).any(mixed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hidden(text: &str, previous: Option<&str>) -> String {
        hide(text, previous, |name| format!("<{name}>"))
    }

    #[test]
    fn secrets_are_found_by_their_name_or_look() {
        for (previous, text, expected) in [
            (Some("--api-key"), "abc", "<api-key>"),
            (Some("-token"), "-abc", "<token>"),
            (Some("--auth"), "Bearer abc", "Bearer <auth>"),
            (None, "--api-key=a b=c", "--api-key=<api-key>"),
            (Some("-e"), "DB_PASSWORD=hunter2", "DB_PASSWORD=<DB_PASSWORD>"),
            (Some("--header"), "Authorization: Bearer abc", "Authorization: Bearer <Authorization>"),
            (Some("--header"), "X-Api-Key:abc", "X-Api-Key:<X-Api-Key>"),
            (None, r#"{"apiKey":"a b","n":1}"#, r#"{"apiKey":"<apiKey>","n":1}"#),
            (None, r#"{\"apiKey\":\"abc\"}"#, r#"{\"apiKey\":\"<apiKey>\"}"#),
            (
                Some("-c"),
                "TOKEN=abc run -H 'Authorization: Bearer x y'",
                "TOKEN=<TOKEN> run -H 'Authorization: Bearer <Authorization>'",
            ),
            (None, "Server=db;Password=abc;User=me", "Server=db;Password=<Password>;User=me"),
            (None, "https://x.test/mcp?apiKey=abc&region=eu", "https://x.test/mcp?apiKey=<apiKey>&region=eu"),
            (None, "--url=https://x.test/mcp?token=abc#top", "--url=https://x.test/mcp?token=<token>#top"),
            (None, "https://x.test/s/Zx81kQ02mmPq77aa/mcp", "https://x.test/s/<secret>/mcp"),
            (None, "https://x.test/3fa85f64-5717-4562-b3fc-2c963f66afa6", "https://x.test/<secret>"),
            (None, "postgresql://me:pw@localhost:5432/db", "postgresql://me:<password>@localhost:5432/db"),
            (None, "redis://:p/w@h:1", "redis://:<password>@h:1"),
            (None, "https://abc@github.com/a/b", "https://<password>@github.com/a/b"),
            (Some("-u"), "admin:hunter2", "admin:<password>"),
            (Some("--user"), "admin:12345", "admin:<password>"),
            (Some("--userpwd"), "admin:a:b", "admin:<password>"),
            (None, "--user=admin:hunter2", "--user=admin:<password>"),
            (None, "-uadmin:hunter2", "-uadmin:<password>"),
            (Some("-p"), "hunter2", "<password>"),
            (None, "-phunter2", "-p<password>"),
            (None, "-pswordfish", "-p<password>"),
            (None, "-pZx81kQ02mmPq77aa", "-p<password>"),
            (
                Some("-c"),
                "mysql -u root -p'a b'; curl -u \"me:x y\" h",
                "mysql -u root -p'<password>'; curl -u \"me:<password>\" h",
            ),
            (Some("-c"), "npx -p a-b srv -p hunter2", "npx -p a-b srv -p <password>"),
            // A password that looks like a named value.
            (None, "postgres://me:pass:word@db/x", "postgres://me:<password>@db/x"),
            (None, "https://user:token=abc@host/x?sig=z", "https://user:<password>@host/x?sig=<sig>"),
            (None, "postgres://me:x?pwd=ab@db/x", "postgres://me:<password>@db/x"),
            (None, "--token=https://me:pw@h/x", "--token=<token>"),
            (None, "run ghp_16C7e42F292c", "run <secret>"),
            (None, "sk-proj-Abcdef123456==", "<secret>"),
        ] {
            assert_eq!(hidden(text, previous), expected);
        }
    }

    #[test]
    fn everything_else_stays() {
        for (previous, text) in [
            (None, "-y"),
            (None, "@modelcontextprotocol/server-github@2025.4.8"),
            (None, "git+https://github.com/a/b@3fa85f6457174562b3fc2c963f66afa61234abcd"),
            (None, "mcp/image@sha256:3fa85f6457174562b3fc2c963f66afa63fa85f6457174562b3fc2c963f66afa6"),
            (Some("--api-key"), "${KEY}"),
            (Some("--api-key"), "--verbose"),
            (Some("--no-auth"), "server.js"),
            (Some("--auth"), "none"),
            (Some("--max-tokens"), "4096"),
            (Some("--token-file"), "/run/secrets/x"),
            (Some("--header"), "Authorization: Bearer ${TOKEN}"),
            (Some("--header"), "Authorization:${AUTH_HEADER_1234567890AB}"),
            (Some("-v"), "/etc/secrets:/run/secrets:ro"),
            (Some("-e"), "GITHUB_TOKEN"),
            (None, "C:\\Users\\a\\3fa85f64-5717-4562-b3fc-2c963f66afa6\\server.js"),
            (None, "http://localhost:8080/@scope/mcp?region=eu"),
            (None, "sk-learn-mcp-server"),
            (None, "postgresql://me:${PG}@localhost/db"),
            (None, "zażółć gęślą: jaźń"),
            (Some("-u"), "1000:1000"),
            (Some("-u"), "me:${PW}"),
            (Some("-u"), "https://x.test:8080/a"),
            (Some("--user"), "admin"),
            (None, "-url=http://x.test"),
            (Some("-p"), "8080:80/tcp"),
            (Some("-p"), "${PORT}:80"),
            (Some("-p"), "${PW}"),
            (Some("-p"), "-y"),
            (Some("-p"), "./tsconfig.json"),
            (None, "-p"),
            (None, "-p3000"),
            (None, "-port=80"),
            (None, "-project-id"),
        ] {
            assert_eq!(hidden(text, previous), text, "{previous:?}");
        }
    }

    #[test]
    fn only_plain_text_stays_around_references() {
        for text in ["Bearer ${T}", "https://${HOST}:8080/api/v2", "${A}", "${API_KEY:-hunter2}"] {
            assert!(is_plain_around_references("VALUE", text), "{text}");
        }
        for text in ["hunter2 ${T}", "pg://u:pw@${HOST}/db", "key=abc ${T}"] {
            assert!(!is_plain_around_references("VALUE", text), "{text}");
        }
        for (name, text) in [("Authorization", "Bearer ${T}"), ("DB_PASSWORD", "${A}${B:-x}"), ("SECRET_FILE", "/run/${T}")] {
            assert!(is_plain_around_references(name, text), "{name}");
        }
        for (name, text) in [
            ("DB_PASSWORD", "swordfish-${T}"),
            ("DB_PASS", "swordfish-${T}"),
            ("X-Api-Key", "correcthorse ${T}"),
            ("Authorization", "Bearer abc${T}"),
        ] {
            assert!(!is_plain_around_references(name, text), "{name}");
        }
    }

    #[test]
    fn the_package_of_a_runner_is_told_from_a_password() {
        let package = |line: &str| packages(&line.split(' ').collect::<Vec<_>>()).iter().position(|p| *p);
        assert_eq!(package("C:\\x\\npx.cmd -y -p a b"), Some(3));
        assert_eq!(package("npm exec --package a -p b"), Some(3));
        assert_eq!(package("npx -y mysql-mcp -p hunter2"), None);
        assert_eq!(package("mysql -p hunter2"), None);
    }
}
