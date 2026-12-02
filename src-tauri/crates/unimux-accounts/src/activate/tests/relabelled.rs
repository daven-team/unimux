//! "Set as main" while another program (Claude Desktop's Code tab) has rewritten `oauthAccount` in `.claude.json` to another
//! account than the login in `.credentials.json` (whose own ids tell the truth): the outgoing login goes into the record of
//! its own account, never into the one the config names.

use super::*;

/// A live login of account `n` that carries its ids, as Claude Code 2.1.33x writes it.
fn creds_with_ids(n: &str) -> Value {
    let mut c = creds(n, FUTURE);
    c["claudeAiOauth"]["accountUuid"] = json!(format!("uuid-{n}"));
    c["claudeAiOauth"]["organizationUuid"] = json!(format!("org-{n}"));
    c
}

/// `setup()` plus a saved B that the app and the config take for the live account, while the login is `login`.
fn relabelled(login: Value) -> (T, String) {
    let s = setup();
    let b = s.store.prepare().unwrap().0;
    s.store
        .commit(&ManagedAccount {
            id: b.clone(),
            added_at: 3.0,
            identity: ident("b@x.com", "uuid-B", "org-B"),
            custody: Some(Custody::Live),
            family: Some(TokenFamily::Live),
            ..Default::default()
        })
        .unwrap();
    put(&s.dir(&b).join(".credentials.json"), &creds("B", FUTURE));
    put(&s.dir(&b).join(".claude.json"), &json!({ "oauthAccount": account("B", "b@x.com") }));
    s.store.set_custody(&s.a, Custody::Foreign, None).unwrap();
    s.store.set_live(Some(&LiveIdentity { identity: ident("b@x.com", "uuid-B", "org-B"), record_id: Some(b.clone()) })).unwrap();
    put(&s.live_creds(), &login);
    put(&s.live_json(), &json!({ "oauthAccount": account("B", "b@x.com"), "projects": { "p": 1 } }));
    (s, b)
}

fn b_files(s: &T, b: &str) -> Vec<Option<String>> {
    vec![text(&s.dir(b).join(".credentials.json")), text(&s.dir(b).join(".claude.json"))]
}

#[test]
fn the_outgoing_login_goes_into_the_record_its_ids_name_with_that_records_labels_and_bs_copy_stays() {
    let (s, b) = relabelled(creds_with_ids("A"));
    let before_b = b_files(&s, &b);
    assert_eq!(s.activate(&s.t), ok("x@x.com"));
    assert_eq!(json(&s.dir(&s.a).join(".credentials.json"))["claudeAiOauth"], creds_with_ids("A")["claudeAiOauth"]);
    let a_account = &json(&s.dir(&s.a).join(".claude.json"))["oauthAccount"];
    assert_eq!(a_account["emailAddress"], "a@x.com");
    assert_eq!(a_account["accountUuid"], "uuid-A");
    assert_eq!(b_files(&s, &b), before_b);
    assert_eq!(custody(&s.get(&s.a)), Custody::App);
    assert_eq!(custody(&s.get(&s.t)), Custody::Live);
    assert_eq!(json(&s.live_creds())["claudeAiOauth"]["refreshToken"], "fake-ref-X");
    assert_eq!(names(&s.backup_dir()), Vec::<String>::new());
}

#[test]
fn a_login_whose_ids_name_no_saved_account_goes_into_no_record_and_nothing_is_swapped() {
    let (s, b) = relabelled(creds_with_ids("C"));
    let (before, before_b) = (s.snapshot(), b_files(&s, &b));
    let count = s.store.list().len();
    assert_eq!(s.activate(&s.t), refused(SwapError::NoMain, None));
    assert_eq!(s.snapshot(), before);
    assert_eq!(b_files(&s, &b), before_b);
    assert_eq!(s.store.list().len(), count);
    assert_eq!(names(&s.backup_dir()), Vec::<String>::new());
    assert_eq!(s.locks_present(), [false, false, false]);
}

#[test]
fn a_login_that_is_the_targets_own_under_another_name_is_already_main() {
    let s = setup();
    put(&s.live_creds(), &creds_with_ids("X"));
    let before = s.snapshot();
    assert_eq!(s.activate(&s.t), refused(SwapError::SameAccount, Some("x@x.com")));
    assert_eq!(s.snapshot(), before);
}

#[test]
fn without_ids_in_the_login_the_config_names_the_outgoing_record_as_before() {
    let (s, b) = relabelled(creds("A", FUTURE));
    assert_eq!(s.activate(&s.t), ok("x@x.com"));
    // As before this fix: the login is filed under the account the config names.
    assert_eq!(json(&s.dir(&b).join(".credentials.json"))["claudeAiOauth"]["refreshToken"], "fake-ref-A");
    assert_eq!(text(&s.dir(&s.a).join(".credentials.json")), None);
}
