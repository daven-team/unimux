//! 1.2.8: a state of the limits that comes while "switch now" or an accepted offer runs is looked at when it ends (before,
//! only `on_state`'s own loop took a parked state, so it waited for the next poll), and the busy retry backs off.

use super::*;

#[tokio::test]
async fn a_state_parked_while_switch_now_runs_is_looked_at_when_it_ends() {
    let dir = tempfile::tempdir().unwrap();
    let calm = vec![
        main_card_of("a@x.com", 50.0, 10.0),
        card("b@x.com", 5.0, 5.0, P::default()),
        card("c@x.com", 10.0, 10.0, P::default()),
    ];
    let swaps: Arc<Mutex<Vec<String>>> = Arc::default();
    let gate = Arc::new(tokio::sync::Notify::new());
    let started = Arc::new(tokio::sync::Notify::new());
    let (sw, g, st, state) = (swaps.clone(), gate.clone(), started.clone(), calm.clone());
    let switcher = AutoSwitcher::new(AutoSwitcherOptions {
        file: dir.path().join("auto-switch.json"),
        settings: Arc::new(on),
        providers: Arc::new(move || state.clone()),
        supported: Arc::new(|_| true),
        busy: Arc::new(|| false),
        validate: Arc::new(|_, _| async { None }.boxed()),
        swap: Arc::new(move |_, id| {
            let first = {
                let mut s = sw.lock();
                s.push(id.clone());
                s.len() == 1
            };
            let (g, st) = (g.clone(), st.clone());
            async move {
                if first {
                    // The user's switch to `c` hangs, then fails (no cooldown starts).
                    st.notify_one();
                    g.notified().await;
                    return SwapResult::fail(SwapError::Transient);
                }
                SwapResult::ok(Some(id.replace("claude:", "")))
            }
            .boxed()
        }),
        working: Arc::new(|_| false),
        notify: Arc::new(|_| {}),
        changed: Arc::new(|| {}),
        now: Arc::new(|| NOW),
        rt: tokio::runtime::Handle::current(),
    });
    let s = switcher.clone();
    let manual = tokio::spawn(async move { s.switch_now(Provider::Claude, Some("c@x.com")).await });
    started.notified().await;
    // Meanwhile a poll says the main account crossed its line: parked, since the switch runs.
    let hot = [vec![main_card_of("a@x.com", 96.0, 10.0)], calm[1..].to_vec()].concat();
    switcher.on_state(hot).await;
    assert_eq!(*swaps.lock(), ["claude:c@x.com"]);
    gate.notify_one();
    assert_eq!(manual.await.unwrap(), SwapResult::fail(SwapError::Transient));
    for _ in 0..200 {
        if swaps.lock().len() >= 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert_eq!(*swaps.lock(), ["claude:c@x.com", "claude:b@x.com"], "the parked state switched without waiting for a poll");
    // The evaluation ended: the next state runs at once (not parked behind a stuck `running`).
    assert!(!switcher.inner.lock().running);
}

#[test]
fn the_busy_retry_backs_off_to_80_seconds() {
    let delays: Vec<u64> = (0..7).map(|n| busy_retry_delay(n).as_secs()).collect();
    assert_eq!(delays, [5, 10, 20, 40, 80, 80, 80]);
}

#[tokio::test]
async fn a_busy_retry_counts_up_and_a_calm_state_starts_over() {
    let providers = vec![main_card_of("a@x.com", 96.0, 10.0), card("b@x.com", 5.0, 5.0, P::default())];
    let t = setup(on(), providers.clone(), &[], true);
    t.switcher.on_state(providers.clone()).await;
    assert_eq!(t.switcher.inner.lock().busy_retries, 1);
    t.switcher.dispose();
    t.switcher.on_state(providers.clone()).await;
    assert_eq!(t.switcher.inner.lock().busy_retries, 2);
    t.switcher.dispose();
    t.busy.store(false, Ordering::SeqCst);
    t.switcher.on_state(providers).await;
    assert_eq!(t.switcher.inner.lock().busy_retries, 0);
    assert_eq!(*t.swaps.lock(), ["claude:b@x.com"]);
}
