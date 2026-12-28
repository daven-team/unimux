//! The trust model (G2): the pure part of src/shared/gitTrust.ts (what in a repository's own configuration can make git start
//! a program), the fingerprint of a scan (`scan()` of src/main/git.ts: sha256 of `JSON.stringify(fingerprint.sort())`) and
//! `GitTrustStore` (git-trust.json: canonical root -> fingerprint, `JSON.stringify(Object.fromEntries(map), null, 2)` written
//! atomically, byte-compatible with 1.1.4). The scan itself (git runs, file reads) is [`crate::Git::scan`].

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use indexmap::IndexMap;
use parking_lot::Mutex;
use regex::Regex;
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::js::js_sort;
use crate::text::{JS_SPACE, js_trim, redact_secrets};

/// One `git config --list -z` entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ConfigEntry {
    pub key: String,
    pub value: String,
}

/// `parseConfigList`: "key" LF "value" NUL, a key without a value has no LF.
pub fn parse_config_list(stdout: &str) -> Vec<ConfigEntry> {
    stdout
        .split('\0')
        .filter(|r| !r.is_empty())
        .map(|record| match record.split_once('\n') {
            Some((key, value)) => ConfigEntry { key: key.into(), value: value.into() },
            None => ConfigEntry { key: record.into(), value: String::new() },
        })
        .collect()
}

/// One entry of `git config --list --show-scope --show-origin -z`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScopedEntry {
    pub scope: String,
    /// The file that says it.
    pub origin: String,
    pub entry: ConfigEntry,
}

impl ScopedEntry {
    /// Whether the repository itself says it, not the user or the command line.
    pub fn is_own(&self) -> bool {
        !matches!(self.scope.as_str(), "system" | "global" | "command")
    }
}

pub fn parse_scoped_list(stdout: &str) -> Vec<ScopedEntry> {
    let fields: Vec<&str> = stdout.split('\0').collect();
    let entry = |[scope, origin, text]: &[&str; 3]| {
        let (key, value) = text.split_once('\n').unwrap_or((text, ""));
        let entry = ConfigEntry { key: key.into(), value: value.into() };
        ScopedEntry { scope: scope.to_string(), origin: origin.to_string(), entry }
    };
    fields.as_chunks().0.iter().map(entry).collect()
}

/// What the repository itself says: its own files, then what is only in the files those take in.
pub fn own_entries(all: &[ScopedEntry]) -> Vec<ConfigEntry> {
    let own = || all.iter().filter(|of| of.is_own());
    // The first entry of a file comes before what it takes in.
    let is_direct =
        |of: &&ScopedEntry| own().find(|first| first.scope == of.scope).is_some_and(|first| first.origin == of.origin);
    let mut found: Vec<ConfigEntry> = own().filter(is_direct).map(|of| of.entry.clone()).collect();
    let more = own().filter(|of| !is_direct(of) && !found.contains(&of.entry)).map(|of| of.entry.clone());
    found.extend(more.collect::<Vec<_>>());
    found
}

/// The fingerprint of what the user's own files say, when each repository gets the same of them. None: some of it is for certain
/// repositories only.
pub fn outside_print(all: &[ScopedEntry]) -> Option<String> {
    let mut text = Vec::new();
    for of in all.iter().filter(|of| !of.is_own()) {
        if of.entry.key.to_lowercase().starts_with("includeif.") {
            return None;
        }
        text.push(format!("{}\0{}\0{}", of.scope, of.entry.key, of.entry.value));
    }
    Some(sha256_hex(text.join("\0\0").as_bytes()))
}

/// The remotes in the configuration that are folders on this computer, by each address they have.
pub fn local_remotes(root: &str, own: &[ConfigEntry]) -> Vec<LocalRemote> {
    let remote = |entry: &ConfigEntry| {
        let (rest, variable) = entry.key.rsplit_once('.')?;
        let name = rest.get(..7).filter(|start| start.eq_ignore_ascii_case("remote.")).map(|_| rest[7..].to_string())?;
        if !["url", "pushurl"].iter().any(|address| variable.eq_ignore_ascii_case(address)) {
            return None;
        }
        let folder = local_remote(root, &entry.value)?;
        Some(LocalRemote { key: redact_secrets(&entry.key), name: Some(name), folder })
    };
    own.iter().filter_map(remote).collect()
}

/// Whether the repository is a partial clone: one that asks its server for the files it left out.
pub fn is_partial_clone(own: &[ConfigEntry]) -> bool {
    own.iter().any(|entry| {
        let key = entry.key.to_lowercase();
        key == "extensions.partialclone"
            || (key.starts_with("remote.") && (key.ends_with(".promisor") || key.ends_with(".partialclonefilter")))
    })
}

const EXEC_KEYS: [&str; 20] = [
    "diff.external",
    "core.hookspath",
    "core.sshcommand",
    "core.pager",
    "core.editor",
    "core.askpass",
    "core.gitproxy",
    "core.worktree",
    "core.alternaterefscommand",
    "sequence.editor",
    "gpg.program",
    "gpg.openpgp.program",
    "gpg.x509.program",
    "gpg.ssh.program",
    "gpg.ssh.defaultkeycommand",
    "gc.recentobjectshook",
    "uploadpack.packobjectshook",
    "interactive.difffilter",
    "include.path",
    "lfs.standalonetransferagent",
];

/// Any name git takes between the quotes of a section: also an empty one, and one with a character that ends a line elsewhere.
const NAME: &str = r"[^\n]*";

static EXEC_PATTERNS: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    [
        format!(r"^filter\.{NAME}\.(clean|smudge|process)$"),
        format!(r"^diff\.{NAME}\.(textconv|command)$"),
        format!(r"^merge\.{NAME}\.(driver|recursivedriver)$"),
        format!(r"^remote\.{NAME}\.(uploadpack|receivepack|uploadarchive|proxy|vcs)$"),
        r"^pager\.[^\n]+$".to_string(),
        format!(r"^includeif\.{NAME}\.path$"),
        format!(r"^protocol\.{NAME}\.allow$"),
        format!(r"^url\.{NAME}\.(insteadof|pushinsteadof)$"),
        format!(r"^gpg\.{NAME}\.program$"),
        // Hooks that the configuration itself holds.
        format!(r"^hook\.{NAME}\.command$"),
        // An alias is never run by its name here, but git starts some of its own helpers by name (`git remote-<x>` for the
        // address `<x>::...`, `git credential-<helper>`), and one it does not have is looked up among the aliases. Not so
        // `git merge-<strategy>`: a pull takes only the strategies git has.
        r"^alias\.(remote|credential)-".to_string(),
        // git-lfs, which the user's own configuration starts, runs these.
        format!(r"^lfs\.extension\.{NAME}\.(clean|smudge)$"),
        format!(r"^lfs\.customtransfer\.{NAME}\.path$"),
    ]
    .iter()
    .map(|p| Regex::new(p).expect("exec pattern"))
    .collect()
});
/// What says how git reaches a server and whom it believes there: with one of these the GitHub sign-in that unimux gives git
/// (or the user's own for another server) can end up with somebody who only sits on the way.
static WAY_TO_SERVER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(r"^http\.({NAME}\.)?(proxy|curloptresolve|sslverify|sslcainfo|sslcapath|cookiefile|savecookies)$"))
        .expect("server regex")
});
static CREDENTIAL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(&format!(r"^credential\.({NAME}\.)?(?P<what>[^.\n]*)$")).expect("credential regex"));
/// The settings of git and of its credential manager that only choose how the user signs in. The others name programs, servers
/// or files that get the passwords.
const HARMLESS_CREDENTIAL_KEYS: [&str; 16] = [
    "autodetecttimeout",
    "azreposcredentialtype",
    "bitbucketauthmodes",
    "credentialstore",
    "githubaccountfiltering",
    "githubauthmodes",
    "gitlabauthmodes",
    "guiprompt",
    "guisoftwarerendering",
    "interactive",
    "msauthflow",
    "namespace",
    "provider",
    "sanitizeprompt",
    "usehttppath",
    "username",
];
/// `credential-store` with a file of its own (git takes a shortened option too), unless that is one of the home folder.
static STORE_ELSEWHERE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^store[ \t].*=").expect("store regex"));
static STORE_AT_HOME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^store[ \t]+--file=~/[^ \t]*$").expect("store regex"));
/// `url.<base>.insteadOf <address>` that only takes SSH instead of HTTPS for the same server, whatever the repository there.
static SSH_BASE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^url\.(?:[a-z0-9][a-z0-9._-]*@(?P<short>[a-z0-9][a-z0-9.-]*):|ssh://(?:[a-z0-9][a-z0-9._-]*@)?(?P<full>[a-z0-9][a-z0-9.-]*)(?P<end>/?))\.(?:push)?insteadof$")
        .expect("ssh regex")
});
static HTTP_SERVER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^https?://(?P<host>[a-z0-9][a-z0-9.-]*)(?P<end>/?)$").expect("http regex"));
static SUBMODULE_UPDATE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(&format!(r"^submodule\.{NAME}\.update$")).expect("submodule regex"));
static ABSOLUTE_PROGRAM: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(!|/|[A-Za-z]:[\\/]|\\\\)").expect("absolute regex"));
/// `SAFE_CREDENTIAL_HELPER`: a credential helper named without a path runs as the shell command `git credential-<value>`, so
/// only the well-known helpers with plain `--option[=value]` arguments (or an empty value, which resets the list) pass. Only an
/// ASCII space or tab separates arguments (a newline would start a new shell command); JS `\w` is ASCII only.
static SAFE_CREDENTIAL_HELPER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^((manager|manager-core|wincred|osxkeychain|libsecret|gnome-keyring|cache|store)([ \t]+--[A-Za-z][A-Za-z0-9_\-]*(=[A-Za-z0-9_.:/@~+\-]*)?)*)?$",
    )
    .expect("credential helper regex")
});
static OFF: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i-u)^(false|no|off|0)?$").expect("off regex"));
static ON: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i-u)^(true|yes|on|1)$").expect("on regex"));

/// Whether the entry of [`WAY_TO_SERVER`] sends what goes to the server past somebody else. An empty value: git and curl do
/// without, but for a switch it is either answer (`sslVerify=` is off, and `saveCookies` without a value is on).
fn changes_the_way(key: &str, value: &str) -> bool {
    match key.rsplit('.').next().unwrap_or_default() {
        "sslverify" => !ON.is_match(value),
        // git writes the cookies of any server into the file the repository names, which may be a script of the user.
        "savecookies" => value.is_empty() || !OFF.is_match(value),
        _ => !value.is_empty(),
    }
}

/// Whether a `credential.*` entry (`what`: its last part) can hand the user's passwords to somebody.
fn hands_out_credentials(what: &str, value: &str) -> bool {
    match what {
        "helper" => {
            ABSOLUTE_PROGRAM.is_match(value)
                || !SAFE_CREDENTIAL_HELPER.is_match(value)
                || (STORE_ELSEWHERE.is_match(value) && (!STORE_AT_HOME.is_match(value) || value.contains("..")))
        }
        // Without it an address with a line break in it gets the password of another server out of some helpers.
        "protectprotocol" => !ON.is_match(value),
        _ => !HARMLESS_CREDENTIAL_KEYS.contains(&what),
    }
}

/// Whether the entry only takes SSH for the server that its value names.
fn is_same_server_by_ssh(key: &str, value: &str) -> bool {
    let (Some(base), Some(from)) = (SSH_BASE.captures(key), HTTP_SERVER.captures(value)) else { return false };
    let Some(server) = base.name("short").or(base.name("full")) else { return false };
    // Both end where the name of the server does, or neither: otherwise the start of the path would become a part of the name.
    let is_whole = base.name("end").is_none_or(|end| end.as_str() == &from["end"]);
    is_whole && server.as_str().eq_ignore_ascii_case(&from["host"])
}

/// `dangerousConfigKeys`: the configuration keys (never the values) that can start a program, redirect git to another one or
/// give what the user signs in with to somebody else, with credentials removed, deduplicated and in JS sort order.
pub fn dangerous_config_keys(entries: &[ConfigEntry]) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for ConfigEntry { key, value } in entries {
        let k = key.to_lowercase();
        let mut hit = EXEC_KEYS.contains(&k.as_str()) || EXEC_PATTERNS.iter().any(|p| p.is_match(&k));
        if k == "core.fsmonitor" {
            hit = !OFF.is_match(js_trim(value));
        } else if k == "protocol.allow" {
            hit = true;
        } else if let Some(credential) = CREDENTIAL.captures(&k) {
            hit = hands_out_credentials(&credential["what"], js_trim(value));
        } else if WAY_TO_SERVER.is_match(&k) {
            hit = changes_the_way(&k, js_trim(value));
        } else if is_same_server_by_ssh(key, value) {
            hit = false;
        } else if SUBMODULE_UPDATE.is_match(&k) {
            hit = js_trim(value).starts_with('!');
        }
        if hit {
            let redacted = redact_secrets(key);
            if seen.insert(redacted.clone()) {
                found.push(redacted);
            }
        }
    }
    js_sort(&mut found);
    found
}

/// Whether the key takes another file into the configuration.
pub fn takes_in(key: &str) -> bool {
    let key = key.to_lowercase();
    key == "include.path" || (key.starts_with("includeif.") && key.ends_with(".path"))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DriverKind {
    Filter,
    Diff,
    Merge,
}

impl DriverKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Filter => "filter",
            Self::Diff => "diff",
            Self::Merge => "merge",
        }
    }

    fn variables(self) -> &'static [&'static str] {
        match self {
            Self::Filter => &["clean", "smudge", "process"],
            Self::Diff => &["textconv", "command"],
            Self::Merge => &["driver"],
        }
    }
}

/// A driver an attributes file hands out (`filter=lfs`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AttributeDriver {
    pub kind: DriverKind,
    pub name: String,
}

static LINE_BREAK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\r?\n").expect("line regex"));
static DRIVER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(&format!(r"(?:^|[{JS_SPACE}])(filter|diff|merge)=([^{JS_SPACE}]+)")).expect("driver regex"));

/// `attributeDrivers`: `*.png filter=lfs diff=lfs` gives filter=lfs and diff=lfs.
pub fn attribute_drivers(text: &str) -> Vec<AttributeDriver> {
    let mut out = Vec::new();
    for line in LINE_BREAK.split(text) {
        let trimmed = js_trim(line);
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        for m in DRIVER.captures_iter(trimmed) {
            let kind = match &m[1] {
                "filter" => DriverKind::Filter,
                "diff" => DriverKind::Diff,
                _ => DriverKind::Merge,
            };
            out.push(AttributeDriver { kind, name: m[2].to_string() });
        }
    }
    out
}

/// `configuredAttributeDrivers`: attribute references to drivers that some configuration (any scope) defines with a program.
pub fn configured_attribute_drivers(attributes: &[AttributeDriver], all: &[ConfigEntry]) -> Vec<String> {
    let defined: HashSet<String> = all.iter().map(|e| e.key.to_lowercase()).collect();
    let mut found: Vec<String> = Vec::new();
    for AttributeDriver { kind, name } in attributes {
        let lower = name.to_lowercase();
        if kind.variables().iter().any(|v| defined.contains(&format!("{}.{lower}.{v}", kind.as_str()))) {
            let key = format!(".gitattributes: {}={name}", kind.as_str());
            if !found.contains(&key) {
                found.push(key);
            }
        }
    }
    js_sort(&mut found);
    found
}

/// `createHash('sha256').update(data).digest('hex')`.
pub fn sha256_hex(data: &[u8]) -> String {
    let digest = Sha256::digest(data);
    let mut out = String::with_capacity(64);
    for b in digest.iter() {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

/// The hash of a scan: `sha256(JSON.stringify(fingerprint.sort()))`. Sorts `fingerprint` in place like the TS code.
pub fn fingerprint_hash(fingerprint: &mut [String]) -> String {
    js_sort(fingerprint);
    let mut json = String::from("[");
    for (i, item) in fingerprint.iter().enumerate() {
        if i > 0 {
            json.push(',');
        }
        unimux_core::js_json::write_string(&mut json, item);
    }
    json.push(']');
    sha256_hex(json.as_bytes())
}

/// What a scan found: the keys the Git panel lists and the fingerprint hash the trust store remembers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepoScan {
    pub keys: Vec<String>,
    pub hash: String,
    /// The hash of the same in 1.2.8, which read each entry of the configuration twice while there was no other worktree. A
    /// repository that was trusted there still is.
    pub(crate) former_hash: String,
    pub(crate) remotes: Vec<LocalRemote>,
    pub(crate) is_partial: bool,
}

impl RepoScan {
    /// Whether `trusted`, a stored hash, is for exactly this.
    pub(crate) fn is_the(&self, trusted: &str) -> bool {
        [&self.hash, &self.former_hash].into_iter().any(|hash| hash == trusted)
    }
}

/// A remote of the repository, or of a submodule in it, that is a folder on this computer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalRemote {
    /// The key of its address, as the panel names it.
    pub key: String,
    /// None: it is one of a submodule.
    pub name: Option<String>,
    pub folder: String,
}

/// The hooks part of a scan: every file in `<commonDir>/hooks` that is not a ".sample" (on POSIX only the executable ones).
/// What cannot be read (a file, or the list of the folder: git finds a hook by its name) counts as one of its own kind.
/// Returns the keys (`hooks/<name>`, or `hooks`) and the fingerprint lines.
pub fn hook_fingerprints(common_dir: &Path) -> (Vec<String>, Vec<String>) {
    let mut keys = Vec::new();
    let mut prints = Vec::new();
    let hooks = common_dir.join("hooks");
    let listed = std::fs::read_dir(&hooks).and_then(|dir| dir.map(|entry| entry.map(|e| e.file_name())).collect());
    #[cfg_attr(windows, allow(unused_mut))]
    let mut names: Vec<std::ffi::OsString> = match listed {
        Ok(names) => names,
        Err(e) if is_absent(&e) => return (keys, prints),
        Err(_) => return (vec!["hooks".into()], vec!["hooks:unreadable".into()]),
    };
    // libuv lists a folder sorted by strcmp on POSIX; on Windows in the file system's own order, like FindNextFileW.
    #[cfg(not(windows))]
    names.sort_by(|a, b| a.as_encoded_bytes().cmp(b.as_encoded_bytes()));
    for os_name in names {
        let name = os_name.to_string_lossy().into_owned();
        if name.ends_with(".sample") {
            continue;
        }
        let file = hooks.join(&os_name);
        // A link to nothing runs nothing.
        let Ok(info) = std::fs::metadata(&file) else { continue };
        if !info.is_file() || !executable(&info) {
            continue;
        }
        keys.push(format!("hooks/{name}"));
        let Ok(digest) = file_digest(&file) else {
            prints.push(format!("hook:{name}:unreadable"));
            continue;
        };
        prints.push(format!("hook:{name}:{digest}"));
    }
    (keys, prints)
}

/// The remotes that git also takes from the files of its first years, `<commonDir>/remotes/<name>` and `<commonDir>/branches/<name>`.
/// Nothing makes them any more, and `git remote` does not list them, but a push follows one to wherever it leads. Returns the
/// keys (the file) and the fingerprint lines.
pub fn old_remotes(common_dir: &Path) -> (Vec<String>, Vec<String>) {
    let (mut keys, mut prints) = (Vec::new(), Vec::new());
    let mut open: Vec<(PathBuf, String)> = ["branches", "remotes"].map(|kind| (common_dir.join(kind), kind.to_string())).into();
    let mut left = 1000;
    while let Some((path, name)) = open.pop() {
        // Links can lead in circles.
        left -= 1;
        if left == 0 {
            keys.push(name);
            prints.push("remotes:endless".into());
            break;
        }
        // The folder itself: a new repository can have an empty one.
        if !path.is_dir() {
            if !matches!(std::fs::metadata(&path), Err(e) if is_absent(&e)) {
                prints.push(format!("{name}:{}", file_digest(&path).unwrap_or_else(|_| "unreadable".into())));
                keys.push(name);
            }
            continue;
        }
        match std::fs::read_dir(&path).and_then(|dir| dir.collect::<Result<Vec<_>, _>>()) {
            Ok(entries) => {
                open.extend(entries.into_iter().map(|e| (e.path(), format!("{name}/{}", e.file_name().to_string_lossy()))))
            }
            Err(_) => {
                prints.push(format!("{name}:unreadable"));
                keys.push(name);
            }
        }
    }
    (keys, prints)
}

/// Whether the error says that there is no such folder.
fn is_absent(error: &std::io::Error) -> bool {
    matches!(error.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory)
}

/// The hooks of the folder `core.hooksPath` names (`folder`, `shown` as the configuration writes it). A folder `_` holds only
/// what starts the scripts of the folder above it (husky), so those count too, unless that is the repository itself. All files,
/// executable or not: some are read by others. A file that cannot be read counts as one of its own kind, never as none.
pub fn configured_hooks(root: &Path, folder: &Path, shown: &str) -> (Vec<String>, Vec<String>) {
    let (mut keys, mut prints) = (Vec::new(), Vec::new());
    let shown = shown.replace('\\', "/");
    let shown = shown.trim_end_matches('/');
    let is_wrapped = folder.file_name().is_some_and(|name| name == "_");
    let above = folder.parent().filter(|above| is_wrapped && *above != root);
    let above = above.map(|above| (above, shown.strip_suffix("/_").unwrap_or(shown).to_string(), true));
    for (folder, shown, is_named) in [Some((folder, shown.to_string(), above.is_none())), above].into_iter().flatten() {
        let dir = match std::fs::read_dir(folder) {
            Ok(dir) => dir,
            Err(e) => {
                if !is_absent(&e) {
                    prints.push(format!("hooksPath:{shown}/:unreadable"));
                }
                continue;
            }
        };
        for entry in dir {
            let Ok(file) = entry.map(|entry| entry.path()) else {
                prints.push(format!("hooksPath:{shown}/:unreadable"));
                continue;
            };
            let name = file.file_name().unwrap_or_default().to_string_lossy().into_owned();
            if name.ends_with(".sample") || std::fs::metadata(&file).is_ok_and(|info| !info.is_file()) {
                continue;
            }
            let digest = file_digest(&file).unwrap_or_else(|_| "unreadable".into());
            prints.push(format!("hooksPath:{shown}/{name}:{digest}"));
            if is_named {
                keys.push(format!("{shown}/{name}"));
            }
        }
    }
    (keys, prints)
}

/// `sha256` of what is in the file, however large it is.
fn file_digest(file: &Path) -> std::io::Result<String> {
    let mut hasher = Sha256::new();
    let (mut file, mut part) = (std::fs::File::open(file)?, vec![0; 64 * 1024]);
    loop {
        match std::io::Read::read(&mut file, &mut part)? {
            0 => break,
            read => hasher.update(&part[..read]),
        }
    }
    Ok(hasher.finalize().iter().map(|byte| format!("{byte:02x}")).collect())
}

#[cfg(unix)]
fn executable(info: &std::fs::Metadata) -> bool {
    use std::os::unix::fs::PermissionsExt;
    info.permissions().mode() & 0o111 != 0
}

/// On Windows git runs a hook by its shebang, so the executable bit says nothing.
#[cfg(not(unix))]
fn executable(_info: &std::fs::Metadata) -> bool {
    true
}

/// The attributes files of a scan (`<root>/.gitattributes`, `<commonDir>/info/attributes`), each read when it is at most
/// 256 KiB (a missing or unreadable one is skipped).
pub fn attribute_files(root: &str, common_dir: &str) -> Vec<AttributeDriver> {
    let mut out = Vec::new();
    for file in [Path::new(root).join(".gitattributes"), Path::new(common_dir).join("info").join("attributes")] {
        let Ok(info) = std::fs::metadata(&file) else { continue };
        if info.len() > 256 * 1024 {
            continue;
        }
        if let Ok(bytes) = std::fs::read(&file) {
            out.extend(attribute_drivers(&String::from_utf8_lossy(&bytes)));
        }
    }
    out
}

/// The folder an address of a remote names on this computer, against `root`; None for a server, also one of a network path
/// (nothing here may connect to it; git itself refuses a repository there that belongs to somebody else).
pub fn local_remote(root: &str, address: &str) -> Option<String> {
    let folder = if address.get(..7).is_some_and(|scheme| scheme.eq_ignore_ascii_case("file://")) {
        url::Url::parse(address).ok()?.to_file_path().ok()?.to_string_lossy().into_owned()
    } else {
        let is_drive = cfg!(windows) && address.as_bytes().get(1) == Some(&b':');
        // `host:path` and `scheme://`, like git: a colon before the first slash.
        let before = address.split(['/', '\\']).next().unwrap_or("");
        if address.is_empty() || (before.contains(':') && !is_drive) {
            return None;
        }
        address.to_string()
    };
    let folder = crate::paths::resolve(root, &folder);
    (!folder.starts_with(r"\\")).then_some(folder)
}

/// The submodules in the index of `git_dir`, read as git keeps it (`gitformat-index`), however long it is: git itself would
/// list every file for them. None: it is kept in a way that is not known here.
pub fn submodules_in_index(git_dir: &Path, hash_len: usize) -> Option<Vec<String>> {
    let index = match std::fs::read(git_dir.join("index")) {
        Ok(index) => index,
        Err(e) => return is_absent(&e).then(Vec::new),
    };
    let (mut names, shared) = submodules_in(&index, hash_len)?;
    if let Some(shared) = shared {
        // Kept in two files. One that this file says anew has no name here.
        let base = std::fs::read(git_dir.join(format!("sharedindex.{shared}"))).ok()?;
        let (more, None) = submodules_in(&base, hash_len)? else { return None };
        if names.iter().any(String::is_empty) {
            return None;
        }
        names.extend(more);
        names.sort();
        names.dedup();
    }
    Some(names)
}

/// The names of the submodules in the bytes of an index, and the index that it goes on from.
fn submodules_in(index: &[u8], hash_len: usize) -> Option<(Vec<String>, Option<String>)> {
    let number = |at: usize| Some(u32::from_be_bytes(index.get(at..at + 4)?.try_into().ok()?));
    let version = number(4)?;
    if index.get(..4)? != b"DIRC" || !(2..=4).contains(&version) {
        return None;
    }
    const SUBMODULE: u32 = 0o160000;
    let (mut at, mut name, mut found) = (12, Vec::new(), Vec::new());
    for _ in 0..number(8)? {
        let (start, mode) = (at, number(at + 24)?);
        at += 40 + hash_len;
        let is_extended = index.get(at)? & 0x40 != 0;
        at += if is_extended { 4 } else { 2 };
        if version == 4 {
            let mut byte = *index.get(at)?;
            let mut cut = usize::from(byte & 127);
            while byte & 128 != 0 {
                at += 1;
                byte = *index.get(at)?;
                cut = ((cut + 1) << 7) + usize::from(byte & 127);
            }
            at += 1;
            name.truncate(name.len().checked_sub(cut)?);
        } else {
            name.clear();
        }
        let rest = index.get(at..)?;
        let len = rest.iter().position(|byte| *byte == 0)?;
        name.extend_from_slice(&rest[..len]);
        at += len;
        // The end of the name; the older versions fill up to eight bytes.
        at = if version == 4 { at + 1 } else { start + (at - start) / 8 * 8 + 8 };
        if mode == SUBMODULE {
            found.push(String::from_utf8_lossy(&name).into_owned());
        }
    }
    let end = index.len().checked_sub(hash_len)?;
    let mut shared = None;
    while at + 8 <= end {
        let len = number(at + 4)? as usize;
        if index.get(at..at + 4)? == b"link" {
            let base = index.get(at + 8..at + 8 + hash_len)?;
            let is_none = base.iter().all(|byte| *byte == 0);
            let name = base.iter().map(|byte| format!("{byte:02x}")).collect();
            shared = (!is_none).then_some(name);
        }
        at = at.checked_add(8 + len)?;
    }
    (at == end).then_some((found, shared))
}

/// The repository that an address of a remote names: its folder and its git directories, found as git does. None: there is none.
pub fn repository_at(folder: &str) -> Option<(String, crate::GitDirs)> {
    let places = ["/.git", "", ".git/.git", ".git"].map(|end| format!("{folder}{end}"));
    let place = places.into_iter().find(|place| Path::new(place).exists())?;
    let root = place.strip_suffix("/.git").unwrap_or(&place).to_string();
    let link = if Path::new(&place).is_file() { std::fs::read_to_string(&place).ok()? } else { String::new() };
    let git_dir = if link.is_empty() { place } else { linked_git_dir(&root, &link) };
    if !Path::new(&git_dir).join("HEAD").exists() {
        return None;
    }
    let common = std::fs::read_to_string(Path::new(&git_dir).join("commondir")).unwrap_or_default();
    let common_dir = crate::paths::resolve(&git_dir, common.trim_end_matches(['\r', '\n']));
    Some((root, crate::GitDirs { git_dir, common_dir }))
}

/// Where the text of a `.git` file in `root` leads.
fn linked_git_dir(root: &str, link: &str) -> String {
    let to = link.strip_prefix("gitdir:").unwrap_or("").trim_start_matches(' ').trim_end_matches(['\r', '\n']);
    crate::paths::resolve(root, to)
}

/// The fingerprint of the files that hold the configuration of a repository, by what is in them; `outside`: what the user's own
/// files say. None: they cannot be read.
pub fn config_print(dirs: &crate::GitDirs, outside: &str) -> Option<String> {
    let mut all = outside.as_bytes().to_vec();
    for file in [Path::new(&dirs.common_dir).join("config"), Path::new(&dirs.git_dir).join("config.worktree")] {
        let text = match std::fs::read(file) {
            Ok(text) => text,
            Err(e) if is_absent(&e) => Vec::new(),
            Err(_) => return None,
        };
        all.extend((text.len() as u64).to_le_bytes());
        all.extend(text);
    }
    Some(sha256_hex(&all))
}

/// What tells the repository in the folder `root` from another one that takes its place: where its `.git` leads and when that
/// folder was made. Empty: there is no `.git`.
pub fn place_mark(root: &str) -> String {
    let git = Path::new(root).join(".git");
    let Some(real) = crate::paths::realpath_native(&git.to_string_lossy()) else { return String::new() };
    let (link, git_dir) = if git.is_dir() {
        (String::new(), git)
    } else {
        let link = std::fs::read_to_string(&git).unwrap_or_default();
        let to = linked_git_dir(root, &link);
        (link, PathBuf::from(to))
    };
    let common = std::fs::read_to_string(git_dir.join("commondir")).unwrap_or_default();
    let born = std::fs::metadata(&git_dir).and_then(|info| info.created()).ok();
    format!("{real}\0{link}\0{common}\0{born:?}")
}

/// [`place_mark`] with the state of the files a scan reads, without what is in them: a scan is reused only while it is the same.
pub fn scan_mark(root: &str, git_dir: &str, common_dir: &str) -> String {
    let (git_dir, common) = (Path::new(git_dir), Path::new(common_dir));
    let files = [
        common.join("config"),
        git_dir.join("config.worktree"),
        Path::new(root).join(".gitattributes"),
        common.join("info").join("attributes"),
        common.join("hooks"),
    ];
    files.iter().fold(place_mark(root), |mark, file| {
        let state = std::fs::metadata(file).ok().map(|info| (info.modified().ok(), info.len()));
        format!("{mark}\0{state:?}")
    })
}

/// `GitTrustStore`: the repositories the user trusted, canonical root -> fingerprint hash, in git-trust.json.
pub struct TrustStore {
    file: Option<PathBuf>,
    map: Mutex<IndexMap<String, String>>,
}

impl TrustStore {
    /// Loads `file` (None: memory only). A missing or damaged file trusts nothing.
    pub fn new(file: Option<PathBuf>) -> Self {
        let map = file
            .as_deref()
            .and_then(|f| std::fs::read(f).ok())
            .map(|b| entries_of(&String::from_utf8_lossy(&b)))
            .unwrap_or_default();
        Self { file, map: Mutex::new(map) }
    }

    pub fn file(&self) -> Option<&Path> {
        self.file.as_deref()
    }

    fn key(root: &str) -> String {
        crate::paths::canonical_path(root)
    }

    pub fn get(&self, root: &str) -> Option<String> {
        self.map.lock().get(&Self::key(root)).cloned()
    }

    /// The key of the repository in `folder` that the one in `root` pushes to. It is trusted for that one only.
    fn remote_key(root: &str, folder: &str) -> String {
        format!("{}|{}", Self::key(root), Self::key(folder))
    }

    pub fn get_remote(&self, root: &str, folder: &str) -> Option<String> {
        self.map.lock().get(&Self::remote_key(root, folder)).cloned()
    }

    pub fn set_remote(&self, root: &str, folder: &str, hash: &str) {
        let key = Self::remote_key(root, folder);
        let mut map = self.map.lock();
        map.insert(key, hash.to_string());
        self.save(&store_text(&map));
    }

    /// Like 1.1.4 (the map update and the synchronous write are one step on the JS thread), the file is written while the map
    /// lock is held, so concurrent grants and revokes reach the disk in the order they changed the map and the file matches it.
    pub fn set(&self, root: &str, hash: &str) {
        let key = Self::key(root);
        let mut map = self.map.lock();
        map.insert(key, hash.to_string());
        self.save(&store_text(&map));
    }

    pub fn delete(&self, root: &str) {
        let key = Self::key(root);
        let mut map = self.map.lock();
        let (before, of_remotes) = (map.len(), format!("{key}|"));
        map.retain(|name, _| *name != key && !name.starts_with(&of_remotes));
        if map.len() == before {
            return;
        }
        self.save(&store_text(&map));
    }

    /// The remembered entries in their order.
    pub fn entries(&self) -> Vec<(String, String)> {
        self.map.lock().iter().map(|(k, v)| (k.clone(), v.clone())).collect()
    }

    fn save(&self, text: &str) {
        let Some(file) = &self.file else { return };
        // A failed write: trust then lasts until the app closes.
        if let Some(dir) = file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = unimux_core::atomic_write::atomic_write(file, text.as_bytes(), &Default::default());
    }
}

/// What the constructor of GitTrustStore keeps of a file's text: `JSON.parse`, then the string values of
/// `Object.entries(parsed)` of an object or array (in JS key order).
pub fn entries_of(text: &str) -> IndexMap<String, String> {
    let mut map = IndexMap::new();
    match unimux_core::js_json::parse(text) {
        Ok(Value::Object(o)) => {
            for (k, v) in o {
                if let Value::String(s) = v {
                    map.insert(k, s);
                }
            }
        }
        Ok(Value::Array(items)) => {
            for (i, v) in items.into_iter().enumerate() {
                if let Value::String(s) = v {
                    map.insert(i.to_string(), s);
                }
            }
        }
        _ => {}
    }
    map
}

/// `JSON.stringify(Object.fromEntries(map), null, 2)`.
pub fn store_text(map: &IndexMap<String, String>) -> String {
    let mut object = serde_json::Map::new();
    for (k, v) in map {
        object.insert(k.clone(), Value::String(v.clone()));
    }
    unimux_core::js_json::order_map_like_js(&mut object);
    unimux_core::js_json::stringify_pretty(&Value::Object(object), 2)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hash_of_an_empty_scan() {
        // sha256("[]")
        assert_eq!(fingerprint_hash(&mut []), "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945");
    }

    #[test]
    fn store_text_puts_index_keys_first() {
        let mut map = IndexMap::new();
        map.insert("d:/a".to_string(), "x".to_string());
        map.insert("7".to_string(), "y".to_string());
        assert_eq!(store_text(&map), "{\n  \"7\": \"y\",\n  \"d:/a\": \"x\"\n}");
        assert_eq!(store_text(&IndexMap::new()), "{}");
    }

    #[test]
    fn concurrent_grants_and_revokes_leave_the_file_equal_to_the_map() {
        let dir = tempfile::tempdir().expect("temp dir");
        for round in 0..60 {
            let file = dir.path().join(format!("git-trust-{round}.json"));
            let store = std::sync::Arc::new(TrustStore::new(Some(file.clone())));
            store.set("D:/keep", "k");
            let threads: Vec<_> = (0..6)
                .map(|i| {
                    let s = store.clone();
                    std::thread::spawn(move || {
                        s.set(&format!("D:/repo{i}"), "h");
                        if i % 2 == 0 {
                            s.delete(&format!("D:/repo{i}"));
                        }
                        if i == 5 {
                            s.delete("D:/keep");
                        }
                    })
                })
                .collect();
            for t in threads {
                t.join().expect("thread");
            }
            let reloaded = TrustStore::new(Some(file));
            assert_eq!(reloaded.entries(), store.entries(), "round {round}");
            assert_eq!(store.entries().len(), 3, "round {round}");
        }
    }

    #[test]
    fn loads_like_json_parse() {
        assert!(entries_of("\u{feff}{\"a\":\"b\"}").is_empty());
        assert_eq!(
            entries_of("{\"a\":\"b\",\"c\":5,\"a\":\"z\"}").into_iter().collect::<Vec<_>>(),
            [("a".to_string(), "z".to_string())]
        );
        assert_eq!(entries_of("[\"x\",1]").into_iter().collect::<Vec<_>>(), [("0".to_string(), "x".to_string())]);
        assert!(entries_of("\"x\"").is_empty());
        assert!(entries_of("not json").is_empty());
    }
}
