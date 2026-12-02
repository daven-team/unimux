//! Who is signed in to Claude Code, for the account roles (ports of `readSignedInClaudeIdentity`, `claudeLoginPresence` and
//! the expiry part of `readClaudeCredentials` of src/main/usage/credentials.ts, as A3's reconcile and migration use them).

use std::io;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};
use unimux_core::js_json;

use crate::identity::{AccountIdentity, LiveIdentityUnknown, identity_fields, read_live_claude_identity_with};
use crate::js;
use crate::store::ManagedAccount;

/// `ClaudeLoginPresence`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoginPresence {
    Present,
    Absent,
    Unknown,
}

/// `<CLAUDE_CONFIG_DIR or ~/.claude>/.credentials.json`.
fn credentials_path(config_dir: Option<&str>, home: &Path) -> PathBuf {
    match config_dir.map(js::trim).filter(|d| !d.is_empty()) {
        Some(d) => Path::new(d).join(".credentials.json"),
        None => home.join(".claude").join(".credentials.json"),
    }
}

/// 1.2.7: the live login's refresh token (`<CLAUDE_CONFIG_DIR or ~/.claude>/.credentials.json`) for the renewal's
/// live-login gate. A missing file or one without a refresh token is `Absent`; a read error or a file that does not parse
/// is `Unknown`.
pub fn live_refresh_token(
    config_dir: Option<&str>,
    home: &Path,
    read: &mut dyn FnMut(&Path) -> io::Result<String>,
) -> crate::refresh::renew::LiveToken {
    use crate::refresh::renew::LiveToken;
    let raw = match read(&credentials_path(config_dir, home)) {
        Ok(raw) => raw,
        Err(e) if matches!(e.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory) => return LiveToken::Absent,
        Err(_) => return LiveToken::Unknown,
    };
    match js_json::parse(&raw) {
        Ok(Value::Object(m)) => js::record(m.get("claudeAiOauth"))
            .and_then(|o| o.get("refreshToken"))
            .and_then(Value::as_str)
            .filter(|t| !t.is_empty())
            .map_or(LiveToken::Absent, |t| LiveToken::Token(t.to_string())),
        _ => LiveToken::Unknown,
    }
}

/// `claudeLoginPresence`: whether a Claude login is stored next to the config (the environment token counts as one). A file
/// that cannot be read right now or does not parse is `Unknown`.
pub fn claude_login_presence(
    env_token: Option<&str>,
    config_dir: Option<&str>,
    home: &Path,
    read: &mut dyn FnMut(&Path) -> io::Result<String>,
) -> LoginPresence {
    if env_token.map(js::trim).is_some_and(|t| !t.is_empty()) {
        return LoginPresence::Present;
    }
    let raw = match read(&credentials_path(config_dir, home)) {
        Ok(raw) => raw,
        Err(e) if matches!(e.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory) => return LoginPresence::Absent,
        Err(_) => return LoginPresence::Unknown,
    };
    match js_json::parse(&raw) {
        Ok(Value::Object(m)) => {
            if js::record(m.get("claudeAiOauth")).is_some() {
                LoginPresence::Present
            } else {
                LoginPresence::Absent
            }
        }
        _ => LoginPresence::Unknown,
    }
}

/// `readSignedInClaudeIdentity`: `~/.claude.json` alone does not make a login (Claude Desktop and an earlier sign-in leave an
/// `oauthAccount` there while `~/.claude/.credentials.json` holds no Claude login): such an identity is nobody signed in.
/// `Err` when either file cannot be read right now. On macOS the login is in the Keychain, so the config file decides there.
pub fn read_signed_in_claude_identity(
    env_token: Option<&str>,
    config_dir: Option<&str>,
    home: &Path,
    darwin: bool,
    read: &mut dyn FnMut(&Path) -> io::Result<String>,
) -> Result<Option<AccountIdentity>, LiveIdentityUnknown> {
    let identity = read_live_claude_identity_with(config_dir, home, read)?;
    if identity.is_none() || darwin {
        return Ok(identity);
    }
    match claude_login_presence(env_token, config_dir, home, read) {
        LoginPresence::Unknown => Err(LiveIdentityUnknown),
        LoginPresence::Present => Ok(identity),
        LoginPresence::Absent => Ok(None),
    }
}

/// The account ids Claude Code (2.1.33x on) stores in the login itself, next to the tokens (`claudeAiOauth.accountUuid` and
/// `organizationUuid`). Unlike `oauthAccount` in `.claude.json`, which another program (Claude Desktop's Code tab) may
/// rewrite to another account while the login stays, these belong to the tokens. Holds no token.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoginIds {
    pub account_uuid: String,
    pub organization_uuid: Option<String>,
}

impl LoginIds {
    /// The identity the ids alone prove (no labels).
    pub fn identity(&self) -> AccountIdentity {
        AccountIdentity {
            account_uuid: Some(self.account_uuid.clone()),
            organization_uuid: self.organization_uuid.clone(),
            ..AccountIdentity::default()
        }
    }

    fn org_differs(&self, i: &AccountIdentity) -> bool {
        match (self.organization_uuid.as_deref(), i.organization_uuid.as_deref().filter(|o| !o.is_empty())) {
            (Some(x), Some(y)) => x != y,
            _ => false,
        }
    }

    /// The ids name this identity's account: the same account uuid, and no other organisation uuid.
    pub fn names(&self, i: &AccountIdentity) -> bool {
        i.account_uuid.as_deref() == Some(self.account_uuid.as_str()) && !self.org_differs(i)
    }

    /// The ids rule this identity out: its account uuid is known and another one, or the organisation uuids differ.
    pub fn rules_out(&self, i: &AccountIdentity) -> bool {
        match i.account_uuid.as_deref().filter(|u| !u.is_empty()) {
            Some(u) => u != self.account_uuid || self.org_differs(i),
            None => false,
        }
    }
}

/// The ids of a login (`claudeAiOauth` object). `None` when it carries no account uuid (older Claude Code, a setup token).
pub fn login_ids(oauth: &Map<String, Value>) -> Option<LoginIds> {
    let text = |key: &str| js::string(oauth.get(key)).map(js::trim).filter(|s| !s.is_empty()).map(str::to_string);
    Some(LoginIds { account_uuid: text("accountUuid")?, organization_uuid: text("organizationUuid") })
}

/// [`login_ids`] of a whole credentials file.
pub fn login_ids_of(credentials: &Map<String, Value>) -> Option<LoginIds> {
    js::record(credentials.get("claudeAiOauth")).and_then(login_ids)
}

/// What the live credentials file tells about whose login it is: its ids and its refresh token (kept in memory only to be
/// compared with the saved copies; never logged, so no `Debug`).
#[derive(Clone, Default)]
pub struct LiveLogin {
    pub ids: Option<LoginIds>,
    pub refresh_token: Option<String>,
}

/// Reads [`LiveLogin`] from `<CLAUDE_CONFIG_DIR or ~/.claude>/.credentials.json`; any failure reads as a login that tells
/// nothing (the callers then go by the config, as before).
pub fn read_live_login(config_dir: Option<&str>, home: &Path, read: &mut dyn FnMut(&Path) -> io::Result<String>) -> LiveLogin {
    let Ok(raw) = read(&credentials_path(config_dir, home)) else { return LiveLogin::default() };
    let Ok(Value::Object(m)) = js_json::parse(&raw) else { return LiveLogin::default() };
    let Some(oauth) = js::record(m.get("claudeAiOauth")) else { return LiveLogin::default() };
    LiveLogin {
        ids: login_ids(oauth),
        refresh_token: js::string(oauth.get("refreshToken")).filter(|t| !t.is_empty()).map(str::to_string),
    }
}

/// Who owns the live login, as [`resolve_live_owner`] tells it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LiveOwner {
    /// The config's name decides, as before: the login carries no ids, or they agree with the config.
    Config,
    /// This record: the only one the login's ids name, or the one whose saved copy holds the live refresh token.
    Record(String),
    /// The ids rule out the account the config names and no single record is proven: the login is the account its ids name
    /// (match it by [`LoginIds::identity`]), never the config's.
    Ids,
}

/// The owner of the live login: (a) the one record its ids name; else (b) the record whose saved copy holds the live refresh
/// token (`preferred` first, else exactly one); else (c) the config's name, unless the ids rule that out. A record the ids
/// rule out is never chosen. Without ids, or with ids that agree with `config`, it is the config as before (nothing read).
/// `records` are the candidates (the caller leaves out quarantined ones and, in an activation, the target).
pub fn resolve_live_owner(
    records: &[ManagedAccount],
    login: &LiveLogin,
    config: &AccountIdentity,
    preferred: Option<&str>,
    saved_refresh: &mut dyn FnMut(&ManagedAccount) -> Option<String>,
) -> LiveOwner {
    let Some(ids) = &login.ids else { return LiveOwner::Config };
    if ids.names(config) {
        return LiveOwner::Config;
    }
    let named: Vec<&ManagedAccount> = records.iter().filter(|r| ids.names(&r.identity)).collect();
    if let [only] = named.as_slice() {
        return LiveOwner::Record(only.id.clone());
    }
    if let Some(live) = login.refresh_token.as_deref() {
        let holders: Vec<&ManagedAccount> = records
            .iter()
            .filter(|r| !ids.rules_out(&r.identity))
            .filter(|r| saved_refresh(r).is_some_and(|t| t == live))
            .collect();
        if let Some(r) = holders.iter().find(|r| Some(r.id.as_str()) == preferred) {
            return LiveOwner::Record(r.id.clone());
        }
        if let [only] = holders.as_slice() {
            return LiveOwner::Record(only.id.clone());
        }
    }
    if ids.rules_out(config) { LiveOwner::Ids } else { LiveOwner::Config }
}

/// The identity of the live login's owner for the account roles: the config's identity as before when the login carries
/// no ids or they agree with it; else the resolved record's identity, or the ids alone when no record is proven. A config
/// that does not know its account uuid gets the login's, so no record the ids rule out matches it.
pub fn live_owner_identity(
    config: AccountIdentity,
    login: &LiveLogin,
    records: &[ManagedAccount],
    preferred: Option<&str>,
    saved_refresh: &mut dyn FnMut(&ManagedAccount) -> Option<String>,
) -> AccountIdentity {
    match resolve_live_owner(records, login, &config, preferred, saved_refresh) {
        LiveOwner::Record(id) => match records.iter().find(|r| r.id == id) {
            Some(r) => identity_fields(&r.identity),
            None => config,
        },
        LiveOwner::Ids => login.ids.as_ref().map_or(config, LoginIds::identity),
        LiveOwner::Config => match &login.ids {
            // Only a config without an account uuid gets here (any other one the ids name or rule out).
            Some(ids) if !ids.names(&config) => {
                let mut filled = config;
                filled.account_uuid = filled.account_uuid.or_else(|| Some(ids.account_uuid.clone()));
                filled.organization_uuid = filled.organization_uuid.or_else(|| ids.organization_uuid.clone());
                filled
            }
            _ => config,
        },
    }
}

/// [`read_signed_in_claude_identity`], then the owner of the login itself ([`live_owner_identity`]) on platforms where the
/// login is a file and no environment token stands in for it. `records`: the visible saved accounts; `preferred`: the
/// record the app knows as live.
#[allow(clippy::too_many_arguments)]
pub fn read_live_owner_identity(
    env_token: Option<&str>,
    config_dir: Option<&str>,
    home: &Path,
    darwin: bool,
    read: &mut dyn FnMut(&Path) -> io::Result<String>,
    records: &[ManagedAccount],
    preferred: Option<&str>,
    saved_refresh: &mut dyn FnMut(&ManagedAccount) -> Option<String>,
) -> Result<Option<AccountIdentity>, LiveIdentityUnknown> {
    let Some(config) = read_signed_in_claude_identity(env_token, config_dir, home, darwin, read)? else { return Ok(None) };
    if darwin || env_token.map(js::trim).is_some_and(|t| !t.is_empty()) {
        return Ok(Some(config));
    }
    let login = read_live_login(config_dir, home, read);
    Ok(Some(live_owner_identity(config, &login, records, preferred, saved_refresh)))
}

/// `readClaudeCredentials(profileSource(..., dir))?.expiresAt`: the access token expiry of a saved profile (no file, no
/// usable login or no number: `None`).
pub fn profile_expiry(dir: &Path) -> Option<f64> {
    let raw = js::read_text(&dir.join(".credentials.json")).ok()?;
    let parsed = js_json::parse(&raw).ok()?;
    let oauth = js::record(js::record(Some(&parsed))?.get("claudeAiOauth"))?;
    if !matches!(oauth.get("accessToken"), Some(Value::String(t)) if !t.is_empty()) {
        return None;
    }
    oauth.get("expiresAt").and_then(Value::as_f64)
}

/// The profile of a saved account holds no Claude login (`claudeLoginPresence(profileSource(dir)) === 'absent'`).
pub fn profile_login_absent(dir: &Path) -> bool {
    let dir = dir.to_string_lossy();
    claude_login_presence(None, Some(&dir), Path::new(""), &mut |p| js::read_text(p)) == LoginPresence::Absent
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fs_read(files: Vec<(&'static str, io::Result<String>)>) -> impl FnMut(&Path) -> io::Result<String> {
        move |p: &Path| {
            let name = p.file_name().unwrap().to_string_lossy().into_owned();
            match files.iter().find(|(n, _)| *n == name) {
                Some((_, Ok(s))) => Ok(s.clone()),
                Some((_, Err(e))) => Err(io::Error::new(e.kind(), "x")),
                None => Err(io::ErrorKind::NotFound.into()),
            }
        }
    }

    #[test]
    fn an_identity_without_a_login_next_to_it_is_nobody_signed_in() {
        let home = Path::new("/h");
        let config = r#"{"oauthAccount":{"emailAddress":"a@x.com","accountUuid":"u"}}"#;
        let mut only_config = fs_read(vec![(".claude.json", Ok(config.into()))]);
        assert_eq!(read_signed_in_claude_identity(None, None, home, false, &mut only_config), Ok(None));
        // macOS: the config decides.
        assert!(read_signed_in_claude_identity(None, None, home, true, &mut only_config).unwrap().is_some());
        // The environment token is a login.
        assert!(read_signed_in_claude_identity(Some("tok"), None, home, false, &mut only_config).unwrap().is_some());
        let mut both =
            fs_read(vec![(".claude.json", Ok(config.into())), (".credentials.json", Ok(r#"{"claudeAiOauth":{}}"#.into()))]);
        assert!(read_signed_in_claude_identity(None, None, home, false, &mut both).unwrap().is_some());
        let mut busy = fs_read(vec![
            (".claude.json", Ok(config.into())),
            (".credentials.json", Err(io::Error::from(io::ErrorKind::PermissionDenied))),
        ]);
        assert_eq!(read_signed_in_claude_identity(None, None, home, false, &mut busy), Err(LiveIdentityUnknown));
        let mut half = fs_read(vec![(".claude.json", Ok(config.into())), (".credentials.json", Ok("{".into()))]);
        assert_eq!(read_signed_in_claude_identity(None, None, home, false, &mut half), Err(LiveIdentityUnknown));
    }

    #[test]
    fn the_expiry_of_a_profile() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(profile_expiry(dir.path()), None);
        assert!(profile_login_absent(dir.path()));
        std::fs::write(dir.path().join(".credentials.json"), r#"{"claudeAiOauth":{"accessToken":"a","expiresAt":5}}"#).unwrap();
        assert_eq!(profile_expiry(dir.path()), Some(5.0));
        assert!(!profile_login_absent(dir.path()));
        std::fs::write(dir.path().join(".credentials.json"), r#"{"claudeAiOauth":{"accessToken":"","expiresAt":5}}"#).unwrap();
        assert_eq!(profile_expiry(dir.path()), None);
    }

    fn who(email: &str, uuid: Option<&str>, org: Option<&str>) -> AccountIdentity {
        AccountIdentity {
            email: Some(email.into()),
            account_uuid: uuid.map(Into::into),
            organization_uuid: org.map(Into::into),
            ..Default::default()
        }
    }

    fn rec(id: &str, identity: AccountIdentity) -> ManagedAccount {
        ManagedAccount { id: id.into(), added_at: 1.0, identity, ..Default::default() }
    }

    fn login(uuid: Option<&str>, org: Option<&str>, refresh: Option<&str>) -> LiveLogin {
        LiveLogin {
            ids: uuid.map(|u| LoginIds { account_uuid: u.into(), organization_uuid: org.map(Into::into) }),
            refresh_token: refresh.map(Into::into),
        }
    }

    #[test]
    fn the_ids_of_a_login_come_from_its_oauth_object_and_need_an_account_uuid() {
        let parse = |s: &str| match js_json::parse(s).unwrap() {
            Value::Object(m) => login_ids_of(&m),
            _ => unreachable!(),
        };
        assert_eq!(
            parse(r#"{"claudeAiOauth":{"accessToken":"t","accountUuid":"ua","organizationUuid":"oa"}}"#),
            Some(LoginIds { account_uuid: "ua".into(), organization_uuid: Some("oa".into()) })
        );
        assert_eq!(
            parse(r#"{"claudeAiOauth":{"accountUuid":" ua ","organizationUuid":""}}"#),
            Some(LoginIds { account_uuid: "ua".into(), organization_uuid: None })
        );
        assert_eq!(parse(r#"{"claudeAiOauth":{"accessToken":"t","organizationUuid":"oa"}}"#), None);
        assert_eq!(parse(r#"{"claudeAiOauth":{"accountUuid":5}}"#), None);
        assert_eq!(parse(r#"{"accountUuid":"ua"}"#), None);

        let ids = LoginIds { account_uuid: "ua".into(), organization_uuid: Some("oa".into()) };
        assert!(ids.names(&who("a@x.com", Some("ua"), Some("oa"))));
        assert!(ids.names(&who("a@x.com", Some("ua"), None)));
        assert!(!ids.names(&who("a@x.com", None, None)));
        // One person in two organisations: the organisation tells them apart.
        assert!(!ids.names(&who("a@x.com", Some("ua"), Some("ob"))));
        assert!(ids.rules_out(&who("a@x.com", Some("ua"), Some("ob"))));
        assert!(ids.rules_out(&who("b@x.com", Some("ub"), None)));
        assert!(!ids.rules_out(&who("b@x.com", None, None)));
    }

    #[test]
    fn the_owner_of_the_live_login_is_the_record_its_ids_name_not_the_name_in_the_config() {
        let records = vec![rec("ra", who("a@x.com", Some("ua"), None)), rec("rb", who("b@x.com", Some("ub"), None))];
        let config_b = who("b@x.com", Some("ub"), None);
        let mut no_reads = |_: &ManagedAccount| -> Option<String> { panic!("no saved copy is read") };
        // (a) the ids name exactly one record.
        let a_login = login(Some("ua"), None, Some("ref-a"));
        assert_eq!(resolve_live_owner(&records, &a_login, &config_b, Some("rb"), &mut no_reads), LiveOwner::Record("ra".into()));
        assert_eq!(
            live_owner_identity(config_b.clone(), &a_login, &records, Some("rb"), &mut no_reads),
            who("a@x.com", Some("ua"), None)
        );
        // Ids that agree with the config change nothing (and read nothing).
        let b_login = login(Some("ub"), None, Some("ref-b"));
        assert_eq!(resolve_live_owner(&records, &b_login, &config_b, None, &mut no_reads), LiveOwner::Config);
        // No ids (older Claude Code): the config decides as before, nothing is read.
        let old = login(None, None, Some("ref-a"));
        assert_eq!(resolve_live_owner(&records, &old, &config_b, None, &mut no_reads), LiveOwner::Config);
        assert_eq!(live_owner_identity(config_b.clone(), &old, &records, None, &mut no_reads), config_b);
    }

    #[test]
    fn without_a_record_the_ids_name_the_saved_copy_holding_the_login_decides_and_a_ruled_out_record_never_does() {
        // The record of A predates the ids (no account uuid); its saved copy holds the live login.
        let records = vec![rec("ra", who("a@x.com", None, None)), rec("rb", who("b@x.com", Some("ub"), None))];
        let config_b = who("b@x.com", Some("ub"), None);
        let a_login = login(Some("ua"), None, Some("ref-a"));
        // B's copy holds the same token too (an earlier overwrite), but the ids rule B out, even as the preferred one.
        let mut both_hold = |_: &ManagedAccount| Some("ref-a".to_string());
        assert_eq!(resolve_live_owner(&records, &a_login, &config_b, Some("rb"), &mut both_hold), LiveOwner::Record("ra".into()));
        // No copy holds it: the ids alone, never B.
        let mut none = |_: &ManagedAccount| None;
        assert_eq!(resolve_live_owner(&records, &a_login, &config_b, Some("rb"), &mut none), LiveOwner::Ids);
        assert_eq!(
            live_owner_identity(config_b.clone(), &a_login, &records, Some("rb"), &mut none),
            AccountIdentity { account_uuid: Some("ua".into()), ..Default::default() }
        );
        // A config without an account uuid gets the login's, so no record the ids rule out matches it.
        let config_no_uuid = who("b@x.com", None, None);
        let only_b = vec![rec("rb", who("b@x.com", Some("ub"), None))];
        let got = live_owner_identity(config_no_uuid, &a_login, &only_b, None, &mut none);
        assert_eq!(got, who("b@x.com", Some("ua"), None));
        assert_ne!(crate::identity::compare_identity(&only_b[0].identity, &got), crate::identity::IdentityMatch::Same);
    }

    #[test]
    fn the_signed_in_owner_reads_the_credentials_and_keeps_macos_and_the_env_token_as_before() {
        let home = Path::new("/h");
        let config = r#"{"oauthAccount":{"emailAddress":"b@x.com","accountUuid":"ub"}}"#;
        let creds = r#"{"claudeAiOauth":{"accessToken":"t","refreshToken":"r","accountUuid":"ua"}}"#;
        let records = vec![rec("ra", who("a@x.com", Some("ua"), None)), rec("rb", who("b@x.com", Some("ub"), None))];
        let mut files = fs_read(vec![(".claude.json", Ok(config.into())), (".credentials.json", Ok(creds.into()))]);
        let mut none = |_: &ManagedAccount| None;
        let got = read_live_owner_identity(None, None, home, false, &mut files, &records, Some("rb"), &mut none);
        assert_eq!(got, Ok(Some(who("a@x.com", Some("ua"), None))));
        // macOS (Keychain) and an environment token: the config, as before.
        let mac = read_live_owner_identity(None, None, home, true, &mut files, &records, Some("rb"), &mut none);
        assert_eq!(mac.unwrap().unwrap().account_uuid.as_deref(), Some("ub"));
        let env = read_live_owner_identity(Some("tok"), None, home, false, &mut files, &records, Some("rb"), &mut none);
        assert_eq!(env.unwrap().unwrap().account_uuid.as_deref(), Some("ub"));
        // No ids in the login: as before.
        let old = r#"{"claudeAiOauth":{"accessToken":"t","refreshToken":"r"}}"#;
        let mut old_files = fs_read(vec![(".claude.json", Ok(config.into())), (".credentials.json", Ok(old.into()))]);
        let before = read_signed_in_claude_identity(None, None, home, false, &mut old_files);
        assert_eq!(read_live_owner_identity(None, None, home, false, &mut old_files, &records, None, &mut none), before);
    }
}
