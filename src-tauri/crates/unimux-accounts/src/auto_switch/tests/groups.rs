//! 1.3.1: groups of accounts, and a switch that goes on to the next account when one cannot take over.

use super::*;
use crate::groups::{Rule, active_group};

fn group(id: &str, accounts: &[&str], rule: Rule, reserve: Option<&str>) -> AccountGroup {
    AccountGroup {
        id: id.into(),
        provider: Provider::Claude,
        name: id.to_uppercase(),
        accounts: accounts.iter().map(|a| a.to_string()).collect(),
        rule,
        reserve: reserve.map(str::to_string),
    }
}

/// `groups`, the first one the default.
fn with(groups: &[AccountGroup]) -> AutoSwitchSettings {
    let default = groups.iter().map(|g| (Provider::Claude, g.id.clone())).take(1).collect();
    AutoSwitchSettings { groups: groups.to_vec(), group: default, ..on() }
}

fn moves(plan: &Plan) -> (Option<Reason>, Vec<String>) {
    match plan {
        Plan::Act { reason, candidates, .. } => (Some(*reason), keys(candidates)),
        _ => (None, Vec::new()),
    }
}

fn four(main_used: f64) -> Vec<ProviderUsage> {
    vec![
        main_card_of("a@x.com", main_used, 10.0),
        card("b@x.com", 60.0, 10.0, P::default()),
        card("c@x.com", 5.0, 5.0, P::default()),
        card("d@x.com", 1.0, 1.0, P::default()),
    ]
}

#[test]
fn in_order_the_next_account_is_the_first_of_the_list_with_room_and_never_one_from_outside() {
    let settings = with(&[group("g", &["a@x.com", "b@x.com", "c@x.com"], Rule::Order, None)]);
    let none = AutoSwitchMemory::default();
    // Without the group the account with the most room wins (d); with it the order counts, and d is not of it.
    assert_eq!(moves(&plan(&four(96.0), &on(), &none, NOW)).1, ["d@x.com", "c@x.com", "b@x.com"]);
    assert_eq!(moves(&plan(&four(96.0), &settings, &none, NOW)), (Some(Reason::Limit), vec!["b@x.com".into(), "c@x.com".into()]));
    assert_eq!(plan(&four(50.0), &settings, &none, NOW), Plan::None(Skip::Below));
    // All of the group are used up: it says so, though d has room.
    let only = with(&[group("g", &["a@x.com", "e@x.com"], Rule::Order, None)]);
    let mut full = four(96.0);
    full.push(card("e@x.com", 97.0, 5.0, P::default()));
    assert!(matches!(plan(&full, &only, &none, NOW), Plan::Exhausted { .. }));
}

#[test]
fn the_reserve_works_last_and_rests_once_another_account_has_room() {
    let settings = with(&[group("g", &["a@x.com", "b@x.com"], Rule::Order, Some("d@x.com"))]);
    let none = AutoSwitchMemory::default();
    assert_eq!(moves(&plan(&four(96.0), &settings, &none, NOW)).1, ["b@x.com", "d@x.com"]);
    let on_reserve = |used: f64| vec![main_card_of("d@x.com", 10.0, 10.0), card("b@x.com", used, 10.0, P::default())];
    assert_eq!(plan(&on_reserve(97.0), &settings, &none, NOW), Plan::None(Skip::Below));
    assert_eq!(moves(&plan(&on_reserve(30.0), &settings, &none, NOW)), (Some(Reason::Regular), vec!["b@x.com".into()]));
    let cooling = AutoSwitchMemory { last: [(Provider::Claude, NOW - 60_000.0)].into(), ..none };
    assert_eq!(plan(&on_reserve(30.0), &settings, &cooling, NOW), Plan::None(Skip::Below));
}

#[test]
fn evenly_moves_only_for_a_clear_difference_and_never_to_the_reserve() {
    let of = |reserve| with(&[group("g", &["a@x.com", "b@x.com", "c@x.com"], Rule::Spread, reserve)]);
    let none = AutoSwitchMemory::default();
    assert_eq!(moves(&plan(&four(50.0), &of(None), &none, NOW)), (Some(Reason::Spread), vec!["c@x.com".into()]));
    // c has 95 % left: 24 % used is 19 points less, 25 % used is 20.
    assert_eq!(moves(&plan(&four(24.0), &of(None), &none, NOW)).0, None);
    assert_eq!(moves(&plan(&four(25.0), &of(None), &none, NOW)).0, Some(Reason::Spread));
    assert_eq!(moves(&plan(&four(50.0), &of(Some("d@x.com")), &none, NOW)).1, ["c@x.com"]);
    // Old numbers of the account in use do not start a move.
    let mut old = four(50.0);
    old[0].source = Source::Cache;
    assert_eq!(moves(&plan(&old, &of(None), &none, NOW)).0, None);
}

#[test]
fn an_account_the_user_chose_outside_the_group_is_left_only_at_its_limit() {
    let settings = with(&[group("g", &["b@x.com", "c@x.com"], Rule::Spread, None)]);
    let none = AutoSwitchMemory::default();
    assert_eq!(plan(&four(70.0), &settings, &none, NOW), Plan::None(Skip::Below));
    assert_eq!(moves(&plan(&four(96.0), &settings, &none, NOW)).1, ["c@x.com", "b@x.com"]);
}

#[test]
fn the_group_work_was_started_with_holds_while_its_account_is_in_use() {
    let settings =
        with(&[group("one", &["a@x.com"], Rule::Order, None), group("two", &["a@x.com", "b@x.com"], Rule::Order, None)]);
    let memory = AutoSwitchMemory { group: [(Provider::Claude, "two".into())].into(), ..AutoSwitchMemory::default() };
    let id =
        |main: &str| active_group(&[main_card_of(main, 1.0, 1.0)], Provider::Claude, &settings, &memory).map(|g| g.id.clone());
    assert_eq!((id("b@x.com").as_deref(), id("z@x.com").as_deref()), (Some("two"), Some("one")));
    let read = |v: Value| normalize_auto_switch_memory(Some(&v));
    assert_eq!(read(memory.to_value()), memory);
    assert!(AutoSwitchMemory::default().to_value().get("group").is_none(), "a file without groups stays as it was");
}

#[tokio::test]
async fn a_move_that_can_wait_never_cuts_into_a_turn() {
    let spread = with(&[group("g", &["a@x.com", "c@x.com"], Rule::Spread, None)]);
    let t = setup(spread.clone(), four(50.0), &[], false);
    t.working.store(true, Ordering::SeqCst);
    t.switcher.on_state(four(50.0)).await;
    assert!(t.swaps.lock().is_empty());
    t.working.store(false, Ordering::SeqCst);
    t.switcher.on_state(four(50.0)).await;
    assert_eq!(*t.notices.lock(), ["SpreadSwitched:c@x.com"]);
    // The user lets the open conversations go along, so nothing is cut.
    let t = setup(AutoSwitchSettings { keep_sessions: true, ..spread }, four(50.0), &[], false);
    t.working.store(true, Ordering::SeqCst);
    t.switcher.on_state(four(50.0)).await;
    assert_eq!(*t.swaps.lock(), ["claude:c@x.com"]);
    // At a limit nobody waits.
    let t = setup(with(&[group("g", &["a@x.com", "c@x.com"], Rule::Order, None)]), four(96.0), &[], false);
    t.working.store(true, Ordering::SeqCst);
    t.switcher.on_state(four(96.0)).await;
    assert_eq!(*t.swaps.lock(), ["claude:c@x.com"]);
}

#[tokio::test]
async fn an_account_that_cannot_take_over_does_not_keep_the_next_one_from_it() {
    let t = setup_failing(on(), four(96.0), &[], &[("claude:d@x.com", SwapError::Dead)]);
    t.switcher.on_state(four(96.0)).await;
    assert_eq!(*t.swaps.lock(), ["claude:d@x.com", "claude:c@x.com"]);
    assert_eq!(*t.notices.lock(), ["Switched:c@x.com"]);
    let t = setup_failing(on(), four(50.0), &[], &[("claude:d@x.com", SwapError::Transient)]);
    assert_eq!(t.switcher.switch_now(Provider::Claude, None).await, SwapResult::ok(Some("c@x.com".into())));
    // What is in the way of every account stops at the first one, and is told once.
    let t = setup_failing(on(), four(96.0), &[], &[("claude:d@x.com", SwapError::Locked)]);
    t.switcher.on_state(four(96.0)).await;
    assert_eq!((t.swaps.lock().len(), t.notices.lock().clone()), (1, vec!["Failed:d@x.com".to_string()]));
}

#[tokio::test]
async fn work_with_a_group_starts_on_one_of_its_accounts() {
    let groups = [group("home", &["a@x.com"], Rule::Order, None), group("work", &["b@x.com", "c@x.com"], Rule::Order, None)];
    let start = |others: usize| {
        let t = setup(with(&groups), four(20.0), &[], false);
        async move {
            let went = t.switcher.start_in_group(Provider::Claude, Some("work"), || others).await;
            let swaps = t.swaps.lock().clone();
            (went, swaps, t)
        }
    };
    let (went, swaps, t) = start(0).await;
    assert_eq!((went, swaps), (GroupStart::Switched { to: Some("b@x.com".into()) }, vec!["claude:b@x.com".to_string()]));
    assert_eq!(*t.notices.lock(), ["GroupStarted:b@x.com"]);
    assert_eq!(t.switcher.snapshot().group.get(&Provider::Claude).map(String::as_str), Some("work"));
    // Others work on an account that is not of the group: there is one sign-in, so nothing moves.
    let (went, swaps, _) = start(2).await;
    assert_eq!((went, swaps.len()), (GroupStart::OthersWork(2), 0));

    // The account in use is one of the group: nothing to do, also over a line.
    let t = setup(with(&groups), four(96.0), &[], false);
    assert_eq!(t.switcher.start_in_group(Provider::Claude, Some("home"), || 5).await, GroupStart::Ready);
    // A group that is gone, and work without one.
    assert_eq!(t.switcher.start_in_group(Provider::Claude, Some("gone"), || 0).await, GroupStart::Ready);
    assert!(t.swaps.lock().is_empty());
}

#[tokio::test]
async fn a_group_without_a_usable_account_says_when_there_is_one_again() {
    let groups = [group("home", &["a@x.com"], Rule::Order, None), group("work", &["b@x.com"], Rule::Order, None)];
    let providers = vec![main_card_of("a@x.com", 20.0, 10.0), card("b@x.com", 100.0, 5.0, P { five: Some(H), ..P::default() })];
    let t = setup(with(&groups), providers, &[], false);
    let went = t.switcher.start_in_group(Provider::Claude, Some("work"), || 0).await;
    assert_eq!(went, GroupStart::NoAccount { resets_at: Some(S + H) });
    // An account nobody has numbers of is tried: the user asked for it.
    let unread = card("b@x.com", 0.0, 0.0, P { status: Some(Status::Error), no_windows: true, ..P::default() });
    let t = setup(with(&groups), vec![main_card_of("a@x.com", 20.0, 10.0), unread], &[], false);
    assert!(matches!(t.switcher.start_in_group(Provider::Claude, Some("work"), || 0).await, GroupStart::Switched { .. }));
}

#[tokio::test]
async fn work_without_a_group_goes_back_to_the_default_one_but_never_against_the_user() {
    let groups = [group("home", &["b@x.com"], Rule::Order, None), group("work", &["a@x.com"], Rule::Order, None)];
    let t = setup(with(&groups), four(20.0), &[], false);
    // The user is on a by their own choice.
    assert_eq!(t.switcher.start_in_group(Provider::Claude, None, || 0).await, GroupStart::Ready);
    // Work with the other group took the account in use there.
    assert_eq!(t.switcher.start_in_group(Provider::Claude, Some("work"), || 0).await, GroupStart::Ready);
    assert!(t.swaps.lock().is_empty());
    assert!(matches!(t.switcher.start_in_group(Provider::Claude, None, || 0).await, GroupStart::Switched { .. }));

    // By hand to an account outside ends the turn of a group; one inside does not.
    let t = setup(with(&groups), four(20.0), &[], false);
    t.switcher.start_in_group(Provider::Claude, Some("work"), || 0).await;
    t.switcher.chosen_by_hand(Provider::Claude, "claude:main");
    assert!(t.switcher.snapshot().group.contains_key(&Provider::Claude));
    t.switcher.chosen_by_hand(Provider::Claude, "claude:c@x.com");
    assert!(t.switcher.snapshot().group.is_empty());
}
