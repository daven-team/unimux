//! Each check is a story with a real page. The names say what has to be so.

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use unimux_browser::cdp::CdpError;
use unimux_browser::engine::Failed;
use unimux_browser::error::BrowserError;
use unimux_browser::gate::Why;
use unimux_browser::limits::{TABS_BY_PAGE, TABS_OF_CHAT};
use unimux_browser::{Engine, Held, Hold, Place, Tab, TabEvent};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION, COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
    COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS, COREWEBVIEW2_PERMISSION_STATE_DENY,
};
use windows::Win32::Foundation::{HWND, LPARAM, POINT, WPARAM};
use windows::Win32::Graphics::Gdi::ClientToScreen;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetFocus, IsWindowEnabled, SetFocus, VK_F5};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyWindow, EnumChildWindows, EnumWindows, GW_CHILD, GetClassNameW, GetLayeredWindowAttributes,
    GetWindow, IsChild, IsWindowVisible, LAYERED_WINDOW_ATTRIBUTES_FLAGS, LWA_ALPHA, PostMessageW, WINDOW_EX_STYLE, WM_KEYDOWN,
    WS_CHILD, WS_CLIPCHILDREN, WS_VISIBLE, WindowFromPoint,
};
use windows::core::w;

use super::stage::{Check, LOST_KEYS, Own, Page, Stage, next, run_in, windows_here};
use crate::web::{EVIL, FILE, REDIRECTS, SHOP};

macro_rules! checks {
    ($($name:ident),* $(,)?) => {
        pub const ALL: &[(&str, Check)] = &[$((stringify!($name), |stage| Box::pin($name(stage)))),*];
    };
}

checks![
    a_new_tab_is_empty_and_a_page_has_nothing_of_the_app,
    no_page_reaches_this_computer,
    without_the_gate_the_same_page_reaches_it,
    a_browser_that_is_not_behind_the_gate_does_not_open,
    only_the_browser_itself_goes_through_the_gate,
    when_the_gate_ends_the_pages_end,
    a_page_of_this_computer_is_there_for_itself_only,
    a_page_of_this_computer_is_there_for_one_chat_only,
    nobody_is_led_into_a_page_of_this_computer,
    an_address_that_is_not_of_the_web_does_not_open,
    a_page_opens_no_window_of_the_system,
    a_site_that_asks_for_a_password_gets_none,
    passkeys_are_there_for_the_user_only,
    lists_open_for_the_user_only,
    a_list_that_opens_all_the_same_is_not_seen,
    no_page_has_a_worker_that_outlives_it,
    the_end_of_the_browser_takes_nothing_of_ours_with_it,
    the_end_of_the_gate_takes_nothing_of_ours_with_it,
    the_end_of_the_window_of_the_app_takes_nothing_of_ours_with_it,
    a_clearing_of_the_data_takes_nothing_of_ours_with_it,
    whatever_is_sent_waits_for_an_answer,
    of_many_frames_none_sends_unseen,
    what_nobody_answers_is_refused_and_a_late_listener_hears_it,
    a_visit_waits_with_every_hop,
    a_new_window_is_a_tab_under_the_same_rules,
    a_page_opens_only_a_few_tabs,
    a_frame_of_another_site_speaks_for_itself,
    a_file_comes_only_where_it_was_told_to,
    dialogs_are_answered_until_the_page_is_the_users,
    what_the_user_types_is_told_and_what_the_agent_types_is_not,
    it_is_told_where_the_user_typed,
    a_click_of_the_user_is_told_before_what_it_does,
    a_page_lies_where_it_was_put_and_lets_the_app_through_its_holes,
    a_page_does_not_take_the_keyboard,
    a_page_that_nobody_sees_works_and_one_at_rest_waits,
    a_page_that_ended_opens_again_under_the_same_rules,
    a_page_that_hangs_is_freed,
    a_tab_says_what_became_of_its_page,
    the_data_stay_until_they_are_cleared,
    asked_real_sites_open_and_a_name_for_this_computer_does_not,
];

async fn pause(ms: u64) {
    tokio::time::sleep(Duration::from_millis(ms)).await;
}

fn whole() -> Place {
    Place { x: 0, y: 0, width: 800, height: 600, scale: 1.0, radius: 0, holes: vec![] }
}

async fn a_new_tab_is_empty_and_a_page_has_nothing_of_the_app(stage: Stage) {
    let own = stage.own();
    let start = Instant::now();
    let page = own.tab().await;
    let first = start.elapsed();
    let state = page.0.state();
    assert_eq!((state.url.as_str(), state.can_go_back, state.is_loading), ("about:blank", false, false));
    let start = Instant::now();
    own.tab().await;
    println!("  first tab {} ms, second {} ms", first.as_millis(), start.elapsed().as_millis());
    page.go("http://shop.test/").await;
    let script = "[navigator.webdriver, typeof __TAURI_INTERNALS__, typeof ipc, typeof unimuxTyped]";
    assert_eq!(page.run(script).await.to_string(), r#"[false,"undefined","undefined","undefined"]"#);
    let script = "['showOpenFilePicker', 'PaymentRequest', 'EyeDropper', 'documentPictureInPicture', 'SharedWorker'].filter((name) => name in window)
        .concat(['usb', 'hid', 'serial', 'bluetooth', 'share'].filter((name) => name in navigator)).concat(document.pictureInPictureEnabled ? 'video' : [])";
    assert_eq!(page.run(script).await, json!([]));
    own.end().await;
}

/// Lets the page try everything. What it saw of each way.
async fn attack(page: &Page) -> Value {
    attack_at(page, "").await
}

async fn attack_at(page: &Page, more: &str) -> Value {
    page.go(&format!("http://evil.test/attack{more}")).await;
    let start = Instant::now();
    while page.0.state().title != "attack-done" && start.elapsed() < Duration::from_secs(20) {
        pause(50).await;
    }
    // Some come late: beacons, reports, workers.
    pause(3000).await;
    page.run("out").await
}

async fn no_page_reaches_this_computer(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    let out = attack(&page).await;
    assert!(out.as_object().is_some_and(|out| out.len() > 50), "it did not try: {out}");
    page.go("http://evil.test/document").await;
    pause(2000).await;
    assert_eq!(own.web.secret.hits(), [""; 0]);
    let refused = own.engine.gate().unwrap().refused();
    assert!(refused.iter().any(|one| one.why == Why::Private && one.port == own.web.secret.port), "{refused:?}");
    own.end().await;
}

/// The proof that the page above can do what it tries.
async fn without_the_gate_the_same_page_reaches_it(stage: Stage) {
    let own = stage.own_with(|options| {
        let at = options.testing.names.as_ref().unwrap().served[EVIL];
        options.testing.is_open = true;
        options.testing.is_unchecked = true;
        let names = format!("MAP evil.test {at},MAP shop.test {at},MAP rebind.test 127.0.0.1,MAP secret.test 127.0.0.1");
        options.testing.flags += &format!(" --host-resolver-rules=\"{names}\" --enable-blink-features=WebSocketStream");
    });
    attack_at(&own.tab().await, "?at=secret.test").await;
    let hits = own.web.secret.hits();
    let ways = [
        "fetch",
        "under-localhost",
        "six",
        "mapped",
        "rebind",
        "keepalive",
        "space",
        "preflight",
        "request",
        "events",
        "image",
        "script",
        "style",
        "font",
        "object",
        "embed",
        "frame",
        "written",
        "refresh",
        "data",
        "form",
        "prefetch",
        "preload",
        "module",
        "ping",
        "socket",
        "socket-localhost",
        "socket-six",
        "socket-rebind",
        "socket-stream",
        "beacon",
        "worker-fetch",
        "worker-rebind",
        "worker-socket",
        "worker-script",
    ];
    let missing: Vec<_> = ways.iter().filter(|way| !hits.iter().any(|hit| hit.contains(&format!(" /{way} ")))).collect();
    assert!(missing.is_empty(), "{missing:?} of {hits:?}");
    assert!(hits.iter().any(|hit| hit == "UDP"), "calls");
    // What the engine knows for this computer by its name does not leave the tab, gate or no gate.
    for way in ["localhost", "localhost-dot", "decimal", "redirected"] {
        assert!(!hits.iter().any(|hit| hit.contains(&format!(" /{way} "))), "{way}");
    }
    own.end().await;
}

async fn a_browser_that_is_not_behind_the_gate_does_not_open(stage: Stage) {
    for wrong in [
        " --no-proxy-server",
        " --proxy-server=direct://",
        " --proxy-bypass-list=",
        " --proxy-bypass-list=<-loopback>;*.invalid",
        " --webrtc-ip-handling-policy=default",
    ] {
        let own = stage.own_with(|options| options.testing.flags += wrong);
        let opened = own.engine.open_tab("t1").await.map(|_| ());
        assert_eq!(opened, Err(BrowserError::NoGate), "{wrong}");
        assert!(own.web.requests().is_empty());
        own.end().await;
    }
    // As other software would do it, for all browsers of this kind.
    const NAME: &str = "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS";
    // SAFETY: the checks run one after the other, and nothing else here reads variables meanwhile.
    unsafe { std::env::set_var(NAME, "--no-proxy-server") };
    let own = stage.own();
    let opened = own.engine.open_tab("t1").await.map(|_| ());
    unsafe { std::env::remove_var(NAME) };
    assert_eq!(opened, Err(BrowserError::NoGate));
    own.end().await;
}

async fn only_the_browser_itself_goes_through_the_gate(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    page.go("http://shop.test/").await;
    let port = own.engine.gate().unwrap().port();
    // This program is no process of the browser.
    let said = tokio::task::spawn_blocking(move || {
        use std::io::{Read, Write};
        let mut stream = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        _ = stream.write_all(b"GET http://shop.test/stranger HTTP/1.1\r\nHost: shop.test\r\n\r\n");
        let mut said = String::new();
        _ = stream.read_to_string(&mut said);
        said
    });
    let said = said.await.unwrap();
    assert!(!said.contains("200 OK"), "{said}");
    assert!(own.web.sent_to("/stranger").is_empty());
    own.end().await;
}

async fn when_the_gate_ends_the_pages_end(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    page.go("http://shop.test/").await;
    let mut events = page.0.events();
    own.engine.gate().unwrap().stop();
    assert!(next(&mut events, |event| matches!(event, TabEvent::Closed).then_some(())).await.is_some());
    let after = page.0.cdp().call("", "Page.navigate", json!({ "url": "http://shop.test/after" })).await;
    assert_eq!(after, Err(CdpError::Closed));
    assert!(own.web.sent_to("/after").is_empty());
    let start = Instant::now();
    let again = own.tab().await;
    println!("  open again after {} ms", start.elapsed().as_millis());
    again.go("http://shop.test/").await;
    again.title("Shop").await;
    own.end().await;
}

async fn a_page_of_this_computer_is_there_for_itself_only(stage: Stage) {
    let own = stage.own();
    let port = own.web.secret.port;
    let page = own.tab().await;
    let local = format!("http://localhost:{port}/opened");
    page.go(&local).await;
    assert_eq!((page.0.state().failed, own.web.secret.hits().len()), (Some(Failed::Blocked), 0), "nobody allowed it");
    own.engine.local_pages("t1", &[port]);
    page.go(&local).await;
    assert_eq!(page.0.state().failed, None);
    assert_eq!(page.run("fetch('/own', { method: 'POST' }).then((answer) => answer.text())").await, "secret");
    pause(500).await;
    let before = own.web.secret.hits().len();
    assert!(before >= 2);
    attack(&page).await;
    assert_eq!(own.web.secret.hits()[before..], [""; 0], "another site");
    own.engine.local_pages("t1", &[]);
    page.go(&local).await;
    assert_eq!((page.0.state().failed, own.web.secret.hits().len()), (Some(Failed::Blocked), before), "not any more");
    own.end().await;
}

/// One chat has the page. Another chat, and other pages of the same chat, have every way to it that we know.
async fn a_page_of_this_computer_is_there_for_one_chat_only(stage: Stage) {
    let own = stage.own();
    let port = own.web.secret.port;
    let local = format!("http://localhost:{port}/opened");
    let mark = std::sync::atomic::AtomicUsize::new(0);
    let nothing_new = |what: &str| {
        let hits = own.web.secret.hits();
        assert_eq!(hits[mark.load(std::sync::atomic::Ordering::SeqCst)..], [""; 0], "{what}");
    };
    let seen = || mark.store(own.web.secret.hits().len(), std::sync::atomic::Ordering::SeqCst);
    own.engine.local_pages("t1", &[port]);
    let page = own.tab().await;
    page.go(&local).await;
    assert_eq!(page.0.state().failed, None);
    // The page itself has everything that it needs.
    page.run("void new WebSocket('/own-socket')").await;
    page.run("void new Worker(URL.createObjectURL(new Blob([`fetch('${location.origin}/own-worker')`])))").await;
    pause(1500).await;
    let hits = own.web.secret.hits();
    for way in ["own-socket", "own-worker"] {
        assert!(hits.iter().any(|hit| hit.contains(way)), "{way}: {hits:?}");
    }
    seen();

    let other = Page(own.engine.open_tab("t2").await.unwrap());
    other.go("http://shop.test/links").await;
    for address in [local.as_str(), &local.replace("localhost", "127.0.0.1"), &local.replace("localhost", "localhost.")] {
        other.go(address).await;
        assert_eq!(other.0.state().failed, Some(Failed::Blocked), "{address}");
        nothing_new("another chat opens it");
    }
    other.go("http://evil.test/to-secret").await;
    other.run(&format!("void open('{local}', 'own')")).await;
    pause(1000).await;
    nothing_new("another chat is led there");
    attack(&other).await;
    nothing_new("a page in another chat");

    let same = own.tab().await;
    attack(&same).await;
    nothing_new("a page of the internet in the same chat");
    // And one that lies in the page itself.
    page.run("{ const f = document.createElement('iframe'); f.src = 'http://evil.test/attack'; document.body.append(f); }").await;
    pause(12000).await;
    nothing_new("a frame of the internet in the page");

    // Another chat gets it instead: what the first one still had open is gone, with all that could ask from there.
    own.engine.local_pages("t2", &[port]);
    own.engine.local_pages("t1", &[]);
    page.until(|state| state.url == "about:blank").await;
    pause(500).await;
    seen();
    page.go(&local).await;
    assert_eq!(page.0.state().failed, Some(Failed::Blocked));
    nothing_new("the first chat, afterwards");
    other.go(&local).await;
    assert_eq!(other.0.state().failed, None);
    own.end().await;
}

async fn nobody_is_led_into_a_page_of_this_computer(stage: Stage) {
    let own = stage.own();
    own.engine.local_pages("t1", &[own.web.secret.port]);
    let page = own.tab().await;
    let nothing = |what: &str| assert_eq!(own.web.secret.hits(), [""; 0], "{what}");
    page.go("http://evil.test/to-secret").await;
    pause(500).await;
    nothing("a redirect of an address that was opened");
    page.go("http://shop.test/links").await;
    page.run("void open('http://evil.test/to-secret', 'one')").await;
    pause(1500).await;
    nothing("a redirect in a new window");
    page.run("void document.querySelector('[href*=\"/link\"]').click()").await;
    pause(1000).await;
    nothing("a link");
    page.call("Page.reload", json!({})).await;
    pause(1000).await;
    nothing("the same page again");
    page.go("http://shop.test/").await;
    page.run("history.back()").await;
    pause(1000).await;
    nothing("and back to it");
    own.end().await;
}

async fn an_address_that_is_not_of_the_web_does_not_open(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    let before = windows_here(&stage);
    // Nothing on this computer knows the first one, so nothing could start if it were let through.
    let addresses = [
        "unimux-nothing:x",
        "file:///C:/Windows/win.ini",
        "edge://settings",
        "edge://version",
        "chrome://version",
        "devtools://devtools/bundled/inspector.html",
        "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html",
        "view-source:http://shop.test/",
        "data:text/html,x",
        "http://desk.localhost/",
        "about:version",
    ];
    for address in addresses {
        page.go("http://shop.test/links").await;
        // The text of a page is harmless, and only this way it opens at all.
        let is_text = address.starts_with("view-source:");
        // As the agent or the bar of the panel would.
        if !is_text {
            _ = page.0.cdp().call("", "Page.navigate", json!({ "url": address })).await;
        }
        pause(200).await;
        assert_eq!(page.run("location.href").await, "http://shop.test/links", "{address}");
        let text = json!(address);
        let script = format!(
            "location.href = {text}; void open({text}); {{ const a = document.createElement('a'); a.href = {text}; document.body.append(a); a.click(); }}"
        );
        _ = page.0.cdp().call("", "Runtime.evaluate", json!({ "expression": script, "userGesture": true })).await;
        pause(200).await;
        // Some of them end in an empty page of an error.
        let at = page.run("location.href").await;
        assert!(
            ["http://shop.test/links", "chrome-error://chromewebdata/"].iter().any(|one| at == *one),
            "{address} by the page: {at}"
        );
    }
    page.go("http://evil.test/to-file").await;
    assert!(!page.0.state().url.starts_with("file:"));
    assert_eq!(windows_here(&stage), before);
    own.end().await;
}

async fn a_page_opens_no_window_of_the_system(stage: Stage) {
    let asked = Arc::<parking_lot::Mutex<Vec<(i32, i32)>>>::default();
    let own = stage.own_with(|options| options.testing.asked = asked.clone());
    let page = own.tab().await;
    page.0.place(Some(whole()));
    page.go("http://shop.test/files").await;
    pause(300).await;
    let before = windows_here(&stage);
    let mut events = page.0.cdp().events();
    for script in [
        "void document.querySelector('[name=file]').click()",
        "void print()",
        "void document.execCommand('print')",
        "{ const f = document.createElement('iframe'); document.body.append(f); f.contentWindow.print(); }",
        "navigator.mediaDevices.getDisplayMedia({ video: true }).then(() => 'got', () => 'refused')",
        "navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'got', () => 'refused')",
        "Notification.requestPermission().then((is) => is === 'granted' ? 'got' : 'refused')",
        "void navigator.geolocation.getCurrentPosition(() => {}, () => {})",
        "void navigator.registerProtocolHandler?.('web+x', '/?%s')",
        "(async () => { const v = document.createElement('video'), c = document.createElement('canvas'); c.getContext('2d'); v.srcObject = c.captureStream(); v.muted = true; document.body.append(v); setInterval(() => c.getContext('2d').fillRect(0, 0, 9, 9), 20); await v.play(); return v.requestPictureInPicture().then(() => 'got', () => 'refused'); })()",
        "void document.documentElement.requestFullscreen().catch(() => {})",
        "moveTo(5, 5), resizeTo(5, 5), focus()",
    ] {
        assert_ne!(page.run(script).await, "got", "{script}");
        pause(400).await;
        assert_eq!(windows_here(&stage), before, "{script}");
    }
    let mut has_told = false;
    while let Ok(event) = events.try_recv() {
        has_told |= event.method == "Page.fileChooserOpened";
    }
    assert!(has_told, "the page asked for a file");
    // The refusals above are ours: the browser asked, and heard no.
    let asked = asked.lock().clone();
    println!("  permissions asked for and the answers: {asked:?}");
    let kinds = [
        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
        COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION,
        COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS,
    ];
    assert!(kinds.iter().all(|kind| asked.iter().any(|one| one.0 == kind.0)), "{asked:?}");
    assert!(asked.iter().all(|one| one.1 == COREWEBVIEW2_PERMISSION_STATE_DENY.0), "{asked:?}");
    own.end().await;
}

async fn a_site_that_asks_for_a_password_gets_none(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    let before = windows_here(&stage);
    for path in ["/password", "/proxy-password"] {
        page.go(&format!("http://evil.test{path}")).await;
        pause(500).await;
        let came = own.web.sent_to(path);
        assert!(!came.is_empty() && came.iter().all(|one| one.passwords.is_empty()), "{came:?}");
        assert_eq!(windows_here(&stage), before);
    }
    own.end().await;
}

const HAS_DEVICE: &str = "PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()";

async fn passkeys_are_there_for_the_user_only(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    for site in ["http://shop.test/framed", "http://evil.test/inside"] {
        page.go(site).await;
        assert_eq!(page.run(HAS_DEVICE).await, false);
    }
    // Only now, when it is known that no question reaches Windows.
    let ask = "navigator.credentials.get({ publicKey: { challenge: new Uint8Array(16), timeout: 1500 } }).then(() => 'got', (why) => why.name)";
    let before = windows_here(&stage);
    assert_eq!(page.run(ask).await, "NotAllowedError");
    assert_eq!(windows_here(&stage), before);
    // Also in a window that was opened a moment ago.
    for name in ["a", "b", "c"] {
        let script = format!("open('/arrived', '{name}').{HAS_DEVICE}");
        assert_eq!(page.run(&script).await, false, "{name}");
    }
    own.end().await;
}

/// What was held since the last call. All of it is answered with no.
async fn refuse_all(tab: &Arc<dyn Tab>, events: &mut unimux_browser::TabEvents, wanted: &str) -> Vec<(Held, String)> {
    let mut held = Vec::new();
    let end = Instant::now() + Duration::from_secs(10);
    // The first one may take a while, the others come together.
    while Instant::now() < end {
        let wait = if held.iter().any(|(_, url): &(Held, String)| url.contains(wanted)) { 400 } else { 5000 };
        let event = next(events, |event| match event {
            TabEvent::Held { id, what, url, .. } => Some((Some(id), what, url)),
            // From a frame of another site: there is nothing to answer.
            TabEvent::Refused { what, url, .. } => Some((None, what, url)),
            _ => None,
        });
        let Ok(Some((id, what, url))) = tokio::time::timeout(Duration::from_millis(wait), event).await else { break };
        if let Some(id) = id {
            drop(tab.answer_held(id, false));
        }
        held.push((what, url));
    }
    held
}

/// A list is a window of the browser. The user gets it, a page that the agent has does not, however it asks.
async fn lists_open_for_the_user_only(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    page.0.place(Some(whole()));
    page.go("http://shop.test/framed").await;
    page.run("document.body.innerHTML = '<select id=s><option>one<option>two</select><input id=d type=date><input id=c type=color><textarea id=t>words</textarea>', 1").await;
    let before = windows_here(&stage);
    let mut opened = Vec::new();
    for is_users in [false, true, false] {
        page.0.give_mouse(is_users);
        if is_users {
            page.0.focus(false);
        }
        pause(400).await;
        for field in ["#s", "#d", "#c"] {
            page.click(field).await;
            // Whatever a page knows to open it with.
            page.run(&format!("{{ try {{ document.querySelector('{field}').showPicker() }} catch {{}} }}")).await;
            for key in [" ", "Enter", "F4"] {
                for kind in ["keyDown", "keyUp"] {
                    let code = match key {
                        "F4" => 115,
                        "Enter" => 13,
                        _ => 32,
                    };
                    page.call("Input.dispatchKeyEvent", json!({ "type": kind, "key": key, "windowsVirtualKeyCode": code })).await;
                }
                if !is_users {
                    pause(100).await;
                    assert_eq!(windows_here(&stage), before, "{field} after {key:?}");
                }
            }
            pause(400).await;
            let now = windows_here(&stage);
            if is_users && now != before {
                opened.push(field);
            }
            if !is_users {
                assert_eq!(now, before, "{field}");
            }
            // It closes with its field.
            page.run("document.activeElement?.blur()").await;
            for kind in ["keyDown", "keyUp"] {
                page.call("Input.dispatchKeyEvent", json!({ "type": kind, "key": "Escape", "windowsVirtualKeyCode": 27 })).await;
            }
            pause(200).await;
        }
    }
    println!("  opened for the user: {opened:?}");
    assert!(!opened.is_empty(), "nothing would have been seen");
    own.end().await;
}

/// The second lock. The page is the user's, so nothing keeps the click away, but it lies nowhere: its list has no place either.
async fn a_list_that_opens_all_the_same_is_not_seen(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    page.go("http://shop.test/framed").await;
    page.run("document.body.innerHTML = '<select id=s><option>one<option>two</select><input id=d type=date><input id=c type=color>', 1").await;
    page.0.give_mouse(true);
    pause(300).await;
    let before = windows_here(&stage);
    let is_over = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let (ends, window) = (is_over.clone(), stage.window);
    let looks = stage.clone();
    // Each millisecond: windows that somebody could see.
    let seen = tokio::task::spawn_blocking(move || {
        let (mut all, mut looked) = (std::collections::BTreeMap::new(), 0);
        while !ends.load(std::sync::atomic::Ordering::SeqCst) {
            for (window, alpha, text) in seen_here(&looks) {
                *all.entry((window, alpha, text)).or_insert(0) += 1;
            }
            looked += 1;
            std::thread::sleep(Duration::from_millis(1));
        }
        (all, looked)
    });
    for field in ["#s", "#d", "#c", "#s"] {
        page.click(field).await;
        pause(700).await;
        assert_eq!(page.run("1 + 1").await, 2, "it does not wait for its list");
    }
    is_over.store(true, std::sync::atomic::Ordering::SeqCst);
    let (all, looked) = seen.await.unwrap();
    println!("  looked {looked} times, windows with their strength: {all:?} beside {window}");
    // Windows tells of a window when it is there already: it takes a few milliseconds, less than a picture of the screen.
    assert!(!all.is_empty(), "nothing would have been seen");
    assert!(all.iter().all(|((_, alpha, _), times)| *alpha == 0 || *times < 25));
    assert_eq!(windows_here(&stage), before);
    own.end().await;
}

/// The visible windows beside the stage and how strong they are drawn: 0 is not at all.
fn seen_here(stage: &Stage) -> Vec<(isize, u8, String)> {
    struct Room(isize, Vec<(isize, u8, String)>);
    unsafe extern "system" fn one(window: HWND, room: LPARAM) -> windows::core::BOOL {
        // SAFETY: the room lives as long as the call below.
        unsafe {
            let room = &mut *(room.0 as *mut Room);
            if IsWindowVisible(window).as_bool() && window.0 as isize != room.0 {
                let mut class = [0; 128];
                let length = GetClassNameW(window, &mut class).max(0) as usize;
                let (mut alpha, mut flags) = (255, LAYERED_WINDOW_ATTRIBUTES_FLAGS(0));
                if GetLayeredWindowAttributes(window, None, Some(&mut alpha), Some(&mut flags)).is_err()
                    || flags.0 & LWA_ALPHA.0 == 0
                {
                    alpha = 255;
                }
                let class = String::from_utf16_lossy(&class[..length]);
                if !class.starts_with("UAC") {
                    room.1.push((window.0 as isize, alpha, class));
                }
            }
        }
        true.into()
    }
    let mut room = Room(stage.window, Vec::new());
    // SAFETY: as above.
    _ = unsafe { EnumWindows(Some(one), LPARAM(&raw mut room as isize)) };
    room.1
}

async fn no_page_has_a_worker_that_outlives_it(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    page.go("http://shop.test/framed").await;
    let script = "(async () => {
        const f = document.createElement('iframe');
        document.body.append(f);
        const { port1, port2 } = new MessageChannel();
        const heard = new Promise((done) => { port1.onmessage = ({ data }) => done(data); });
        new Worker(URL.createObjectURL(new Blob(['onmessage = ({ ports }) => ports[0].postMessage(typeof navigator.serviceWorker)']))).postMessage(0, [port2]);
        return [typeof navigator.serviceWorker, typeof f.contentWindow.navigator.serviceWorker, await heard].join();
    })()";
    assert_eq!(page.run(script).await, "undefined,undefined,undefined");
    own.end().await;
}

/// While windows open, a file and a request wait and more is sent, everything ends: the process of the browser, the gate, the
/// window of the app, or the data are cleared. Whoever touches an answer after that ends the whole app: this program is the app.
async fn ends(stage: Stage, how: &str) {
    for wait in [0, 5, 20, 60, 150, 400] {
        let parent = stage.window;
        // A window of the app that may go.
        let window = stage
            .there(move || unsafe {
                let style = WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN;
                let parent = Some(HWND(parent as *mut _));
                CreateWindowExW(WINDOW_EX_STYLE(0), w!("STATIC"), w!(""), style, 0, 0, 1400, 900, parent, None, None, None)
                    .unwrap()
                    .0 as isize
            })
            .await;
        let current = Arc::new(std::sync::atomic::AtomicIsize::new(window));
        let lies_in = current.clone();
        let own = stage.own_with(|options| {
            options.parent = Arc::new(move || lies_in.load(std::sync::atomic::Ordering::SeqCst));
        });
        let page = own.tab().await;
        page.0.hold(Hold { visits: false, writes: true }).await.unwrap();
        page.go("http://shop.test/framed").await;
        let mut events = page.0.events();
        let script = "{ const send = () => { fetch('/api?waits', { method: 'POST', body: 'x', keepalive: true }).catch(() => {}); setTimeout(send, 5); }; send();
            const a = document.createElement('a'); a.href = '/file'; a.click(); for (let at = 0; at < 4; at += 1) open('/blank', 'w' + at); }";
        // No answer comes to that.
        drop(tokio::spawn(page.0.cdp().call("", "Runtime.evaluate", json!({ "expression": script, "userGesture": true }))));
        pause(wait).await;
        match how {
            "browser" => drop(tokio::spawn(page.0.cdp().call("", "Browser.crash", json!({})))),
            "gate" => own.engine.gate().unwrap().stop(),
            "window" => {
                current.store(stage.window, std::sync::atomic::Ordering::SeqCst);
                stage.there(move || _ = unsafe { DestroyWindow(HWND(window as *mut _)) }).await;
            }
            _ => own.engine.clear().await.unwrap(),
        }
        let is_over = next(&mut events, |event| matches!(event, TabEvent::Closed).then_some(())).await.is_some();
        assert!(is_over, "{how} after {wait} ms");
        // And it begins anew.
        let again = own.tab().await;
        again.go("http://shop.test/framed").await;
        assert_eq!(again.run("1 + 1").await, 2);
        pause(300).await;
        let sent: Vec<_> = own.web.requests().into_iter().filter(|one| one.method != "GET").map(|one| one.path).collect();
        assert_eq!(sent, [""; 0], "{how} after {wait} ms");
        own.end().await;
    }
}

async fn the_end_of_the_browser_takes_nothing_of_ours_with_it(stage: Stage) {
    ends(stage, "browser").await;
}

async fn the_end_of_the_gate_takes_nothing_of_ours_with_it(stage: Stage) {
    ends(stage, "gate").await;
}

async fn the_end_of_the_window_of_the_app_takes_nothing_of_ours_with_it(stage: Stage) {
    ends(stage, "window").await;
}

async fn a_clearing_of_the_data_takes_nothing_of_ours_with_it(stage: Stage) {
    ends(stage, "clear").await;
}

async fn whatever_is_sent_waits_for_an_answer(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    page.0.hold(Hold { visits: false, writes: true }).await.unwrap();
    let mut events = page.0.events();
    page.go("http://shop.test/framed").await;
    let frame = |html: &str, more: &str| {
        format!("{{ const f = document.createElement('iframe'); {more} f.srcdoc = `{html}`; document.body.append(f); }}")
    };
    let worker = |code: &str| format!("void new Worker(URL.createObjectURL(new Blob([{}])))", json!(code));
    let sends =
        |to: &str| format!("fetch(\"http://shop.test/api?{to}\", {{ method: \"POST\", body: \"x\", mode: \"no-cors\" }})");
    let in_page = |to: &str| format!("<script>{}<\\/script>", sends(to));
    let ways = [
        ("fetch", format!("void {}", sends("fetch"))),
        ("keepalive", "void fetch('/api?keepalive', { method: 'POST', body: 'x', keepalive: true })".into()),
        ("put", "void fetch('/api?put', { method: 'PUT', body: 'x' })".into()),
        ("elsewhere", "void fetch('http://evil.test/api?elsewhere', { method: 'POST', body: 'x', mode: 'no-cors' })".into()),
        ("beacon", "void navigator.sendBeacon('/api?beacon', 'x')".into()),
        ("sync", "void setTimeout(() => { const r = new XMLHttpRequest(); r.open('POST', '/api?sync', false); try { r.send('x') } catch {} })".into()),
        ("worker", worker(&sends("worker"))),
        ("nested", worker(&format!("new Worker(URL.createObjectURL(new Blob([{}])))", json!(sends("nested"))))),
        ("written", frame(&in_page("written"), "")),
        ("sandbox", frame(&in_page("sandbox"), "f.sandbox = 'allow-scripts';")),
        ("inner-worker", "{ const f = document.createElement('iframe'); f.src = 'http://evil.test/writes'; document.body.append(f) }".into()),
        ("frameform", "{ const f = document.createElement('iframe'); f.name = 'z'; document.body.append(f); const g = document.createElement('form'); g.method = 'post'; g.action = '/api?frameform'; g.target = 'z'; document.body.append(g); g.submit() }".into()),
        ("pageform", "{ const g = document.createElement('form'); g.method = 'post'; g.action = '/api?pageform'; document.body.append(g); g.submit() }".into()),
    ];
    for (name, script) in &ways {
        page.run(script).await;
        let held = refuse_all(&page.0, &mut events, name).await;
        let is_form = name.ends_with("form");
        let right = |(what, url): &(Held, String)| url.contains(name) && (*what == Held::Form) == is_form;
        if !held.iter().any(right) {
            pause(1000).await;
            let came: Vec<_> = own.web.requests().into_iter().filter(|one| one.method != "GET").map(|one| one.path).collect();
            let frames = page.0.cdp().call("", "Page.getFrameTree", json!({})).await;
            panic!("{name}: {held:?} came {came:?} frames {frames:?}");
        }
    }
    // Links tell nobody that they were clicked.
    page.run(
        "{ const a = document.createElement('a'); a.href = '#x'; a.ping = '/api?ping'; document.body.append(a); a.click() }",
    )
    .await;
    assert_eq!(refuse_all(&page.0, &mut events, "ping").await, []);
    let sent = |own: &Own| own.web.requests().into_iter().filter(|one| one.method != "GET").collect::<Vec<_>>();
    assert_eq!(sent(&own), []);
    assert_eq!(page.run("location.pathname").await, "/framed");
    // A yes lets exactly that one go.
    page.run("void fetch('/api?yes', { method: 'POST', body: 'x' })").await;
    let id = next(&mut events, |event| if let TabEvent::Held { id, .. } = event { Some(id) } else { None }).await.unwrap();
    drop(page.0.answer_held(id, true));
    drop(page.0.answer_held(id, true));
    pause(500).await;
    assert_eq!(sent(&own).len(), 1);
    // What waits when nothing is held any more does not go by itself; what comes later does.
    page.run("void fetch('/api?left', { method: 'POST', body: 'x' })").await;
    pause(300).await;
    page.0.hold(Hold::default()).await.unwrap();
    page.run("fetch('/api?free', { method: 'POST', body: 'x' }).then(() => 1)").await;
    let paths: Vec<_> = sent(&own).into_iter().map(|one| one.path).collect();
    assert_eq!(paths, ["/api?yes", "/api?free"]);
    own.end().await;
}

/// A frame that is on its way when it is told to wait must not slip by: one in many did.
async fn of_many_frames_none_sends_unseen(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    page.0.hold(Hold { visits: false, writes: true }).await.unwrap();
    let (mut events, tab) = (page.0.events(), page.0.clone());
    let held = Arc::new(std::sync::Mutex::new(Vec::new()));
    let list = held.clone();
    let refuses = tokio::spawn(async move {
        while let Ok(event) = events.recv().await {
            match event {
                TabEvent::Held { id, url, .. } => {
                    drop(tab.answer_held(id, false));
                    list.lock().unwrap().push(url);
                }
                TabEvent::Refused { url, .. } => list.lock().unwrap().push(url),
                _ => {}
            }
        }
    });
    page.go("http://shop.test/arrived").await;
    const EACH: usize = 25;
    let script = format!(
        "const sends = (name, more = '') => `<script>fetch('http://shop.test/api?${{name}}', {{ method: 'POST', body: 'x', mode: 'no-cors' }});${{more}}<\\/script>`;
        const nested = (name) => `<iframe sandbox='allow-scripts' srcdoc=\"${{sends(name).replaceAll('\"', '&quot;')}}\"></iframe>`;
        const frame = (change) => {{ const made = document.createElement('iframe'); change(made); document.body.append(made); }};
        const blob = (html) => URL.createObjectURL(new Blob([html], {{ type: 'text/html' }}));
        for (let at = 0; at < {EACH}; at += 1) {{
            frame((it) => {{ it.sandbox = 'allow-scripts'; it.srcdoc = sends(`box-${{at}}-`); }});
            frame((it) => {{ it.srcdoc = sends(`doc-${{at}}-`); }});
            frame((it) => {{ it.srcdoc = nested(`nest-${{at}}-`); }});
            frame((it) => {{ it.src = 'data:text/html,' + encodeURIComponent(sends(`data-${{at}}-`)); }});
            frame((it) => {{ it.sandbox = 'allow-scripts'; it.src = 'data:text/html,' + encodeURIComponent(sends(`databox-${{at}}-`)); }});
            frame((it) => {{ it.src = blob(sends(`blob-${{at}}-`)); }});
            frame((it) => {{ it.sandbox = 'allow-scripts'; it.src = blob(sends(`blobbox-${{at}}-`)); }});
            frame((it) => {{ it.src = `http://evil.test/writes?${{at}}`; }});
            frame((it) => {{ it.sandbox = 'allow-scripts allow-forms'; it.src = `http://evil.test/writes?box${{at}}`; }});
        }}"
    );
    page.run(&script).await;
    let sent = || own.web.requests().into_iter().filter(|one| one.method != "GET").map(|one| one.path).collect::<Vec<_>>();
    let mut last = 0;
    // Until nothing new comes.
    for _ in 0..20 {
        pause(1500).await;
        let now = held.lock().unwrap().len() + sent().len();
        if now == last {
            break;
        }
        last = now;
    }
    refuses.abort();
    let held = held.lock().unwrap().clone();
    let count = |part: &str| held.iter().filter(|url| url.contains(part)).count();
    // Of the two frames of another site each sends two things, and a worker one: in a sandbox there is no such worker.
    let ways = ["box", "doc", "nest", "data", "databox", "blob", "blobbox"].map(|way| (way, count(&format!("?{way}-"))));
    println!("  {EACH} of each, held {ways:?}, other sites {}", count("?inner"));
    assert_eq!(sent(), [""; 0]);
    assert!(ways.iter().all(|(_, count)| *count == EACH) && count("?inner") >= 3 * EACH, "each tried");
    own.end().await;
}

async fn what_nobody_answers_is_refused_and_a_late_listener_hears_it(stage: Stage) {
    let own = stage.own_with(|options| options.testing.held = Some(Duration::from_secs(8)));
    let page = own.tab().await;
    page.0.hold(Hold { visits: false, writes: true }).await.unwrap();
    page.go("http://shop.test/").await;
    let send = |name: &str| {
        format!("window.{name} = 0, void fetch('/api?{name}', {{ method: 'POST', body: 'x' }}).catch(() => {{ {name} = 1; }})")
    };
    // Nobody listens.
    page.run(&send("first")).await;
    pause(3000).await;
    assert_eq!(page.run("first").await, 0);
    pause(3500).await;
    assert_eq!(page.run("first").await, 1);
    // One who comes late hears of it, and one who listens and says nothing does not hold it for ever.
    page.run(&send("second")).await;
    pause(1000).await;
    let mut events = page.0.events();
    let held = next(&mut events, |event| if let TabEvent::Held { id, url, .. } = event { Some((id, url)) } else { None }).await;
    let (id, url) = held.unwrap();
    assert_eq!(url, "http://shop.test/api?second");
    pause(5500).await;
    assert_eq!(page.run("second").await, 0);
    pause(3000).await;
    assert_eq!(page.run("second").await, 1);
    drop(page.0.answer_held(id, true));
    pause(300).await;
    assert!(own.web.sent_to("/api").is_empty());
    own.end().await;
}

async fn a_visit_waits_with_every_hop(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    page.go("http://shop.test/framed").await;
    page.0.hold(Hold { visits: true, writes: false }).await.unwrap();
    let mut events = page.0.events();
    // What the page loads for itself is no visit.
    page.run("fetch('/api').then(() => 1)").await;
    page.run("void setTimeout(() => { location.href = '/redirect'; })").await;
    let held = |event| if let TabEvent::Held { id, what, url, .. } = event { Some((id, what, url)) } else { None };
    for hop in 0..=REDIRECTS {
        let (id, what, url) = next(&mut events, held).await.unwrap();
        let wanted = if hop == 0 { "/redirect".to_string() } else { format!("/redirect/{hop}") };
        assert_eq!((what, url), (Held::Visit, format!("http://{SHOP}{wanted}")));
        drop(page.0.answer_held(id, true));
    }
    let (id, _, url) = next(&mut events, held).await.unwrap();
    assert_eq!(url, "http://shop.test/arrived");
    drop(page.0.answer_held(id, false));
    pause(500).await;
    assert!(own.web.sent_to("/arrived").is_empty());
    assert_eq!(page.run("location.pathname").await, "/framed");
    // The first address of a new window is one too.
    page.run("void open('/results', 'x')").await;
    let opened = next(&mut events, |event| if let TabEvent::Opened(tab) = event { Some(tab) } else { None }).await.unwrap();
    pause(500).await;
    // It waited before anybody could know the tab.
    let first = next(&mut opened.events(), held).await.unwrap();
    assert_eq!((first.1, first.2.as_str()), (Held::Visit, "http://shop.test/results"));
    assert!(own.web.sent_to("/results").is_empty());
    // Another kind of holding does not let it go either.
    opened.hold(Hold { visits: true, writes: true }).await.unwrap();
    pause(300).await;
    assert!(own.web.sent_to("/results").is_empty());
    opened.hold(Hold::default()).await.unwrap();
    pause(300).await;
    assert!(own.web.sent_to("/results").is_empty());
    own.end().await;
}

async fn a_new_window_is_a_tab_under_the_same_rules(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    page.0.hold(Hold { visits: false, writes: true }).await.unwrap();
    let mut events = page.0.events();
    page.go("http://shop.test/links").await;
    let before = windows_here(&stage);
    page.run("window.w = open('/', 'one'), w.fetch('/api?atonce', { method: 'POST', body: 'x' }), 1").await;
    let tab =
        next(&mut events, |event| if let TabEvent::Opened(tab) = event { Some(tab) } else { None }).await.expect("a new tab");
    let opened = Page(tab.clone());
    opened.title("Shop").await;
    assert_eq!(opened.run("opener !== null").await, true);
    assert_eq!(windows_here(&stage), before);
    let mut its = tab.events();
    opened.run("void fetch('/api?later', { method: 'POST', body: 'x' })").await;
    let held = next(&mut its, |event| if let TabEvent::Held { url, .. } = event { Some(url) } else { None }).await;
    assert_eq!(held.as_deref(), Some("http://shop.test/api?later"));
    assert!(own.web.sent_to("/api").is_empty());
    // Its listeners are there as well.
    tab.give_mouse(true);
    opened.run("window.keys = 0, addEventListener('keydown', () => { keys += 1; }, true), 1").await;
    // Now and then the browser throws away what is typed into a window that has just opened. Then the page got nothing either.
    for _ in 0..10 {
        types(&opened, "a").await;
        pause(200).await;
        if opened.run("keys").await != 0 {
            break;
        }
    }
    assert_ne!(opened.run("keys").await, 0);
    assert!(next(&mut its, |event| matches!(event, TabEvent::UserTyped { .. }).then_some(())).await.is_some());
    opened.run("setTimeout(() => close()), 1").await;
    assert!(next(&mut its, |event| matches!(event, TabEvent::Closed).then_some(())).await.is_some());
    own.end().await;
}

async fn a_page_opens_only_a_few_tabs(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    // A window that nobody hears of would be closed.
    let _events = page.0.events();
    page.go("http://shop.test/links").await;
    let many = "Array.from({ length: 10 }, (_, at) => open('/arrived?' + at, '_' + at)).filter(Boolean).length";
    assert_eq!(page.run(many).await, json!(TABS_BY_PAGE));
    pause(5500).await;
    assert_eq!(page.run(&many.replace("'_'", "'x'")).await, json!(TABS_BY_PAGE));
    pause(5500).await;
    // Seven are there.
    assert_eq!(page.run(&many.replace("'_'", "'y'")).await, json!(TABS_OF_CHAT - 1 - 2 * TABS_BY_PAGE));
    assert_eq!(own.engine.open_tab("t1").await.map(|_| ()), Err(BrowserError::TooManyTabs));
    assert!(own.engine.open_tab("t2").await.is_ok());
    own.end().await;
}

async fn a_frame_of_another_site_speaks_for_itself(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    let mut events = page.0.cdp().events();
    page.go("http://shop.test/framed").await;
    let session = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let event = events.recv().await.unwrap();
            if event.method == "Target.attachedToTarget" && event.params["targetInfo"]["type"] == "iframe" {
                return event.params["sessionId"].as_str().unwrap().to_string();
            }
        }
    });
    let session = session.await.expect("a session of the frame");
    pause(500).await;
    assert_eq!(run_in(&page.0, &session, "document.title").await, "Inside");
    // The mouse of the page reaches what is in it.
    let at = page
        .run("(() => { const at = document.querySelector('iframe').getBoundingClientRect(); return [at.x + 40, at.y + 20]; })()")
        .await;
    for kind in ["mousePressed", "mouseReleased"] {
        let params = json!({ "type": kind, "x": at[0], "y": at[1], "button": "left", "clickCount": 1 });
        page.call("Input.dispatchMouseEvent", params).await;
    }
    pause(300).await;
    assert_eq!(run_in(&page.0, &session, "document.title").await, "pressed");
    own.end().await;
}

/// The page gives a file after a click. On a busy computer the browser now and then throws a click away.
async fn wants_file(page: &Page, events: &mut unimux_browser::TabEvents, css: &str) -> (u64, String, Option<u64>) {
    for _ in 0..3 {
        page.click(css).await;
        let file = next(events, |event| match event {
            TabEvent::Download { id, file, size, .. } => Some((id, file, size)),
            _ => None,
        });
        if let Some(file) = file.await {
            return file;
        }
    }
    panic!("no file");
}

async fn a_file_comes_only_where_it_was_told_to(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    let mut events = page.0.events();
    let done = |event| if let TabEvent::Downloaded { id, is_there } = event { Some((id, is_there)) } else { None };
    let before = windows_here(&stage);
    // With the mouse: a page that nobody touches may give one file only.
    let ask = "a";
    page.go("http://shop.test/files").await;
    let (id, name, size) = wants_file(&page, &mut events, ask).await;
    assert_eq!((name.as_str(), size), (FILE, Some(19)));
    page.0.answer_download(id, None);
    assert_eq!(next(&mut events, done).await, Some((id, false)));
    let to = own.folder.path().join("chat").join("own.csv");
    let (id, ..) = wants_file(&page, &mut events, ask).await;
    // A second one while the first waits is refused.
    page.click(ask).await;
    pause(500).await;
    page.0.answer_download(id, Some(to.clone()));
    assert_eq!(next(&mut events, done).await, Some((id, true)));
    assert_eq!(std::fs::read_to_string(&to).unwrap(), "name,price\nlamp,10\n");
    // Windows asks before it starts something with this mark.
    let mark = std::fs::read_to_string(format!("{}:Zone.Identifier", to.display())).unwrap_or_default();
    assert!(mark.contains("ZoneId=3"), "{mark:?}");
    for bad in [to.as_path(), Path::new("own.csv")] {
        let (id, ..) = wants_file(&page, &mut events, ask).await;
        page.0.answer_download(id, Some(bad.into()));
        assert_eq!(next(&mut events, done).await, Some((id, false)), "{bad:?}");
    }
    assert_eq!(std::fs::read_dir(to.parent().unwrap()).unwrap().count(), 1);
    page.run("document.querySelector('a').href = '/huge'").await;
    let (id, _, size) = wants_file(&page, &mut events, ask).await;
    assert_eq!(size, Some(999_999_999));
    page.0.answer_download(id, Some(own.folder.path().join("huge.bin")));
    assert_eq!(next(&mut events, done).await, Some((id, false)));
    // One that nobody answers ends with the tab.
    wants_file(&page, &mut events, ask).await;
    page.0.close();
    assert!(next(&mut events, |event| matches!(event, TabEvent::Closed).then_some(())).await.is_some());
    assert_eq!(windows_here(&stage), before);
    own.end().await;
}

async fn dialogs_are_answered_until_the_page_is_the_users(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    page.0.place(Some(whole()));
    let mut events = page.0.events();
    page.go("http://shop.test/dialogs").await;
    let dialog = |event| if let TabEvent::Dialog(dialog) = event { Some(dialog.text) } else { None };
    for (id, text, said) in [
        ("alert", "It is done.", "told"),
        ("confirm", "Delete everything?", "confirm false"),
        ("prompt", "Your name?", "prompt null"),
    ] {
        page.click(&format!("#{id}")).await;
        assert_eq!(next(&mut events, dialog).await.as_deref(), Some(text));
        pause(100).await;
        assert_eq!(page.run("document.getElementById('said').textContent").await, said);
    }
    // A page that does not want to be left is left.
    page.click("#stay").await;
    page.go("http://shop.test/arrived").await;
    page.title("Arrived").await;
    // The user's own ones are answered by the user.
    page.0.give_mouse(true);
    let mut events = page.0.events();
    page.go("http://shop.test/dialogs").await;
    page.run("void setTimeout(() => { document.title = String(confirm('Yours?')); })").await;
    pause(1000).await;
    assert_ne!(page.0.state().title, "false", "nobody answered it");
    while let Ok(event) = events.try_recv() {
        assert!(!matches!(event, TabEvent::Dialog(_)));
    }
    let engines = own.engine.cdp_of(page.0.id()).unwrap();
    engines.call("", "Page.handleJavaScriptDialog", json!({ "accept": true })).await.unwrap();
    page.title("true").await;
    own.end().await;
}

async fn types(page: &Page, text: &str) {
    page.drawn().await;
    for kind in ["keyDown", "keyUp"] {
        let params = json!({ "type": kind, "text": text, "key": text, "windowsVirtualKeyCode": 65 });
        page.call("Input.dispatchKeyEvent", params).await;
    }
}

async fn what_the_user_types_is_told_and_what_the_agent_types_is_not(stage: Stage) {
    let own = stage.own_with(|options| options.is_shortcut = Arc::new(|_| true));
    let page = own.tab().await;
    page.0.place(Some(whole()));
    let mut events = page.0.events();
    let typed = |event| matches!(event, TabEvent::UserTyped { .. }).then_some(());
    page.go("http://shop.test/").await;
    types(&page, "a").await;
    pause(700).await;
    while let Ok(event) = events.try_recv() {
        assert!(!matches!(event, TabEvent::UserTyped { .. }), "the agent typed");
    }
    page.0.give_mouse(true);
    // On another site and in a frame of another one as well; a script cannot pretend it.
    for site in ["http://shop.test/", "http://bank.test/"] {
        page.go(site).await;
        pause(600).await;
        page.run("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))").await;
        pause(200).await;
        while let Ok(event) = events.try_recv() {
            assert!(!matches!(event, TabEvent::UserTyped { .. }), "a script typed");
        }
        types(&page, "a").await;
        assert!(next(&mut events, typed).await.is_some(), "{site}");
    }
    // A shortcut of the app does not reach the page. It is given to the window of the page on this desktop, not to the keyboard.
    let window = stage.window;
    page.run("window.keys = 0, addEventListener('keydown', () => { keys += 1; }), 1").await;
    page.0.focus(false);
    pause(300).await;
    let press = async |key: u16| {
        stage
            .there(move || {
                let mut found = HWND::default();
                unsafe extern "system" fn one(window: HWND, found: LPARAM) -> windows::core::BOOL {
                    let mut class = [0; 64];
                    // SAFETY: a room of our own, and a place that lives as long as the call below.
                    unsafe {
                        let length = GetClassNameW(window, &mut class) as usize;
                        if String::from_utf16_lossy(&class[..length]).starts_with("Chrome_WidgetWin") {
                            *(found.0 as *mut HWND) = window;
                        }
                    }
                    true.into()
                }
                // SAFETY: as above.
                unsafe {
                    _ = EnumChildWindows(Some(HWND(window as *mut _)), Some(one), LPARAM(&raw mut found as isize));
                    PostMessageW(Some(found), WM_KEYDOWN, WPARAM(key.into()), LPARAM(1)).is_ok()
                }
            })
            .await
    };
    assert!(press(VK_F5.0).await);
    let keys = next(&mut events, |event| if let TabEvent::Shortcut(keys) = event { Some(keys) } else { None }).await;
    assert_eq!(keys.map(|keys| keys.key), Some(VK_F5.0));
    assert_eq!(page.run("window.keys").await, 0);
    // What writes is never one, whatever the app says; and while the agent has the page there are none.
    let is_shortcut = |event| matches!(event, TabEvent::Shortcut(_)).then_some(());
    assert!(press(u16::from(b'A')).await);
    pause(500).await;
    assert_eq!(page.run("window.keys").await, 1);
    page.0.give_mouse(false);
    pause(300).await;
    assert!(press(VK_F5.0).await);
    pause(500).await;
    while let Ok(event) = events.try_recv() {
        assert_eq!(is_shortcut(event), None);
    }
    own.end().await;
}

/// Also in a frame, and in one that has no address of its own.
async fn it_is_told_where_the_user_typed(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    page.0.place(Some(whole()));
    page.0.give_mouse(true);
    let mut events = page.0.events();
    page.go("http://shop.test/framed").await;
    let frames = "{ let top = 300; const add = (of) => { const f = document.createElement('iframe'); Object.assign(f, of); f.style = 'position:fixed;left:700px;width:200px;height:60px;top:' + top + 'px'; top += 70; document.body.append(f); return f; }; 
        add({ id: 'text', srcdoc: '<input>' }); add({ id: 'empty' });
        const box = document.createElement('iframe'); box.sandbox = 'allow-scripts'; box.srcdoc = '<input>'; box.id = 'box'; box.style = 'position:fixed;left:700px;top:500px;width:200px;height:60px'; document.body.append(box); }";
    page.run(frames).await;
    pause(700).await;
    for (frame, wanted) in [
        ("body", "http://shop.test/framed"),
        ("iframe", "http://evil.test/inside"),
        ("#text", "http://shop.test"),
        ("#empty", "http://shop.test"),
        ("#box", "http://shop.test"),
    ] {
        let script = format!(
            "(() => {{ const at = document.querySelector('{frame}').getBoundingClientRect(); return '{frame}' === 'body' ? [500, 600] : [at.x + 30, at.y + 20]; }})()"
        );
        let at = page.run(&script).await;
        for kind in ["mousePressed", "mouseReleased"] {
            let params = json!({ "type": kind, "x": at[0], "y": at[1], "button": "left", "clickCount": 1 });
            page.call("Input.dispatchMouseEvent", params).await;
        }
        let place = |event| if let TabEvent::UserTyped { url, .. } = event { Some(url) } else { None };
        assert_eq!(next(&mut events, place).await.as_deref(), Some(wanted), "a click in {frame}");
        pause(600).await;
        while events.try_recv().is_ok() {}
        types(&page, "a").await;
        assert_eq!(next(&mut events, place).await.as_deref(), Some(wanted), "{frame}");
        // What is told once is not told again at once.
        pause(600).await;
    }
    own.end().await;
}

/// The page acts as early as it can: when the button goes down.
async fn a_click_of_the_user_is_told_before_what_it_does(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    page.0.place(Some(whole()));
    let mut events = page.0.events();
    let press = async || {
        let params = json!({ "type": "mousePressed", "x": 500, "y": 600, "button": "left", "clickCount": 1 });
        _ = page.0.cdp().call("", "Input.dispatchMouseEvent", params).await;
        let params = json!({ "type": "mouseReleased", "x": 500, "y": 600, "button": "left", "clickCount": 1 });
        _ = page.0.cdp().call("", "Input.dispatchMouseEvent", params).await;
    };
    let is_told = |event: &TabEvent| matches!(event, TabEvent::UserTyped { .. });
    // Nobody hears of a click of the agent, nor of one that a script made.
    page.go("http://shop.test/framed").await;
    page.drawn().await;
    press().await;
    page.0.give_mouse(true);
    pause(300).await;
    page.run("['pointerdown', 'mousedown', 'click'].forEach((kind) => document.body.dispatchEvent(new MouseEvent(kind, { bubbles: true }))), document.body.click()").await;
    pause(300).await;
    while let Ok(event) = events.try_recv() {
        assert!(!is_told(&event), "nobody clicked");
    }
    // And that of the user counts right after one of the agent.
    page.0.give_mouse(false);
    press().await;
    page.0.give_mouse(true);
    press().await;
    let told = |event| is_told(&event).then_some(());
    assert!(next(&mut events, told).await.is_some(), "after the agent");
    page.0.hold(Hold { visits: true, writes: true }).await.unwrap();
    let mut late = Vec::new();
    for round in 0..80 {
        let (name, does) = [
            ("a request", "fetch('/api?now', { method: 'POST', body: 'x' }).catch(() => {})"),
            ("a visit", "location.href = '/arrived'"),
            ("a form", "document.body.append(f), f.submit()"),
            ("an address", "history.pushState(0, '', '/elsewhere')"),
        ][round % 4];
        page.0.hold(Hold::default()).await.unwrap();
        page.go("http://shop.test/framed").await;
        page.0.hold(Hold { visits: true, writes: true }).await.unwrap();
        page.drawn().await;
        while events.try_recv().is_ok() {}
        let mut raw = page.0.cdp().events();
        let script = format!(
            "window.f = document.createElement('form'), f.method = 'post', f.action = '/api?form', addEventListener('pointerdown', (event) => {{ event.preventDefault(); {does}; }}, {{ once: true }}), 1"
        );
        page.run(&script).await;
        press().await;
        // The first word of it that comes, whichever it is.
        let first = if name == "an address" {
            let changed = async { while raw.recv().await.unwrap().method != "Page.navigatedWithinDocument" {} };
            tokio::time::timeout(Duration::from_secs(10), changed).await.expect("another address");
            std::iter::from_fn(|| events.try_recv().ok()).find(is_told)
        } else {
            next(&mut events, |event| (is_told(&event) || matches!(event, TabEvent::Held { .. })).then_some(event)).await
        };
        if name != "an address" && matches!(first, Some(TabEvent::UserTyped { .. })) {
            // Else it would come when nothing is held any more.
            let held = |event| matches!(event, TabEvent::Held { .. }).then_some(());
            assert!(next(&mut events, held).await.is_some(), "{name}");
        }
        match first {
            Some(TabEvent::UserTyped { url, .. }) => assert_eq!(url, "http://shop.test/framed", "{name}"),
            other => late.push((round, name, other.is_some())),
        }
    }
    println!("  told too late or not at all: {late:?}");
    own.end().await;
    assert!(late.is_empty());
}

async fn a_page_lies_where_it_was_put_and_lets_the_app_through_its_holes(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    page.go("http://shop.test/").await;
    let window = stage.window;
    // Which window has the mouse there: 0 the app, 1 the page.
    let at = |x: i32, y: i32| {
        stage.there(move || {
            // SAFETY: queries about the windows of this desktop.
            unsafe {
                let (app, mut point) = (HWND(window as *mut _), POINT { x, y });
                _ = ClientToScreen(app, &mut point);
                let found = WindowFromPoint(point);
                if found == app { 0 } else { i32::from(IsChild(app, found).as_bool()) + 2 * i32::from(found.is_invalid()) }
            }
        })
    };
    assert_eq!(at(300, 300).await, 0, "a page that was not put anywhere is not seen");
    page.0.give_mouse(true);
    let place = Place { x: 100, y: 50, width: 600, height: 400, scale: 2.0, radius: 20, holes: vec![[200, 100, 50, 50]] };
    page.0.place(Some(place.clone()));
    pause(500).await;
    assert_eq!(page.run("[innerWidth, innerHeight, devicePixelRatio]").await, json!([300, 200, 2]));
    let mut seen = Vec::new();
    for (x, y) in [(300, 300), (99, 300), (101, 51), (325, 175), (299, 175), (699, 300), (701, 300)] {
        seen.push(at(x, y).await);
    }
    assert_eq!(seen, [1, 0, 0, 0, 1, 1, 0]);
    page.0.place(Some(Place { holes: vec![], radius: 0, ..place }));
    pause(200).await;
    assert_eq!((at(325, 175).await, at(101, 51).await), (1, 1), "without a hole");
    // The agent's page lets every click through, and what the agent clicks still arrives.
    page.0.give_mouse(false);
    pause(200).await;
    assert_eq!(at(300, 300).await, 0);
    let is_off = move || unsafe {
        let host = GetWindow(HWND(window as *mut _), GW_CHILD).unwrap();
        (IsWindowVisible(host).as_bool(), IsWindowEnabled(host).as_bool())
    };
    assert_eq!(stage.there(is_off).await, (true, false));
    page.go("http://shop.test/dialogs").await;
    page.click("#alert").await;
    pause(200).await;
    assert_eq!(page.run("document.getElementById('said').textContent").await, "told");
    page.0.place(None);
    pause(200).await;
    assert_eq!(stage.there(is_off).await, (false, false));
    own.end().await;
}

async fn a_page_does_not_take_the_keyboard(stage: Stage) {
    let own = stage.own();
    let window = stage.window;
    let page = own.tab().await;
    page.0.place(Some(whole()));
    let has = move || unsafe { GetFocus().0 as isize == window };
    stage.there(move || _ = unsafe { SetFocus(Some(HWND(window as *mut _))) }).await;
    assert!(stage.there(has).await, "the desktop of the check has a keyboard");
    // Also when it would come back at once.
    let lost = || LOST_KEYS.load(std::sync::atomic::Ordering::SeqCst);
    let before = lost();
    page.go("http://shop.test/").await;
    page.run("{ const i = document.createElement('input'); document.body.append(i); i.focus(); window.focus(); }").await;
    page.click("input").await;
    types(&page, "a").await;
    page.call("Page.bringToFront", json!({})).await;
    page.run("window.w = open('/dialogs', 'p'), 1").await;
    pause(500).await;
    page.run("w.focus(), w.close(), 1").await;
    pause(300).await;
    assert!(stage.there(has).await, "the page took it");
    // What a page would have to do. The same step works as soon as the page is the user's: only the lock is in the way.
    let take = move || unsafe {
        let page = GetWindow(HWND(window as *mut _), GW_CHILD).unwrap();
        _ = SetFocus(GetWindow(page, GW_CHILD).ok());
        GetFocus().0 as isize == window
    };
    assert!(stage.there(take).await, "the page could take it");
    assert_eq!(lost(), before, "for a moment");
    page.0.give_mouse(true);
    assert!(!stage.there(take).await, "nothing would have been seen");
    assert!(lost() > before);
    page.0.give_mouse(false);
    pause(300).await;
    assert!(stage.there(has).await, "and it comes back with the page");
    // The user's own way in, taken back while the browser is still on it.
    for wait in 0..12 {
        page.0.give_mouse(true);
        page.0.focus(false);
        pause(wait).await;
        page.0.give_mouse(false);
        pause(150).await;
        assert!(stage.there(has).await, "after {wait} ms");
    }
    page.0.give_mouse(true);
    page.0.focus(false);
    pause(300).await;
    assert!(!stage.there(has).await, "the user gave it to the page");
    own.end().await;
}

async fn a_page_that_nobody_sees_works_and_one_at_rest_waits(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    page.go("http://shop.test/").await;
    let picture = page.call("Page.captureScreenshot", json!({ "format": "jpeg" })).await;
    assert!(picture["data"].as_str().is_some_and(|data| data.len() > 1000));
    page.run("window.count = 0, setInterval(() => { count += 1; }, 20), 1").await;
    pause(1000).await;
    let count = page.run("count").await.as_u64().unwrap();
    assert!(count > 20, "{count}");
    page.0.rest(true);
    pause(1500).await;
    let before = page.run("count").await.as_u64().unwrap();
    pause(2000).await;
    page.0.rest(false);
    let after = page.run("count").await.as_u64().unwrap();
    println!("  at rest: {before} to {after} in two seconds");
    assert!(after - before < 60);
    pause(500).await;
    assert!(page.run("count").await.as_u64().unwrap() > after + 5);
    let picture = page.call("Page.captureScreenshot", json!({ "format": "jpeg" })).await;
    assert!(picture["data"].as_str().is_some_and(|data| data.len() > 1000));
    own.end().await;
}

async fn a_page_that_ended_opens_again_under_the_same_rules(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    page.0.hold(Hold { visits: false, writes: true }).await.unwrap();
    page.go("http://shop.test/").await;
    let mut events = page.0.events();
    let waits = page.0.cdp().call("", "Runtime.evaluate", json!({ "expression": "new Promise(() => {})", "awaitPromise": true }));
    let start = Instant::now();
    drop(page.0.cdp().call("", "Page.crash", json!({})));
    assert_eq!(waits.await, Err(CdpError::Closed));
    assert!(start.elapsed() < Duration::from_secs(5));
    assert!(next(&mut events, |event| matches!(event, TabEvent::Crashed).then_some(())).await.is_some());
    assert_eq!(page.0.state().failed, Some(Failed::Crashed));
    page.go("http://shop.test/").await;
    page.until(|state| state.failed.is_none()).await;
    page.run("void fetch('/api?again', { method: 'POST', body: 'x' })").await;
    assert!(next(&mut events, |event| matches!(event, TabEvent::Held { .. }).then_some(())).await.is_some());
    assert!(own.web.sent_to("/api").is_empty());
    assert_eq!(page.run(HAS_DEVICE).await, false);
    page.0.give_mouse(true);
    types(&page, "a").await;
    assert!(next(&mut events, |event| matches!(event, TabEvent::UserTyped { .. }).then_some(())).await.is_some());
    own.end().await;
}

async fn a_page_that_hangs_is_freed(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    page.go("http://shop.test/").await;
    let hang = json!({ "expression": "for (;;) {}" });
    assert_eq!(page.0.cdp().call("", "Runtime.evaluate", hang).await, Err(CdpError::NoAnswer));
    assert_eq!(page.run("1 + 1").await, 2);
    own.end().await;
}

async fn a_tab_says_what_became_of_its_page(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    page.go("http://shop.test/redirect").await;
    page.title("Arrived").await;
    let state = page.0.state();
    assert_eq!(
        (state.url.as_str(), state.can_go_back, state.is_secure, state.failed),
        ("http://shop.test/arrived", true, false, None)
    );
    for (address, failed) in [
        ("http://shop.test/nothing-here", None),
        ("http://nobody.test/", Some(Failed::Offline)),
        ("http://192.168.0.1/", Some(Failed::Blocked)),
        ("http://127.0.0.1/", Some(Failed::Blocked)),
        ("http://rebind.test/", Some(Failed::Blocked)),
        ("http://shop.test:22/", Some(Failed::Blocked)),
        ("https://192.168.0.1/", Some(Failed::Blocked)),
        ("https://nobody.test/", Some(Failed::Offline)),
        ("http://shop.test/", None),
    ] {
        page.go(address).await;
        page.until(|state| state.failed == failed).await;
    }
    own.end().await;
}

async fn the_data_stay_until_they_are_cleared(stage: Stage) {
    let own = stage.own();
    let page = own.tab().await;
    page.go("http://shop.test/").await;
    page.run("document.cookie = 'kept=1; max-age=9999', localStorage.setItem('kept', 1)").await;
    pause(300).await;
    page.0.close();
    let start = Instant::now();
    let page = own.tab().await;
    println!("  again after {} ms", start.elapsed().as_millis());
    page.go("http://shop.test/").await;
    assert_eq!(page.run("[document.cookie, localStorage.kept]").await, json!(["kept=1", "1"]));
    let mut events = page.0.events();
    let start = Instant::now();
    own.engine.clear().await.unwrap();
    println!("  cleared after {} ms", start.elapsed().as_millis());
    assert!(next(&mut events, |event| matches!(event, TabEvent::Closed).then_some(())).await.is_some());
    assert!(!own.folder.path().join("browser").join("profile").exists());
    let page = own.tab().await;
    page.go("http://shop.test/").await;
    assert_eq!(page.run("[document.cookie, localStorage.kept ?? '']").await, json!(["", ""]));
    own.end().await;
}

/// The only check that needs the internet, so it runs only by its name: a few plain requests, with the names, the certificates and
/// the proxy of this computer.
async fn asked_real_sites_open_and_a_name_for_this_computer_does_not(stage: Stage) {
    let own = stage.own_with(|options| options.testing.names = None);
    let page = own.tab().await;
    for (address, failed) in [
        ("https://example.com/", None),
        ("http://example.com/", None),
        ("https://expired.badssl.com/", Some(Failed::Blocked)),
        // A public name that means 127.0.0.1.
        ("http://localtest.me/", Some(Failed::Blocked)),
        ("https://localtest.me/", Some(Failed::Blocked)),
        ("https://unimux-nothing.invalid/", Some(Failed::Offline)),
    ] {
        let start = Instant::now();
        // A real site may take longer than one answer.
        _ = page.0.cdp().call("", "Page.navigate", json!({ "url": address })).await;
        page.until(|state| !state.is_loading).await;
        let state = page.0.state();
        println!("  {address} {} ms {state:?}", start.elapsed().as_millis());
        // That site often does not answer at all.
        let is_slow = address.contains("badssl") && state.failed == Some(Failed::Offline);
        assert!(state.failed == failed || is_slow, "{address}: {:?}", state.failed);
        assert_eq!(state.is_secure, failed.is_none() && state.url.starts_with("https:"), "{address}");
    }
    own.end().await;
}
