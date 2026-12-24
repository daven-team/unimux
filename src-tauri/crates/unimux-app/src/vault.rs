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
//! - Only a file that is not there is an empty vault. One that cannot be read now (another program holds it) is read again on
//!   the next call (only the first read and `set` wait for it) and never written over: `set` fails with `unread`. A damaged one is moved to `<file>.bak-<time>` first.
//!   [`tell`] says both to the user.
//! - Values are never logged, never echoed and never put in an error message: the errors are the fixed words `name`,
//!   `value`, `full`, `vault` and `unread`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use parking_lot::{Mutex, MutexGuard};
use serde_json::{Map, Value, json};
use unimux_core::atomic_write::{AtomicWriteOptions, atomic_write, is_transient};
use unimux_core::i18n::translate;
use unimux_core::json_file::backup_path;
use unimux_oscrypt::{SafeCipher, SafeStorage};

use crate::context::AppContext;

/// The file format this build writes.
const VERSION: u64 = 1;
/// Longest env name (`^[A-Za-z_][A-Za-z0-9_]{0,127}$`).
const MAX_NAME: usize = 128;
/// Most names one owner keeps.
pub const MAX_NAMES: usize = 32;
/// Longest value in bytes (UTF-8).
pub const MAX_VALUE: usize = 8192;

/// Polish message keys of [`tell`].
const UNREAD: &str = "Nie udało się odczytać zapisanych sekretów: plik {file} jest niedostępny. Niczego w nim nie zmieniono. Zamknij program, który go używa, i spróbuj ponownie.";
const DAMAGED: &str = "Plik z zapisanymi sekretami był uszkodzony. Jego kopia to {file}. Wpisz sekrety ponownie.";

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
    access: Access,
    owners: BTreeMap<String, BTreeMap<String, String>>,
    /// What the user has to hear about the file, until it was told.
    problem: Option<(&'static str, PathBuf)>,
}

#[derive(Default, Clone, Copy, PartialEq, Eq)]
enum Access {
    #[default]
    Writable,
    /// The file on disk has a newer format than this build knows: it is never written.
    ReadOnly,
    /// The file is there but could not be read: what it holds is not known, so it is never written.
    Unread,
}

/// The file cannot be read now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Unread;

/// The secrets of an owner: those with their values, and the names of those that do not decrypt.
#[derive(Default)]
pub struct Secrets {
    pub values: Vec<(String, String)>,
    pub unreadable: Vec<String>,
    /// The key store of the system gives no key in this run: the values may be fine.
    pub is_locked: bool,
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

/// The file at `path`: a missing one is an empty, writable vault, and so is a damaged one once it was moved aside;
/// `version > 1` is read-only. `read` is [`read_patiently`] or one try.
fn load(path: &Path, read: impl Fn(&Path) -> std::io::Result<Vec<u8>>) -> VaultFile {
    let unread = || VaultFile { access: Access::Unread, problem: Some((UNREAD, path.to_path_buf())), ..VaultFile::default() };
    let bytes = match read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return VaultFile::default(),
        Err(_) => return unread(),
    };
    let json = serde_json::from_slice::<Value>(&bytes).unwrap_or_default();
    match json.get("version").and_then(Value::as_u64) {
        Some(VERSION) => VaultFile { owners: owners_of(&json), ..VaultFile::default() },
        Some(v) if v > VERSION => VaultFile { access: Access::ReadOnly, owners: owners_of(&json), problem: None },
        _ => {
            let backup = backup_path(path);
            match std::fs::rename(path, &backup) {
                Ok(()) => VaultFile { problem: Some((DAMAGED, backup)), ..VaultFile::default() },
                Err(_) => unread(),
            }
        }
    }
}

/// A virus scanner or a backup holds a file for a moment: this waits up to 300 ms for it.
fn read_patiently(path: &Path) -> std::io::Result<Vec<u8>> {
    let mut wait = Duration::from_millis(20);
    for _ in 0..4 {
        match std::fs::read(path) {
            Err(e) if is_transient(&e) => std::thread::sleep(wait),
            result => return result,
        }
        wait *= 2;
    }
    std::fs::read(path)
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
        let file = Mutex::new(load(&path, read_patiently));
        SecretVault { path, cipher, file }
    }

    /// Saves (`Some`) or removes (`None`) the secret `name` of `owner`. Names compare ignoring case (Windows env names do):
    /// a new value replaces the stored name whatever its case. Errors: `name` (no env name), `value` (longer than 8192
    /// bytes), `full` (32 names already), `vault` (no usable cipher, a newer file, encryption or the write failed), `unread`
    /// (the file is there but cannot be read).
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
        let mut file = self.current(read_patiently);
        match file.access {
            Access::Writable => {}
            Access::ReadOnly => return Err("vault".to_string()),
            Access::Unread => return Err("unread".to_string()),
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

    /// The file as it was read last; one that could not be read is tried once more, without waiting: cells, threads and the
    /// list of the providers ask often.
    fn now(&self) -> MutexGuard<'_, VaultFile> {
        self.current(|path| std::fs::read(path))
    }

    fn current(&self, read: impl Fn(&Path) -> std::io::Result<Vec<u8>>) -> MutexGuard<'_, VaultFile> {
        let mut file = self.file.lock();
        if file.access == Access::Unread {
            let next = load(&self.path, read);
            // The user heard about it already, or will.
            let problem = if next.access == Access::Unread { file.problem.take() } else { next.problem };
            *file = VaultFile { problem, ..next };
        }
        file
    }

    /// Everyone who has a secret, sorted.
    pub fn owners(&self) -> Vec<String> {
        self.now().owners.keys().cloned().collect()
    }

    /// The names of every owner, for a caller that asks about many.
    pub fn all_names(&self) -> BTreeMap<String, Vec<String>> {
        self.now().owners.iter().map(|(owner, names)| (owner.clone(), names.keys().cloned().collect())).collect()
    }

    /// The names `owner` has, sorted; never the values.
    pub fn names(&self, owner: &str) -> Vec<String> {
        self.read_names(owner).unwrap_or_default()
    }

    /// [`Self::names`], or that the file cannot be read.
    pub fn read_names(&self, owner: &str) -> Result<Vec<String>, Unread> {
        let file = self.now();
        if file.access == Access::Unread {
            return Err(Unread);
        }
        Ok(file.owners.get(owner).map(|names| names.keys().cloned().collect()).unwrap_or_default())
    }

    /// The decrypted secrets of `owner` for a spawn's environment, sorted by name. A value that does not decrypt (another
    /// machine's key, a damaged file) is left out. Never logged.
    pub fn env_for(&self, owner: &str) -> Vec<(String, String)> {
        self.secrets_of(owner).unwrap_or_default().values
    }

    /// [`Self::env_for`] with the names of what did not decrypt, or that the file cannot be read.
    pub fn secrets_of(&self, owner: &str) -> Result<Secrets, Unread> {
        let encrypted: Vec<(String, String)> = {
            let file = self.now();
            if file.access == Access::Unread {
                return Err(Unread);
            }
            file.owners.get(owner).map(|n| n.iter().map(|(k, v)| (k.clone(), v.clone())).collect()).unwrap_or_default()
        };
        let mut secrets = Secrets::default();
        for (name, secret) in encrypted {
            match self.cipher.decrypt_base64(&secret) {
                Ok(plain) => secrets.values.push((name, plain.as_str().to_string())),
                Err(e) => {
                    secrets.is_locked |= e == unimux_oscrypt::Error::Unavailable;
                    secrets.unreadable.push(name);
                }
            }
        }
        Ok(secrets)
    }

    /// What is wrong with the file, once: the message key and the file it names. `again` repeats that it cannot be read.
    fn take_problem(&self, again: bool) -> Option<(&'static str, PathBuf)> {
        let mut file = self.file.lock();
        let problem = file.problem.take();
        problem.or_else(|| (again && file.access == Access::Unread).then(|| (UNREAD, self.path.clone())))
    }

    fn write(&self, owners: &BTreeMap<String, BTreeMap<String, String>>) -> std::io::Result<()> {
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let options = AtomicWriteOptions { mode: Some(0o600), ..AtomicWriteOptions::default() };
        atomic_write(&self.path, file_text(owners).as_bytes(), &options)
    }
}

/// Tells the user in a toast when the file of the vault could not be read or was damaged: once, or with `again` (the user
/// tried to save something) every time while it cannot be read. `cell`: the cell that starts, whose window shows it.
pub fn tell(ctx: &AppContext, cell: Option<&str>, vault: &SecretVault, again: bool) {
    if let Some((key, file)) = vault.take_problem(again) {
        ctx.cell_notice(cell, &translate(&crate::lifecycle::language(ctx), key, &[("file", &file.to_string_lossy())]));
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
        assert_eq!(again.all_names(), BTreeMap::from([("grok".to_string(), vec!["XAI_API_KEY".to_string()])]));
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

    const FILE: &str = r#"{"version":1,"owners":{"grok":{"XAI_API_KEY":"NmI="}}}"#;

    #[test]
    fn a_file_that_cannot_be_read_is_never_written_over() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("vault.json");
        // A folder in its place cannot be read, on any system.
        std::fs::create_dir(&path).unwrap();
        let v = SecretVault::with_cipher(path.clone(), Arc::new(HexCipher { on: true }));
        assert_eq!(v.set("codex", "K", Some("x")), Err("unread".to_string()));
        assert_eq!(v.set("codex", "K", None), Err("unread".to_string()));
        assert!(v.names("grok").is_empty() && v.env_for("grok").is_empty());
        assert_eq!((v.read_names("grok"), v.secrets_of("grok").err()), (Err(Unread), Some(Unread)));
        assert_eq!(v.take_problem(false), Some((UNREAD, path.clone())));
        assert_eq!((v.take_problem(false), v.take_problem(true)), (None, Some((UNREAD, path.clone()))));

        // The file can be read again: nothing of it is lost.
        std::fs::remove_dir(&path).unwrap();
        std::fs::write(&path, FILE).unwrap();
        v.set("codex", "K", Some("x")).unwrap();
        assert_eq!(v.take_problem(true), None);
        let again = SecretVault::with_cipher(path, Arc::new(HexCipher { on: true }));
        assert_eq!(again.owners(), ["codex", "grok"]);
    }

    #[test]
    fn asking_a_file_that_cannot_be_read_does_not_wait() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("vault.json");
        std::fs::create_dir(&path).unwrap();
        let v = SecretVault::with_cipher(path, Arc::new(HexCipher { on: true }));
        let started = std::time::Instant::now();
        for _ in 0..50 {
            assert!(v.names("grok").is_empty() && v.all_names().is_empty() && v.secrets_of("grok").is_err());
        }
        // One wait for the file is 300 ms: these would be 45 s.
        assert!(started.elapsed() < Duration::from_secs(5), "{:?}", started.elapsed());
    }

    #[cfg(windows)]
    #[test]
    fn a_file_another_program_holds_is_read_once_it_is_free() {
        use std::os::windows::fs::OpenOptionsExt as _;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("vault.json");
        std::fs::write(&path, FILE).unwrap();
        let held = std::fs::OpenOptions::new().read(true).share_mode(0).open(&path).unwrap();
        let v = SecretVault::with_cipher(path.clone(), Arc::new(HexCipher { on: true }));
        assert_eq!(v.set("codex", "K", Some("x")), Err("unread".to_string()));
        drop(held);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), FILE);
        assert_eq!(v.names("grok"), ["XAI_API_KEY"]);
    }

    #[test]
    fn a_damaged_file_is_kept_beside_the_new_one() {
        for damaged in [r#"{"version":1,"own"#, "", r#"{"owners":{}}"#] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("vault.json");
            std::fs::write(&path, damaged).unwrap();
            let v = SecretVault::with_cipher(path.clone(), Arc::new(HexCipher { on: true }));
            v.set("grok", "K", Some("x")).unwrap();
            let (key, backup) = v.take_problem(false).unwrap();
            assert_eq!((key, std::fs::read_to_string(&backup).unwrap().as_str()), (DAMAGED, damaged));
            assert!(backup != path && v.take_problem(true).is_none());
        }
    }

    #[test]
    fn a_missing_file_is_an_empty_vault_without_a_word() {
        let dir = tempfile::tempdir().unwrap();
        let v = SecretVault::with_cipher(dir.path().join("none").join("vault.json"), Arc::new(HexCipher { on: true }));
        assert_eq!((v.read_names("grok"), v.take_problem(true)), (Ok(Vec::new()), None));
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
