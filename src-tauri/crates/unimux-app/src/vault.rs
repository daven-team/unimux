//! The secret vault of provider (and, plan 09, MCP server) environment variables (1.3.0, plan 04 PR-3a).
//!
//! One file per vault, `{ "version": 1, "owners": { "<owner>": { "<NAME>": "<base64 of the encrypted value>" } } }`, written
//! atomically (a temp file, then a rename). The owner is a provider id (`<data>/providers/vault.json`) or an MCP server id
//! (`<data>/mcp-servers/vault.json`).
//!
//! - Values are encrypted with the app's safeStorage (DPAPI / Keychain) before they reach the file or the memory of this
//!   store; nothing ever holds a plaintext value except [`SecretVault::env_for`], whose decrypted values stay in `Zeroizing`
//!   until they are copied into the env vector a spawn needs. Without a usable cipher `set` fails: there is no plaintext
//!   fallback, ever.
//! - A file with `version > 1` is read-only: `set` fails and the file is left untouched; `names` / `env_for` still read the
//!   owners they understand.
//! - Values are never logged, never echoed and never put in an error message: the errors are the fixed words `name`,
//!   `value`, `full` and `vault`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use parking_lot::Mutex;
use serde_json::{Map, Value, json};
use unimux_core::atomic_write::{AtomicWriteOptions, atomic_write};
use unimux_oscrypt::{SafeCipher, SafeStorage};

/// The file format this build writes.
const VERSION: u64 = 1;
/// Longest env name (`^[A-Za-z_][A-Za-z0-9_]{0,127}$`).
const MAX_NAME: usize = 128;
/// Most names one owner keeps.
pub const MAX_NAMES: usize = 32;
/// Longest value in bytes (UTF-8).
pub const MAX_VALUE: usize = 8192;

/// `^[A-Za-z_][A-Za-z0-9_]{0,127}$`
pub fn is_secret_name(name: &str) -> bool {
    let b = name.as_bytes();
    (1..=MAX_NAME).contains(&b.len())
        && (b[0].is_ascii_alphabetic() || b[0] == b'_')
        && b[1..].iter().all(|&c| c.is_ascii_alphanumeric() || c == b'_')
}

/// What the store keeps in memory: the encrypted values (base64), never plaintext.
#[derive(Default)]
struct VaultFile {
    /// The file on disk has a newer format than this build knows: it is never written.
    read_only: bool,
    owners: BTreeMap<String, BTreeMap<String, String>>,
}

/// The owners of a parsed file that this build understands (a name that is no env name or a value that is no string is
/// skipped; an owner without names is dropped).
fn owners_of(json: &Value) -> BTreeMap<String, BTreeMap<String, String>> {
    let mut owners = BTreeMap::new();
    let Some(map) = json.get("owners").and_then(Value::as_object) else { return owners };
    for (owner, names) in map {
        let Some(names) = names.as_object() else { continue };
        let kept: BTreeMap<String, String> = names
            .iter()
            .filter(|(name, _)| is_secret_name(name))
            .filter_map(|(name, value)| value.as_str().map(|v| (name.clone(), v.to_string())))
            .take(MAX_NAMES)
            .collect();
        if !owner.is_empty() && !kept.is_empty() {
            owners.insert(owner.clone(), kept);
        }
    }
    owners
}

/// The file at `path`: missing or unreadable is an empty, writable vault; `version > 1` is read-only.
fn load(path: &Path) -> VaultFile {
    let Ok(text) = std::fs::read_to_string(path) else { return VaultFile::default() };
    let Ok(json) = serde_json::from_str::<Value>(&text) else { return VaultFile::default() };
    match json.get("version").and_then(Value::as_u64) {
        Some(VERSION) => VaultFile { read_only: false, owners: owners_of(&json) },
        Some(v) if v > VERSION => VaultFile { read_only: true, owners: owners_of(&json) },
        _ => VaultFile::default(),
    }
}

fn file_text(owners: &BTreeMap<String, BTreeMap<String, String>>) -> String {
    let owners: Map<String, Value> = owners
        .iter()
        .map(|(owner, names)| {
            let names: Map<String, Value> = names.iter().map(|(n, v)| (n.clone(), Value::String(v.clone()))).collect();
            (owner.clone(), Value::Object(names))
        })
        .collect();
    let mut text = serde_json::to_string_pretty(&json!({ "version": VERSION, "owners": owners })).unwrap_or_default();
    text.push('\n');
    text
}

pub struct SecretVault {
    path: PathBuf,
    cipher: Arc<dyn SafeCipher>,
    file: Mutex<VaultFile>,
}

impl std::fmt::Debug for SecretVault {
    /// The path only: not even the encrypted values.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SecretVault").field("path", &self.path).finish_non_exhaustive()
    }
}

impl SecretVault {
    /// The vault at `path` with the app's safeStorage. The file is read here; the key is opened on the first `set` or
    /// `env_for` only (lazy Keychain access).
    pub fn open(path: PathBuf, storage: Arc<SafeStorage>) -> SecretVault {
        Self::with_cipher(path, storage as Arc<dyn SafeCipher>)
    }

    /// The vault at `path` with any cipher (tests, plan 09).
    pub fn with_cipher(path: PathBuf, cipher: Arc<dyn SafeCipher>) -> SecretVault {
        let file = Mutex::new(load(&path));
        SecretVault { path, cipher, file }
    }

    /// Saves (`Some`) or removes (`None`) the secret `name` of `owner`. Names compare ignoring case (Windows env names do):
    /// a new value replaces the stored name whatever its case. Errors: `name` (no env name), `value` (longer than 8192
    /// bytes), `full` (32 names already), `vault` (no usable cipher, a newer file, encryption or the write failed).
    /// Removing needs no cipher: it never writes a value.
    pub fn set(&self, owner: &str, name: &str, value: Option<&str>) -> Result<(), String> {
        if !is_secret_name(name) {
            return Err("name".to_string());
        }
        if owner.is_empty() {
            return Err("vault".to_string());
        }
        if value.is_some_and(|v| v.len() > MAX_VALUE) {
            return Err("value".to_string());
        }
        let mut file = self.file.lock();
        if file.read_only {
            return Err("vault".to_string());
        }
        let mut owners = file.owners.clone();
        let names = owners.entry(owner.to_string()).or_default();
        let existing = names.keys().find(|n| n.eq_ignore_ascii_case(name)).cloned();
        match value {
            None => {
                let Some(existing) = existing else { return Ok(()) };
                names.remove(&existing);
            }
            Some(value) => {
                if existing.is_none() && names.len() >= MAX_NAMES {
                    return Err("full".to_string());
                }
                if !self.cipher.available() {
                    return Err("vault".to_string());
                }
                let secret = self.cipher.encrypt_base64(value).map_err(|_| "vault".to_string())?;
                if let Some(existing) = existing {
                    names.remove(&existing);
                }
                names.insert(name.to_string(), secret);
            }
        }
        if names.is_empty() {
            owners.remove(owner);
        }
        self.write(&owners).map_err(|_| "vault".to_string())?;
        file.owners = owners;
        Ok(())
    }

    /// Everyone who has a secret, sorted.
    pub fn owners(&self) -> Vec<String> {
        self.file.lock().owners.keys().cloned().collect()
    }

    /// The names `owner` has, sorted; never the values.
    pub fn names(&self, owner: &str) -> Vec<String> {
        self.file.lock().owners.get(owner).map(|names| names.keys().cloned().collect()).unwrap_or_default()
    }

    /// The decrypted secrets of `owner` for a spawn's environment, sorted by name. A value that does not decrypt (another
    /// machine's key, a damaged file) is left out. Never logged.
    pub fn env_for(&self, owner: &str) -> Vec<(String, String)> {
        let encrypted: Vec<(String, String)> = self
            .file
            .lock()
            .owners
            .get(owner)
            .map(|n| n.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
            .unwrap_or_default();
        encrypted
            .into_iter()
            .filter_map(|(name, secret)| {
                let plain = self.cipher.decrypt_base64(&secret).ok()?;
                Some((name, plain.as_str().to_string()))
            })
            .collect()
    }

    fn write(&self, owners: &BTreeMap<String, BTreeMap<String, String>>) -> std::io::Result<()> {
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let options = AtomicWriteOptions { mode: Some(0o600), ..AtomicWriteOptions::default() };
        atomic_write(&self.path, file_text(owners).as_bytes(), &options)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use unimux_oscrypt::{Error, SafeCipher, Storage};
    use zeroize::Zeroizing;

    struct HexCipher {
        on: bool,
    }
    impl SafeCipher for HexCipher {
        fn storage(&self) -> Storage {
            if self.on { Storage::Dpapi } else { Storage::Unavailable }
        }
        fn encrypt(&self, text: &str) -> Result<Vec<u8>, Error> {
            Ok(text.bytes().map(|b| format!("{b:02x}")).collect::<String>().into_bytes())
        }
        fn decrypt(&self, blob: &[u8]) -> Result<Zeroizing<String>, Error> {
            let s = String::from_utf8_lossy(blob);
            Ok(Zeroizing::new(
                String::from_utf8((0..s.len() / 2).map(|i| u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).unwrap()).collect())
                    .unwrap(),
            ))
        }
    }

    #[test]
    fn vault_file_never_holds_plaintext() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("providers").join("vault.json");
        let v = SecretVault::with_cipher(path.clone(), Arc::new(HexCipher { on: true }));
        v.set("grok", "XAI_API_KEY", Some("xai-SECRET-123")).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(!text.contains("xai-SECRET-123"));
        let parsed: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(parsed["version"], 1);
        let again = SecretVault::with_cipher(path, Arc::new(HexCipher { on: true }));
        assert_eq!(again.names("grok"), ["XAI_API_KEY"]);
        assert_eq!(again.env_for("grok"), [("XAI_API_KEY".to_string(), "xai-SECRET-123".to_string())]);
        again.set("grok", "XAI_API_KEY", None).unwrap();
        assert!(again.names("grok").is_empty());
    }

    #[test]
    fn unavailable_cipher_and_newer_files_refuse_writes() {
        let dir = tempfile::tempdir().unwrap();
        let off = SecretVault::with_cipher(dir.path().join("a.json"), Arc::new(HexCipher { on: false }));
        assert_eq!(off.set("grok", "XAI_API_KEY", Some("x")), Err("vault".to_string()));
        let newer = dir.path().join("b.json");
        std::fs::write(&newer, r#"{"version":2,"owners":{}}"#).unwrap();
        let v = SecretVault::with_cipher(newer.clone(), Arc::new(HexCipher { on: true }));
        assert_eq!(v.set("grok", "XAI_API_KEY", Some("x")), Err("vault".to_string()));
        assert_eq!(std::fs::read_to_string(newer).unwrap(), r#"{"version":2,"owners":{}}"#);
        let fresh = SecretVault::with_cipher(dir.path().join("c.json"), Arc::new(HexCipher { on: true }));
        assert_eq!(fresh.set("grok", "bad name", Some("x")), Err("name".to_string()));
    }

    #[test]
    fn limits_case_and_empty_owners() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("vault.json");
        let v = SecretVault::with_cipher(path.clone(), Arc::new(HexCipher { on: true }));
        assert_eq!(v.set("grok", "K", Some(&"x".repeat(MAX_VALUE + 1))), Err("value".to_string()));
        v.set("grok", "K", Some(&"x".repeat(MAX_VALUE))).unwrap();
        assert_eq!(v.set("grok", &"A".repeat(129), Some("x")), Err("name".to_string()));
        for i in 1..MAX_NAMES {
            v.set("grok", &format!("N{i}"), Some("v")).unwrap();
        }
        assert_eq!(v.set("grok", "ONE_MORE", Some("v")), Err("full".to_string()));
        // Same name in another case replaces the stored one (Windows env names ignore case).
        v.set("grok", "k", Some("new")).unwrap();
        assert_eq!(v.names("grok").len(), MAX_NAMES);
        assert!(v.env_for("grok").contains(&("k".to_string(), "new".to_string())));
        for name in v.names("grok") {
            v.set("grok", &name, None).unwrap();
        }
        let parsed: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(parsed, serde_json::json!({ "version": 1, "owners": {} }), "an owner without names is removed");
        // Removing needs no cipher; a newer file still answers its names.
        let off = SecretVault::with_cipher(path, Arc::new(HexCipher { on: false }));
        assert_eq!(off.set("grok", "GONE", None), Ok(()));
        let newer = dir.path().join("newer.json");
        std::fs::write(&newer, r#"{"version":3,"owners":{"grok":{"XAI_API_KEY":"NmI="}}}"#).unwrap();
        let ro = SecretVault::with_cipher(newer, Arc::new(HexCipher { on: true }));
        assert_eq!(ro.names("grok"), ["XAI_API_KEY"]);
        assert_eq!(ro.env_for("grok"), [("XAI_API_KEY".to_string(), "k".to_string())]);
        assert_eq!(ro.set("grok", "XAI_API_KEY", None), Err("vault".to_string()));
    }
}
