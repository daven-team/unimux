//! Another program (Claude Desktop's Code tab) rewrote `oauthAccount` in `.claude.json` to B while the login in
//! `.credentials.json` stayed A's: the live account is the one the login names, and B's saved login is never touched.

use super::*;
use crate::live::read_live_owner_identity;
use crate::rules::{saved_refresh_token, token_hash};

fn b() -> AccountIdentity {
    ident("b@x.com", Some("ub"))
}

const B_COPY: &str = r#"{"claudeAiOauth":{"accessToken":"fake-acc-b","refreshToken":"fake-ref-b","expiresAt":5}}"#;

struct Relabel {
    fx: Fx,
    ra: String,
    rb: String,
}

/// A and B are saved; the app knows B as live; the config names B; the login is `creds`.
fn relabel(creds: &str) -> Relabel {
    let fx = Fx::new();
    let ra = fx.add(a(), Some(Custody::Foreign));
    let rb = fx.add(b(), Some(Custody::Live));
    fx.store.set_live(Some(&LiveIdentity { identity: b(), record_id: Some(rb.clone()) })).unwrap();
    let dir = fx.store.dir_of(&rb).unwrap();
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(".credentials.json"), B_COPY).unwrap();
    fx.store.set_dead_tokens(&rb, Some(&token_hash("fake-ref-b"))).unwrap();
    let paths = fx.paths();
    std::fs::write(&paths.credentials, creds).unwrap();
    std::fs::write(&paths.claude_json, r#"{"oauthAccount":{"emailAddress":"b@x.com","accountUuid":"ub"}}"#).unwrap();
    Relabel { fx, ra, rb }
}

/// Runs one reconcile with the real live readers (the owner from the login, the resync of the live record's backup).
fn reconcile_real(fx: &Fx) -> (ReconcileResult, Vec<ResyncResult>) {
    let (paths, profiles, locks) =
        (fx.paths(), ProfileLocks::new(), LockOptions { timeout: Duration::from_millis(300), ..LockOptions::default() });
    let home = fx.home.clone();
    let read = || {
        let records: Vec<ManagedAccount> = visible(&fx.store);
        let preferred = fx.store.live().and_then(|l| l.record_id);
        read_live_owner_identity(
            None,
            None,
            &home,
            false,
            &mut |p| crate::js::read_text(p),
            &records,
            preferred.as_deref(),
            &mut |r| fx.store.dir_of(&r.id).ok().and_then(|d| saved_refresh_token(&RealSwapFs, &d)),
        )
        .map_err(|_| ())
    };
    let results = RefCell::new(Vec::new());
    let resync = |id: &str, i: &AccountIdentity| {
        let d = ResyncDeps {
            paths: &paths,
            store: &fx.store,
            fs: &RealSwapFs,
            locks: &locks,
            profiles: &profiles,
            delay: &|_| {},
            seen: None,
        };
        let r = resync_active_backup(&d, id, i);
        if let Ok(r) = &r {
            results.borrow_mut().push(*r);
        }
        r
    };
    let deps = ReconcileDeps {
        store: &fx.store,
        read_live_identity: &read,
        resync: Some(&resync),
        cswap_wrote_since: None,
        saved_copy_dead: None,
        now: &|| 10.0,
    };
    let result = reconcile_live(&deps, false).unwrap();
    (result, results.into_inner())
}

fn saved(fx: &Fx, id: &str) -> Option<String> {
    std::fs::read_to_string(fx.store.dir_of(id).unwrap().join(".credentials.json")).ok()
}

#[test]
fn the_config_names_b_the_login_is_as_a_becomes_live_and_bs_saved_login_stays() {
    let r = relabel(r#"{"claudeAiOauth":{"accessToken":"fake-acc-a","refreshToken":"fake-ref-a","accountUuid":"ua"}}"#);
    let (result, resyncs) = reconcile_real(&r.fx);
    assert_eq!(result.active_id.as_deref(), Some(r.ra.as_str()));
    assert_eq!(r.fx.custody(&r.ra), Some(Custody::Live));
    assert_eq!(r.fx.custody(&r.rb), Some(Custody::Foreign));
    assert_eq!(r.fx.store.live().unwrap().record_id.as_deref(), Some(r.ra.as_str()));
    assert_eq!(r.fx.store.live().unwrap().identity.email.as_deref(), Some("a@x.com"));
    // A's backup is not refreshed while the config names someone else; B's login and its dead mark stay.
    assert_eq!(resyncs, [ResyncResult::Mismatch]);
    assert_eq!(saved(&r.fx, &r.ra), None);
    assert_eq!(saved(&r.fx, &r.rb).as_deref(), Some(B_COPY));
    assert_eq!(r.fx.store.get(&r.rb).unwrap().dead_tokens, Some(token_hash("fake-ref-b")));
    // No notice for an outside switch.
    assert!(r.fx.kinds().is_empty());
}

#[test]
fn a_login_whose_ids_name_no_saved_account_is_adopted_by_its_ids_never_filed_under_b() {
    let r = relabel(r#"{"claudeAiOauth":{"accessToken":"fake-acc-c","refreshToken":"fake-ref-c","accountUuid":"uc"}}"#);
    let (result, resyncs) = reconcile_real(&r.fx);
    let active = result.active_id.unwrap();
    assert_ne!(active, r.rb);
    assert_ne!(active, r.ra);
    let adopted = r.fx.store.get(&active).unwrap();
    assert_eq!(adopted.identity, AccountIdentity { account_uuid: Some("uc".into()), ..Default::default() });
    assert_eq!(r.fx.custody(&r.rb), Some(Custody::Foreign));
    assert_eq!(resyncs, [ResyncResult::Mismatch]);
    assert_eq!(saved(&r.fx, &active), None);
    assert_eq!(saved(&r.fx, &r.rb).as_deref(), Some(B_COPY));
    assert_eq!(r.fx.store.get(&r.rb).unwrap().dead_tokens, Some(token_hash("fake-ref-b")));
}

#[test]
fn without_ids_in_the_login_the_config_decides_as_before() {
    let r = relabel(r#"{"claudeAiOauth":{"accessToken":"fake-acc-b2","refreshToken":"fake-ref-b2"}}"#);
    let (result, resyncs) = reconcile_real(&r.fx);
    assert_eq!(result.active_id.as_deref(), Some(r.rb.as_str()));
    assert_eq!(r.fx.custody(&r.rb), Some(Custody::Live));
    assert_eq!(r.fx.custody(&r.ra), Some(Custody::Foreign));
    assert_eq!(resyncs, [ResyncResult::Copied]);
    assert!(saved(&r.fx, &r.rb).unwrap().contains("fake-ref-b2"));
    assert_eq!(r.fx.store.get(&r.rb).unwrap().dead_tokens, None);
}
