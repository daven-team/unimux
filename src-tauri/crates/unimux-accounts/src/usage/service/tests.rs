//! Ports of the main cases of test/usage-service.test.ts.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use serde_json::json;

use super::*;
use crate::usage::types::{UsageWindow, WindowId};

struct Fx {
    _tmp: tempfile::TempDir,
    cache: PathBuf,
    now: Arc<Mutex<f64>>,
    refs: Arc<Mutex<Vec<AccountRef>>>,
    answer: Arc<Mutex<FetchResult>>,
    calls: Arc<AtomicUsize>,
    /// Every read takes this long (real time).
    delay: Option<Duration>,
    /// Every read fails with `network` while set.
    failing: Arc<AtomicBool>,
}

const T0: f64 = 1_791_720_000_000.0;

fn ok(id: &str, used: f64) -> FetchResult {
    let mut u = ProviderUsage::new(id, Provider::Claude, Status::Ok, T0, Source::Live);
    u.windows.push(UsageWindow { id: WindowId::FiveHour, used_percent: used, resets_at: 1_791_730_000.0 });
    u.email = Some("a@x.io".into());
    FetchResult { usage: u, retry_after_ms: None, failed: false }
}

fn err(id: &str, error: &str, retry: Option<f64>) -> FetchResult {
    let mut u = ProviderUsage::new(id, Provider::Claude, Status::Error, T0, Source::Live);
    u.error = Some(error.into());
    FetchResult { usage: u, retry_after_ms: retry, failed: false }
}

fn live_ref() -> AccountRef {
    AccountRef {
        id: "claude:main".into(),
        provider: "claude".into(),
        key: Some("a@x.io".into()),
        active: Some(true),
        ..Default::default()
    }
}

impl Fx {
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let cache = tmp.path().join("usage-cache.json");
        Self {
            _tmp: tmp,
            cache,
            now: Arc::new(Mutex::new(T0)),
            refs: Arc::new(Mutex::new(vec![live_ref()])),
            answer: Arc::new(Mutex::new(ok("claude:main", 10.0))),
            calls: Arc::default(),
            delay: None,
            failing: Arc::default(),
        }
    }

    /// Reads take 300 ms each.
    fn slow() -> Self {
        Self { delay: Some(Duration::from_millis(300)), ..Self::new() }
    }

    /// Every read fails with `network` until [`Self::set_failing`]`(false)`; then reads answer two windows.
    fn failing() -> Self {
        let f = Self::new();
        f.failing.store(true, Ordering::SeqCst);
        let mut good = ok("claude:main", 10.0);
        good.usage.windows.push(UsageWindow { id: WindowId::SevenDay, used_percent: 30.0, resets_at: 1_792_000_000.0 });
        *f.answer.lock() = good;
        f
    }

    fn set_failing(&self, failing: bool) {
        self.failing.store(failing, Ordering::SeqCst);
    }

    fn now(&self) -> f64 {
        *self.now.lock()
    }

    fn service(&self) -> Arc<UsageService> {
        self.service_with(|_| {})
    }

    fn service_with(&self, edit: impl FnOnce(&mut UsageOptions)) -> Arc<UsageService> {
        let (refs, answer, calls, now) = (self.refs.clone(), self.answer.clone(), self.calls.clone(), self.now.clone());
        let (delay, failing) = (self.delay, self.failing.clone());
        let mut o = UsageOptions::new(
            Arc::new(move || refs.lock().clone()),
            Arc::new(move |r: AccountRef| {
                calls.fetch_add(1, Ordering::SeqCst);
                let mut a = if failing.load(Ordering::SeqCst) { err(&r.id, "network", None) } else { answer.lock().clone() };
                a.usage.account_id = r.id.clone();
                async move {
                    if let Some(d) = delay {
                        tokio::time::sleep(d).await;
                    }
                    a
                }
                .boxed()
            }),
            self.cache.clone(),
            Arc::new(|| true),
            Arc::new(|| 0.0),
            tokio::runtime::Handle::current(),
        );
        o.now = Arc::new(move || *now.lock());
        edit(&mut o);
        UsageService::new(o)
    }

    fn advance(&self, ms: f64) {
        *self.now.lock() += ms;
    }

    fn calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }
}

#[tokio::test]
async fn spacing_per_account_and_the_refresh_button_guard() {
    let f = Fx::new();
    let s = f.service();
    let state = s.refresh(false, false, None).await;
    assert_eq!(state.providers.len(), 1);
    assert_eq!(state.providers[0].attempt_at, Some(T0));
    assert_eq!(f.calls(), 1);
    // Within 20 s: no run at all; after it, the 4 minute spacing per account.
    f.advance(10_000.0);
    s.refresh(false, false, None).await;
    f.advance(30_000.0);
    s.refresh(false, false, None).await;
    assert_eq!(f.calls(), 1);
    // A subject is read at once.
    s.refresh(true, true, Some(LIVE_CARD)).await;
    assert_eq!(f.calls(), 2);
    // The refresh button reads again after the 30 s guard.
    f.advance(31_000.0);
    s.refresh_now().await;
    assert_eq!(f.calls(), 3);
    // The cache was written with the account key and the read time.
    let cache: Value = serde_json::from_str(&std::fs::read_to_string(&f.cache).unwrap()).unwrap();
    assert_eq!(cache["version"], 2);
    assert_eq!(cache["entries"][0]["key"], "a@x.io");
    // Written like JSON.stringify: a whole number without ".0".
    assert_eq!(cache["reads"]["a@x.io"].as_f64(), Some(T0 + 71_000.0));
}

#[tokio::test]
async fn backoff_keeps_the_numbers_and_a_rate_limit_is_never_bypassed() {
    let f = Fx::new();
    let s = f.service();
    s.refresh(false, false, None).await;
    *f.answer.lock() = err("claude:main", "http-429", Some(60_000.0));
    f.advance(250_000.0);
    let state = s.refresh(false, false, None).await;
    let card = &state.providers[0];
    assert_eq!((card.status, card.source, card.error.as_deref()), (Status::Error, Source::Cache, Some("http-429")));
    assert_eq!(card.windows.len(), 1);
    // Retry-After + the 15 minute margin.
    assert_eq!(card.retry_at, Some(T0 + 250_000.0 + 60_000.0 + RETRY_AFTER_MARGIN_MS));
    f.advance(200_000.0);
    s.refresh_now().await;
    assert_eq!(f.calls(), 2, "the refresh button never bypasses a rate limit");
    // Another failure: the button goes through; without a Retry-After the backoff follows 5, 10, 20, 40, 60 minutes.
    *f.answer.lock() = err("claude:main", "http-500", None);
    f.advance(RETRY_AFTER_MARGIN_MS);
    s.refresh(false, false, None).await;
    assert_eq!(f.calls(), 3);
    f.advance(30_000.0);
    let state = s.refresh_now().await;
    assert_eq!(f.calls(), 4);
    let now = *f.now.lock();
    // The third failure in a row (the 429 was the first).
    assert_eq!(state.providers[0].retry_at, Some(now + 20.0 * 60_000.0));
    // A good read clears the hold.
    *f.answer.lock() = ok("claude:main", 50.0);
    s.refresh(true, true, Some("a@x.io")).await;
    let state = s.state();
    assert_eq!((state.providers[0].status, state.providers[0].retry_at), (Status::Ok, None));
}

/// 1.2.8: a 403 from the very first read keeps the time of that first refusal, so the read after the 30-minute hold that is
/// refused again makes the main account dead (before, `fetched_at` moved with every refusal and it never was).
#[tokio::test]
async fn a_403_from_the_first_read_keeps_the_time_of_the_first_refusal() {
    let f = Fx::new();
    let forbidden = |at: f64| {
        let mut u = ProviderUsage::new("claude:main", Provider::Claude, Status::Forbidden, at, Source::Live);
        u.error = Some("http-403".into());
        FetchResult { usage: u, retry_after_ms: None, failed: false }
    };
    *f.answer.lock() = forbidden(T0);
    let s = f.service();
    let state = s.refresh(false, false, None).await;
    let card = &state.providers[0];
    assert_eq!((card.status, card.fetched_at, card.attempt_at), (Status::Forbidden, T0, Some(T0)));
    assert_eq!(crate::auto_switch::dead_main(card), None, "a one-off 403 is never dead");
    // Held for 30 minutes: the card keeps its time.
    f.advance(10.0 * 60_000.0);
    let state = s.refresh(false, false, None).await;
    assert_eq!((f.calls(), state.providers[0].fetched_at), (1, T0));
    // The read after the hold is refused again: dead, measured from the first refusal.
    f.advance(21.0 * 60_000.0);
    let now = *f.now.lock();
    *f.answer.lock() = forbidden(now);
    let state = s.refresh(false, false, None).await;
    let card = &state.providers[0];
    assert_eq!((f.calls(), card.fetched_at, card.attempt_at), (2, T0, Some(now)));
    assert_eq!(crate::auto_switch::dead_main(card), Some(crate::auto_switch::Dead::Forbidden));
    // A good read starts over.
    let mut good = ok("claude:main", 10.0);
    good.usage.fetched_at = now;
    *f.answer.lock() = good;
    s.refresh(true, true, Some("a@x.io")).await;
    f.advance(60_000.0);
    *f.answer.lock() = forbidden(now + 60_000.0);
    let state = s.refresh(true, true, Some("a@x.io")).await;
    let card = &state.providers[0];
    assert_eq!((card.status, card.fetched_at), (Status::Forbidden, now));
    assert_eq!(crate::auto_switch::dead_main(card), None);
}

#[tokio::test]
async fn the_cache_survives_a_restart_as_remembered_numbers() {
    let f = Fx::new();
    let s = f.service();
    s.refresh(false, false, None).await;
    drop(s);
    let s = f.service();
    let state = s.state();
    assert_eq!((state.providers[0].status, state.providers[0].source), (Status::Ok, Source::Cache));
    // The first run of a process is eager: only the 30 s guard counts.
    f.advance(40_000.0);
    s.refresh(false, false, None).await;
    assert_eq!(f.calls(), 2);
}

#[tokio::test]
async fn a_legacy_cache_moves_to_the_saved_card_with_the_same_id() {
    let f = Fx::new();
    let legacy = json!({ "providers": [
        { "accountId": "claude:r1", "provider": "claude", "status": "ok", "source": "live", "fetchedAt": 1,
          "windows": [{ "id": "5h", "usedPercent": 33, "resetsAt": 5 }] },
    ], "backoff": { "claude:r1": { "until": T0 + 1e6, "failures": 2, "error": "http-500" } } });
    std::fs::write(&f.cache, legacy.to_string()).unwrap();
    f.refs.lock().push(AccountRef {
        id: "claude:r1".into(),
        provider: "claude".into(),
        config_dir: Some(PathBuf::from("/p/r1")),
        key: Some("b@x.io".into()),
        ..Default::default()
    });
    let s = f.service();
    let state = s.state();
    let saved = state.providers.iter().find(|p| p.account_id == "claude:r1").unwrap();
    assert_eq!((saved.windows[0].used_percent, saved.managed), (33.0, Some(true)));
    // Its hold came along: the first run (manual since 1.2.6) still reads it, a later automatic run does not.
    s.refresh(false, false, None).await;
    assert_eq!(f.calls(), 2);
    let hold = s.inner.lock().backoff.get("b@x.io").cloned();
    assert_eq!(hold, None, "the read succeeded, so the hold is gone");
}

fn saved_ref(id: &str, key: &str) -> AccountRef {
    AccountRef {
        id: id.into(),
        provider: "claude".into(),
        config_dir: Some(PathBuf::from(format!("/p/{id}"))),
        key: Some(key.into()),
        ..Default::default()
    }
}

/// 1.2.6: the first run of a process reads every account like the refresh button: holds restored from the cache (an error
/// backoff, a 403, a lapsed subscription) do not keep stale numbers after a start; only a rate-limit hold is respected. Later
/// automatic runs keep the holds as before.
#[tokio::test]
async fn the_first_run_after_a_start_reads_held_accounts_except_a_rate_limit() {
    let f = Fx::new();
    let held = |error: &str| json!({ "until": T0 + 1_000_000.0, "failures": 2, "error": error, "attemptAt": T0 - 60_000.0 });
    let numbers = |id: &str| {
        json!({ "accountId": id, "provider": "claude", "status": "ok", "source": "live", "fetchedAt": T0 - 600_000.0,
        "windows": [{ "id": "5h", "usedPercent": 50, "resetsAt": 1_791_730_000.0 }] })
    };
    let cache = json!({
        "version": 2,
        "entries": [
            { "key": "a@x.io", "usage": numbers("claude:main") },
            { "key": "e@x.io", "usage": numbers("claude:e") },
            { "key": "f@x.io", "usage": numbers("claude:f") },
            { "key": "r@x.io", "usage": numbers("claude:r") },
        ],
        "backoff": { "a@x.io": held("http-500"), "e@x.io": held("http-403"), "f@x.io": held("subscription-lapsed"),
                     "r@x.io": held("http-429") },
        // Read 10 minutes ago: past the 30 s start guard.
        "reads": { "a@x.io": T0 - 600_000.0, "e@x.io": T0 - 600_000.0, "f@x.io": T0 - 600_000.0, "r@x.io": T0 - 600_000.0 },
    });
    std::fs::write(&f.cache, cache.to_string()).unwrap();
    f.refs.lock().extend([saved_ref("claude:e", "e@x.io"), saved_ref("claude:f", "f@x.io"), saved_ref("claude:r", "r@x.io")]);
    let s = f.service();
    s.start();
    // The start's run reads the three accounts held for other reasons, not the rate-limited one.
    for _ in 0..200 {
        if s.inner.lock().pending.is_none() && f.calls() >= 3 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert_eq!(f.calls(), 3);
    let state = s.state();
    let card = |id: &str| state.providers.iter().find(|p| p.account_id == id).cloned().unwrap();
    for id in ["claude:main", "claude:e", "claude:f"] {
        let c = card(id);
        assert_eq!((c.status, c.source, c.windows[0].used_percent), (Status::Ok, Source::Live, 10.0), "{id}");
    }
    let r = card("claude:r");
    assert_eq!((r.status, r.error.as_deref(), r.retry_at), (Status::Error, Some("http-429"), Some(T0 + 1_000_000.0)));

    // A later automatic run keeps an error hold: only the first run of the process is manual.
    *f.answer.lock() = err("claude:main", "http-503", Some(3_600_000.0));
    f.advance(MIN_IDENTITY_GAP_MS + 1.0);
    s.refresh(false, false, None).await;
    assert_eq!(f.calls(), 6, "the three readable accounts failed now (the 429 one is still held)");
    f.advance(MIN_IDENTITY_GAP_MS + 1.0);
    s.refresh(false, false, None).await;
    assert_eq!(f.calls(), 6, "their new backoff holds them on an automatic run");
    s.stop();
}

/// 1.2.6: a lapsed subscription is held for 6 hours, drops its stale numbers, survives a restart as lapsed and is read
/// again after the hold (a renewed subscription comes back).
#[tokio::test]
async fn a_lapsed_subscription_is_held_for_six_hours_and_kept_across_a_restart() {
    let f = Fx::new();
    let s = f.service();
    s.refresh(false, false, None).await;
    assert_eq!(s.state().providers[0].windows.len(), 1);
    let mut lapsed = ProviderUsage::new("claude:main", Provider::Claude, Status::Lapsed, T0, Source::Live);
    lapsed.error = Some("subscription-lapsed".into());
    lapsed.plan = Some("Free".into());
    *f.answer.lock() = FetchResult { usage: lapsed, retry_after_ms: None, failed: false };
    f.advance(MIN_IDENTITY_GAP_MS + 1.0);
    let now = *f.now.lock();
    let p = s.refresh(false, false, None).await.providers[0].clone();
    assert_eq!((p.status, p.windows.len(), p.plan.as_deref()), (Status::Lapsed, 0, Some("Free")));
    assert_eq!(p.retry_at, Some(now + LAPSED_HOLD_MS));
    f.advance(3_600_000.0);
    s.refresh(false, false, None).await;
    assert_eq!(f.calls(), 2, "held");
    drop(s);

    let s = f.service();
    let p = s.state().providers[0].clone();
    assert_eq!((p.status, p.source, p.windows.len()), (Status::Lapsed, Source::Cache, 0), "lapsed at once after a restart");
    *f.answer.lock() = ok("claude:main", 20.0);
    f.advance(LAPSED_HOLD_MS);
    s.refresh(false, false, None).await;
    let p = s.state().providers[0].clone();
    assert_eq!((p.status, p.windows.len()), (Status::Ok, 1));
}

#[tokio::test]
async fn joining_callers_share_one_run_and_a_forced_one_follows() {
    let f = Fx::new();
    let s = f.service();
    let a = s.refresh(false, false, None);
    let b = s.refresh(false, false, None);
    let c = s.refresh(true, true, Some(LIVE_CARD));
    let (a, b, c) = futures::join!(a, b, c);
    assert_eq!(a.providers.len(), b.providers.len());
    assert_eq!(c.providers.len(), 1);
    // The subject was taken by the run already queued; the forced follow-up keeps the account's spacing.
    assert_eq!(f.calls(), 1);
    let g = s.inner.lock();
    assert!(g.pending.is_none() && g.follow_up.is_none());
}

// limit-alerts "${pollHidden ? 'goes on' : 'stops'} when pollHidden is ${pollHidden}"
#[tokio::test(start_paused = true)]
async fn polling_goes_on_while_hidden_only_with_poll_hidden() {
    for poll_hidden in [true, false] {
        let f = Fx::new();
        let (refs, answer, calls) = (f.refs.clone(), f.answer.clone(), f.calls.clone());
        let mut o = UsageOptions::new(
            Arc::new(move || refs.lock().clone()),
            Arc::new(move |r: AccountRef| {
                calls.fetch_add(1, Ordering::SeqCst);
                let mut a = answer.lock().clone();
                a.usage.account_id = r.id.clone();
                async move { a }.boxed()
            }),
            f.cache.clone(),
            Arc::new(|| true),
            Arc::new(|| 300_000.0),
            tokio::runtime::Handle::current(),
        );
        let start = tokio::time::Instant::now();
        o.now = Arc::new(move || T0 + start.elapsed().as_millis() as f64);
        o.poll_hidden = Some(Arc::new(move || poll_hidden));
        let s = UsageService::new(o);
        s.start();
        tokio::time::sleep(Duration::ZERO).await;
        s.set_active(false);
        tokio::time::sleep(Duration::from_millis(601_000)).await;
        assert_eq!(f.calls(), if poll_hidden { 3 } else { 1 }, "pollHidden {poll_hidden}");
        s.stop();
    }
}

/// 1.2.6: one slow account does not hold back the others: each finished read reaches the progress listeners at once
/// (throttled to PROGRESS_GAP), the complete run reaches `on_change` once, with every account.
#[tokio::test]
async fn a_slow_account_does_not_hold_back_the_fresh_numbers_of_the_others() {
    let f = Fx::new();
    f.refs.lock().extend([saved_ref("claude:f2", "f2@x.io"), saved_ref("claude:slow", "slow@x.io")]);
    let gate = Arc::new(tokio::sync::Notify::new());
    let (refs, now) = (f.refs.clone(), f.now.clone());
    let fetch_gate = gate.clone();
    let mut o = UsageOptions::new(
        Arc::new(move || refs.lock().clone()),
        Arc::new(move |r: AccountRef| {
            let mut a = ok(&r.id, if r.id == "claude:slow" { 70.0 } else { 20.0 });
            a.usage.account_id = r.id.clone();
            let gate = (r.id == "claude:slow").then(|| fetch_gate.clone());
            async move {
                if let Some(g) = gate {
                    g.notified().await;
                }
                a
            }
            .boxed()
        }),
        f.cache.clone(),
        Arc::new(|| true),
        Arc::new(|| 0.0),
        tokio::runtime::Handle::current(),
    );
    o.now = Arc::new(move || *now.lock());
    let s = UsageService::new(o);
    let progress: Arc<Mutex<Vec<UsageState>>> = Arc::default();
    let complete: Arc<Mutex<Vec<UsageState>>> = Arc::default();
    let (p, c) = (progress.clone(), complete.clone());
    s.on_progress(Arc::new(move |st| p.lock().push(st.clone())));
    s.on_change(Arc::new(move |st| c.lock().push(st.clone())));
    let run = tokio::spawn(s.refresh(false, false, None));
    let fresh = |st: &UsageState, id: &str| {
        st.providers.iter().any(|u| u.account_id == id && u.source == Source::Live && u.windows[0].used_percent == 20.0)
    };
    // Both fast accounts show up while the slow read is still in flight.
    let mut seen = false;
    for _ in 0..400 {
        if progress.lock().last().is_some_and(|st| fresh(st, "claude:main") && fresh(st, "claude:f2")) {
            seen = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert!(seen, "the fast accounts' numbers came before the slow read finished");
    {
        let p = progress.lock();
        assert!((1..=2).contains(&p.len()), "throttled: {} progress states", p.len());
        assert!(p.iter().all(|st| !st.providers.iter().any(|u| u.account_id == "claude:slow")));
    }
    assert!(complete.lock().is_empty(), "no complete state before the slow read finished");
    assert!(!run.is_finished());
    gate.notify_one();
    let state = run.await.unwrap();
    let pct = |st: &UsageState, id: &str| st.providers.iter().find(|u| u.account_id == id).map(|u| u.windows[0].used_percent);
    assert_eq!(
        (pct(&state, "claude:main"), pct(&state, "claude:f2"), pct(&state, "claude:slow")),
        (Some(20.0), Some(20.0), Some(70.0))
    );
    let complete = complete.lock();
    assert_eq!(complete.len(), 1);
    assert_eq!(pct(&complete[0], "claude:slow"), Some(70.0));
    assert_eq!(complete[0].providers.len(), 3);
}

#[test]
fn usage_backoff_steps() {
    use crate::retry_after::usage_backoff_ms;
    let min = 60_000.0;
    assert_eq!([1, 2, 3, 4, 5, 9].map(usage_backoff_ms), [5.0 * min, 10.0 * min, 20.0 * min, 40.0 * min, 60.0 * min, 60.0 * min]);
    assert_eq!(usage_backoff_ms(0), 0.0);
}

#[tokio::test]
async fn a_read_is_reused_for_four_minutes_and_one_account_reads_once_at_a_time() {
    let f = Fx::slow();
    let s = f.service();
    s.refresh(false, false, None).await;
    f.advance(230_000.0);
    s.refresh(false, false, None).await;
    assert_eq!(f.calls(), 1);
    f.advance(11_000.0);
    let (a, b) = tokio::join!(s.refresh(true, true, Some(LIVE_CARD)), s.refresh(true, true, Some(LIVE_CARD)));
    let _ = (a, b);
    assert_eq!(f.calls(), 2);
    assert!(s.inner.lock().in_flight.is_empty(), "no read left marked as in flight");
}

#[tokio::test]
async fn a_new_sign_in_or_credentials_file_clears_the_backoff() {
    let f = Fx::failing();
    let s = f.service();
    s.refresh(false, false, None).await;
    let held = s.state().providers[0].retry_at.unwrap();
    assert_eq!(held - f.now(), 5.0 * 60_000.0);
    f.set_failing(false);
    s.refresh(true, true, Some(LIVE_CARD)).await; // a finished sign-in
    assert!(s.state().providers[0].retry_at.is_none());
    assert_eq!(s.state().providers[0].windows.len(), 2);
}

#[tokio::test]
async fn a_read_that_times_out_or_panics_does_not_leave_the_account_in_flight() {
    let f = Fx::slow();
    let s = f.service_with(|o| o.fetch_timeout = Duration::from_millis(50));
    let state = s.refresh(false, false, None).await;
    assert_eq!(state.providers[0].error.as_deref(), Some("timeout"));
    assert!(s.inner.lock().in_flight.is_empty());

    let f = Fx::new();
    let s = f.service_with(|o| o.fetch_account = Arc::new(|_| async { panic!("bad fetcher") }.boxed()));
    let state = s.refresh(false, false, None).await;
    assert_eq!(state.providers[0].error.as_deref(), Some("network"));
    assert!(s.inner.lock().in_flight.is_empty());
    // The next read of the account goes through (after the 5 minute backoff).
    f.advance(5.0 * 60_000.0);
    s.refresh(false, false, None).await;
    assert_eq!(s.state().providers[0].attempt_at, Some(f.now()));
}
