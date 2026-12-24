//! How a secret looks: by the name of its value, or by its beginning. Its TS twin is a part of
//! `src/shared/secretMask.ts`.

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
/// The shortest text that counts as such a key.
const MIN_KEY: usize = 12;

/// Whether the value of `name` (`--api-key`, `DB_PASSWORD`, `X-Auth`) is a secret.
pub fn is_secret_name(name: &str) -> bool {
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

/// Whether the option `name`, without its dashes, takes no value.
pub fn is_switch(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    SWITCH_STARTS.iter().any(|start| name.starts_with(start))
}

/// Whether `word`, which begins with `-p`, is an option of its own (`-port`) and no password behind `-p`.
pub fn is_p_option(word: &str) -> bool {
    let name = word.trim_start_matches('-').split(|c: char| !c.is_ascii_alphabetic()).next().unwrap_or_default();
    P_OPTIONS.iter().any(|option| *option == name || name.strip_suffix('s') == Some(*option))
}

/// Whether `word` begins like a well-known key and is as long as one.
pub fn has_key_start(word: &str) -> bool {
    let is_mixed = word.bytes().any(|b| b.is_ascii_digit() || b.is_ascii_uppercase());
    word.len() >= MIN_KEY && is_mixed && KEY_STARTS.iter().any(|s| word.starts_with(s))
}
