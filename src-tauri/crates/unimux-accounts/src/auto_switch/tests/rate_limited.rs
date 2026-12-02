//! 1.2.8 (after cswap #588/#620): a main account whose usage reads are refused with a 429. Its kept numbers are a lower
//! bound (a crossing switches as usual); below every line on numbers older than `STALE_MAIN_MS` it is left (`Stale`) only for
//! an account read just now with `LANDING_ROOM` under every line.

use super::*;

const MIN: f64 = 60_000.0;

/// The main account whose latest read was refused with a 429, its last good numbers `age_ms` old (kept, like the usage
/// service does).
fn limited(email: &str, five: f64, seven: f64, age_ms: f64) -> ProviderUsage {
    let mut u = card(
        email,
        five,
        seven,
        P {
            active: true,
            status: Some(Status::Error),
            source: Some(Source::Cache),
            fetched_at: Some(NOW - age_ms),
            ..P::default()
        },
    );
    u.error = Some("http-429".into());
    u.attempt_at = Some(NOW - MIN);
    u
}

/// A saved account read `age_ms` ago.
fn read(email: &str, five: f64, seven: f64, age_ms: f64) -> ProviderUsage {
    card(email, five, seven, P { fetched_at: Some(NOW - age_ms), ..P::default() })
}

fn none() -> AutoSwitchMemory {
    AutoSwitchMemory::default()
}

#[test]
fn a_rate_limited_main_at_a_line_switches_on_its_kept_numbers() {
    let providers = vec![limited("a@x.com", 100.0, 40.0, 30.0 * MIN), read("b@x.com", 10.0, 10.0, 10.0 * MIN)];
    match plan(&providers, &on(), &none(), NOW) {
        Plan::Act { switch: true, reason: Reason::Limit, trigger: Some(t), candidates, .. } => {
            assert_eq!((t.window, t.percent), (WindowId::FiveHour, 100.0));
            assert_eq!(keys(&candidates), ["b@x.com"]);
        }
        other => panic!("{other:?}"),
    }
    // Just at the line, a token renewal 429 the same.
    let mut at_line = limited("a@x.com", 95.0, 40.0, MIN);
    at_line.error = Some("refresh-http-429".into());
    assert_eq!(switch_trigger(&at_line, &on(), NOW).map(|t| t.percent), Some(95.0));
    // Everyone over the thresholds: the at-limit escape, as with numbers read now.
    let over = vec![limited("a@x.com", 100.0, 40.0, 30.0 * MIN), read("b@x.com", 96.0, 10.0, MIN)];
    assert!(matches!(plan(&over, &on(), &none(), NOW), Plan::Act { reason: Reason::Escape, .. }));
    // Another failure, kept numbers of an Ok read and an expired sign-in never count.
    let mut network = limited("a@x.com", 100.0, 40.0, 30.0 * MIN);
    network.error = Some("network".into());
    assert!(switch_trigger(&network, &on(), NOW).is_none());
    assert!(!stale_main(&network, NOW));
    let mut cached = main_card_of("a@x.com", 100.0, 40.0);
    cached.source = Source::Cache;
    assert!(switch_trigger(&cached, &on(), NOW).is_none());
    let mut expired = limited("a@x.com", 100.0, 40.0, 30.0 * MIN);
    expired.status = Status::Expired;
    assert!(switch_trigger(&expired, &on(), NOW).is_none() && !rate_limited_main(&expired));
}

#[test]
fn a_rate_limited_main_below_its_lines_leaves_for_a_freshly_read_account_with_room() {
    let providers =
        vec![limited("a@x.com", 40.0, 40.0, 10.0 * MIN), read("b@x.com", 10.0, 10.0, MIN), read("c@x.com", 5.0, 5.0, 10.0 * MIN)];
    match plan(&providers, &on(), &none(), NOW) {
        Plan::Act { switch: true, reason: Reason::Stale, trigger: None, candidates, .. } => {
            // `c` has more room but was read 10 minutes ago: only a fresh reading is a landing.
            assert_eq!(keys(&candidates), ["b@x.com"]);
        }
        other => panic!("{other:?}"),
    }
    // Numbers from 4 minutes ago still count as below.
    let recent = [vec![limited("a@x.com", 40.0, 40.0, 4.0 * MIN)], providers[1..].to_vec()].concat();
    assert_eq!(plan(&recent, &on(), &none(), NOW), Plan::None(Skip::Below));
    // No numbers at all: nobody knows where it stands.
    let mut bare = limited("a@x.com", 0.0, 0.0, 0.0);
    bare.windows.clear();
    assert!(stale_main(&bare, NOW));
    // A chosen account stays the only one looked at.
    let mut target = on();
    target.target.insert(Provider::Claude, "c@x.com".into());
    assert_eq!(plan(&providers, &target, &none(), NOW), Plan::None(Skip::NoCandidate));
}

#[test]
fn a_rate_limited_main_stays_without_a_fresh_landing_and_says_nothing() {
    let main = limited("a@x.com", 40.0, 40.0, 10.0 * MIN);
    assert_eq!(plan(std::slice::from_ref(&main), &on(), &none(), NOW), Plan::None(Skip::NoCandidate));
    let old = vec![main.clone(), read("b@x.com", 10.0, 10.0, 4.0 * MIN)];
    assert_eq!(plan(&old, &on(), &none(), NOW), Plan::None(Skip::NoCandidate));
    // Every other account over a threshold: no escape and no "exhausted" notice.
    let over = vec![main.clone(), read("b@x.com", 96.0, 10.0, MIN), read("c@x.com", 100.0, 10.0, MIN)];
    assert_eq!(plan(&over, &on(), &none(), NOW), Plan::None(Skip::NoCandidate));
}

#[test]
fn two_rate_limited_accounts_never_ping_pong() {
    let a = limited("a@x.com", 40.0, 40.0, 10.0 * MIN);
    let mut b = card(
        "b@x.com",
        10.0,
        10.0,
        P { status: Some(Status::Error), source: Some(Source::Cache), fetched_at: Some(NOW - 10.0 * MIN), ..P::default() },
    );
    b.error = Some("http-429".into());
    assert_eq!(plan(&[a.clone(), b.clone()], &on(), &none(), NOW), Plan::None(Skip::NoCandidate));
    // After a stale switch A -> B: the cooldown holds, and A (still refused) is no landing for B.
    let memory = remember_switch(&none(), Provider::Claude, &a, None, NOW, Some("b@x.com"), None);
    assert!(memory.left.is_empty(), "a rate-limited main account gets no left mark");
    let b_main = limited("b@x.com", 10.0, 10.0, 10.0 * MIN);
    let mut a_saved = a.clone();
    a_saved.active = false;
    a_saved.managed = Some(true);
    a_saved.account_id = "claude:a@x.com".into();
    assert_eq!(plan(&[b_main.clone(), a_saved.clone()], &on(), &memory, NOW + MIN), Plan::None(Skip::Cooldown));
    let later = NOW + 20.0 * MIN;
    assert_eq!(plan(&[b_main.clone(), a_saved], &on(), &memory, later), Plan::None(Skip::NoCandidate));
    // Once A reads again it can take over (it was not marked as left).
    let a_back = card("a@x.com", 40.0, 40.0, P { fetched_at: Some(later - MIN), ..P::default() });
    assert!(matches!(plan(&[b_main, a_back], &on(), &memory, later), Plan::Act { reason: Reason::Stale, .. }));
    // An account left because of a limit is no landing before that limit reset.
    let left = AutoSwitchMemory {
        left: vec![Mark {
            provider: Provider::Claude,
            key: "b@x.com".into(),
            window: WindowId::FiveHour,
            resets_at: S + 5.0 * H,
        }],
        ..none()
    };
    let fresh = vec![a, read("b@x.com", 10.0, 10.0, MIN)];
    assert_eq!(plan(&fresh, &on(), &left, NOW), Plan::None(Skip::NoCandidate));
}

#[test]
fn a_stale_switch_needs_landing_room_under_every_line() {
    let main = limited("a@x.com", 40.0, 40.0, 10.0 * MIN);
    // 88 % under a 95 % line: 7 points, less than the landing room.
    let tight = vec![main.clone(), read("b@x.com", 88.0, 10.0, MIN)];
    assert_eq!(plan(&tight, &on(), &none(), NOW), Plan::None(Skip::NoCandidate));
    // Never on an account at 98 %, even with its weekly line off.
    let mut no_weekly = on();
    no_weekly.seven_day.enabled = false;
    let full = vec![main.clone(), read("b@x.com", 10.0, 98.0, MIN)];
    assert_eq!(plan(&full, &no_weekly, &none(), NOW), Plan::None(Skip::NoCandidate));
    assert_eq!(plan(&full, &on(), &none(), NOW), Plan::None(Skip::NoCandidate));
    // 85 % under 95 %: exactly the landing room.
    let roomy = vec![main, read("b@x.com", 85.0, 10.0, MIN)];
    assert!(matches!(plan(&roomy, &on(), &none(), NOW), Plan::Act { reason: Reason::Stale, .. }));
}

#[test]
fn the_stale_offer_is_told_once_in_an_hour() {
    let ask = AutoSwitchSettings { mode: Mode::Ask, ..on() };
    let providers = vec![limited("a@x.com", 40.0, 40.0, 10.0 * MIN), read("b@x.com", 10.0, 10.0, MIN)];
    assert!(matches!(plan(&providers, &ask, &none(), NOW), Plan::Act { switch: false, reason: Reason::Stale, .. }));
    let (window, resets_at) = stale_offer_mark(NOW);
    let told = remember_told(&none(), Provider::Claude, &offer_key("stale", "a@x.com"), window, resets_at, NOW);
    assert_eq!(plan(&providers, &ask, &told, NOW), Plan::None(Skip::Offered));
    assert_eq!(plan(&providers, &ask, &told, NOW + 59.0 * MIN), Plan::None(Skip::Offered));
    // An hour later, with `b` read again: offered again.
    let later = NOW + 61.0 * MIN;
    let fresh = vec![providers[0].clone(), read("b@x.com", 10.0, 10.0, NOW - later + MIN)];
    assert!(matches!(plan(&fresh, &ask, &told, later), Plan::Act { switch: false, .. }));
}

#[tokio::test]
async fn a_rate_limited_main_is_switched_with_its_own_notice_and_no_left_mark() {
    let providers = vec![limited("a@x.com", 40.0, 40.0, 10.0 * MIN), read("b@x.com", 10.0, 10.0, MIN)];
    let t = setup(on(), providers.clone(), &[], false);
    t.switcher.on_state(providers).await;
    assert_eq!(*t.swaps.lock(), ["claude:b@x.com"]);
    assert_eq!(*t.notices.lock(), ["StaleSwitched:b@x.com"]);
    let memory = t.switcher.snapshot();
    assert_eq!((memory.left.len(), memory.last.get(&Provider::Claude)), (0, Some(&NOW)));
}

#[tokio::test]
async fn a_stale_offer_holds_and_can_be_accepted() {
    let providers = vec![limited("a@x.com", 40.0, 40.0, 10.0 * MIN), read("b@x.com", 10.0, 10.0, MIN)];
    let t = setup(AutoSwitchSettings { mode: Mode::Ask, ..on() }, providers.clone(), &[], false);
    t.switcher.on_state(providers.clone()).await;
    assert_eq!(*t.notices.lock(), ["StaleOffer:b@x.com"]);
    let offer = t.switcher.current_offer().unwrap();
    assert_eq!((offer.reason, offer.to_value()["reason"].as_str()), (Reason::Stale, Some("stale")));
    t.switcher.on_state(providers).await;
    assert!(t.switcher.current_offer().is_some());
    assert_eq!(t.notices.lock().len(), 1);
    assert_eq!(t.switcher.accept_offer().await, SwapResult::ok(Some("b@x.com".into())));
    assert!(t.switcher.snapshot().left.is_empty());
}
