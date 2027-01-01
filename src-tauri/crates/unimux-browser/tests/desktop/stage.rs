//! What every check stands on: the thread of the window, an engine with a folder of its own, and a tab with a few short words.

use std::collections::VecDeque;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tokio::sync::broadcast;
use unimux_browser::gate::LocalPorts;
use unimux_browser::storage::Folders;
use unimux_browser::win::{Options, Testing, Ui, WinEngine};
use unimux_browser::{Engine, Keys, Tab, TabEvent};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::w;

use crate::web::Web;

pub type Check = fn(Stage) -> Pin<Box<dyn Future<Output = ()> + Send>>;

/// Nothing may be heard, and the fake sites count as encrypted ones: much of the web exists only there.
const FLAGS: &str = "--mute-audio --unsafely-treat-insecure-origin-as-secure=http://evil.test,http://shop.test";

#[derive(Clone)]
pub struct Stage {
    pub ui: Ui,
    pub window: isize,
}

/// How often the keyboard was taken from the window of the app, also when it came back at once.
pub static LOST_KEYS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

unsafe extern "system" fn procedure(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    if message == WM_KILLFOCUS {
        LOST_KEYS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }
    // SAFETY: the message as it came.
    unsafe { DefWindowProcW(window, message, w, l) }
}

type Work = Box<dyn FnOnce() + Send>;

/// Runs the checks one after the other. This thread is the one of the window.
pub fn run(args: &[String], all: &[(&str, Check)]) -> i32 {
    let wanted: Vec<&String> = args.iter().filter(|arg| !arg.starts_with("--")).collect();
    let queue = Arc::<Mutex<VecDeque<Work>>>::default();
    // SAFETY: the usual beginning of a thread with windows.
    let (window, thread) = unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().expect("COM");
        let module = GetModuleHandleW(None).expect("this program");
        let class = WNDCLASSW {
            lpfnWndProc: Some(procedure),
            hInstance: module.into(),
            lpszClassName: w!("stage"),
            ..Default::default()
        };
        RegisterClassW(&class);
        let (style, module) = (WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN, Some(module.into()));
        let window =
            CreateWindowExW(WINDOW_EX_STYLE(0), w!("stage"), w!("stage"), style, 0, 0, 1400, 900, None, None, module, None);
        let window = window.expect("a window");
        _ = ShowWindow(window, SW_SHOWNOACTIVATE);
        (window, GetCurrentThreadId())
    };
    let ui: Ui = {
        let queue = queue.clone();
        Arc::new(move |work| {
            // As in the app: who is on that thread already waits for nothing.
            // SAFETY: a call without arguments.
            if unsafe { GetCurrentThreadId() } == thread {
                return work();
            }
            queue.lock().unwrap().push_back(work);
            // SAFETY: a message without pointers to the thread above.
            _ = unsafe { PostThreadMessageW(thread, WM_APP, WPARAM(0), LPARAM(0)) };
        })
    };
    let stage = Stage { ui: ui.clone(), window: window.0 as isize };
    let runtime = tokio::runtime::Runtime::new().expect("a runtime");
    let chosen: Vec<(&'static str, Check)> = all
        .iter()
        .filter(|(name, _)| {
            (wanted.is_empty() && !name.starts_with("asked_")) || wanted.iter().any(|part| name.contains(part.as_str()))
        })
        .map(|(name, check)| (&*name.to_string().leak(), *check))
        .collect();
    let failed = Arc::new(Mutex::new(None));
    let result = failed.clone();
    runtime.spawn(async move {
        let mut count = 0;
        for (name, check) in chosen {
            let start = Instant::now();
            let done = tokio::time::timeout(Duration::from_secs(120), tokio::spawn(check(stage.clone()))).await;
            let is_good = matches!(done, Ok(Ok(())));
            count += i32::from(!is_good);
            let said = if is_good {
                "ok"
            } else if done.is_err() {
                "FAILED (too long)"
            } else {
                "FAILED"
            };
            println!("test {name} ... {said} ({} ms)", start.elapsed().as_millis());
        }
        *result.lock().unwrap() = Some(count);
        ui(Box::new(|| {}));
    });
    let mut message = MSG::default();
    loop {
        let next = queue.lock().unwrap().pop_front();
        if let Some(work) = next {
            work();
            continue;
        }
        if let Some(count) = *failed.lock().unwrap() {
            println!("\n{} failed", count);
            return i32::from(count > 0);
        }
        // SAFETY: the loop of this thread.
        unsafe {
            if !GetMessageW(&mut message, None, 0, 0).as_bool() {
                return 1;
            }
            _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    }
}

pub struct Ports(pub Vec<u16>);

impl LocalPorts for Ports {
    fn all(&self) -> Vec<u16> {
        self.0.clone()
    }
}

/// An engine and the web it sees. The folder goes with it.
pub struct Own {
    pub engine: Arc<WinEngine>,
    pub web: Web,
    pub folder: tempfile::TempDir,
}

impl Stage {
    pub fn own(&self) -> Own {
        self.own_with(|_| {})
    }

    pub fn own_with(&self, change: impl FnOnce(&mut Options)) -> Own {
        let (web, folder) = (Web::start(), tempfile::tempdir().unwrap());
        let window = self.window;
        let mut options = Options {
            folders: Folders::of(folder.path()),
            ui: self.ui.clone(),
            parent: Arc::new(move || window),
            ports: Arc::new(Ports(Vec::new())),
            // Ctrl+K, as in the app.
            is_shortcut: Arc::new(|keys: Keys| keys.ctrl && keys.key == u16::from(b'K')),
            testing: Testing { names: Some(web.names()), flags: FLAGS.into(), ..Testing::default() },
        };
        change(&mut options);
        Own { engine: WinEngine::new(options), web, folder }
    }

    /// Runs something on the thread of the window.
    pub async fn there<T: Send + 'static>(&self, work: impl FnOnce() -> T + Send + 'static) -> T {
        let (tell, told) = tokio::sync::oneshot::channel();
        (self.ui)(Box::new(move || _ = tell.send(work())));
        told.await.expect("the thread of the window runs")
    }
}

impl Own {
    pub async fn tab(&self) -> Page {
        Page(self.engine.open_tab("t1").await.unwrap_or_else(|why| panic!("no tab: {why:?}")))
    }

    /// Closes everything and waits until the browser let its folder go.
    pub async fn end(self) {
        self.engine.clear().await.expect("the browser ends");
    }
}

pub struct Page(pub Arc<dyn Tab>);

impl Page {
    pub async fn call(&self, method: &str, params: Value) -> Value {
        self.0.cdp().call("", method, params).await.unwrap_or_else(|why| panic!("{method}: {why:?}"))
    }

    pub async fn run(&self, script: &str) -> Value {
        run_in(&self.0, "", script).await
    }

    /// Opens an address and waits until it is there.
    pub async fn go(&self, url: &str) -> Value {
        let said = self.call("Page.navigate", json!({ "url": url })).await;
        self.until(|state| !state.is_loading).await;
        said
    }

    pub async fn until(&self, is: impl Fn(&unimux_browser::TabState) -> bool) {
        let end = Instant::now() + Duration::from_secs(15);
        while !is(&self.0.state()) {
            assert!(Instant::now() < end, "it did not come: {:?}", self.0.state());
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    pub async fn title(&self, wanted: &str) {
        self.until(|state| state.title == wanted).await;
    }

    /// Before a page was drawn the browser throws clicks and keys away.
    pub async fn drawn(&self) {
        self.run("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(1))))").await;
    }

    pub async fn click(&self, css: &str) {
        self.drawn().await;
        let at = format!(
            "(() => {{ const at = document.querySelector({css:?}).getBoundingClientRect(); return [at.x + at.width / 2, at.y + at.height / 2]; }})()"
        );
        let at = self.run(&at).await;
        for kind in ["mousePressed", "mouseReleased"] {
            let params = json!({ "type": kind, "x": at[0], "y": at[1], "button": "left", "clickCount": 1 });
            self.call("Input.dispatchMouseEvent", params).await;
        }
    }
}

/// The visible windows of this desktop beside the stage: their classes and titles.
pub fn windows_here(stage: &Stage) -> Vec<String> {
    unsafe extern "system" fn one(window: HWND, list: LPARAM) -> windows::core::BOOL {
        // SAFETY: the list lives as long as the call below; texts go into rooms of our own.
        unsafe {
            if IsWindowVisible(window).as_bool() {
                let (mut class, mut title) = ([0; 128], [0; 128]);
                let (class_length, length) = (GetClassNameW(window, &mut class), GetWindowTextW(window, &mut title));
                let text = |room: &[u16], length: i32| String::from_utf16_lossy(&room[..length.max(0) as usize]);
                let list = &mut *(list.0 as *mut Vec<(isize, String)>);
                let class = text(&class, class_length);
                // One of Windows itself, which comes and goes on every desktop.
                if class.starts_with("UAC") {
                    return true.into();
                }
                list.push((window.0 as isize, format!("{class} {:?}", text(&title, length))));
            }
        }
        true.into()
    }
    let mut list = Vec::<(isize, String)>::new();
    // SAFETY: as above. The threads of this program are on the desktop of its own.
    _ = unsafe { EnumWindows(Some(one), LPARAM(&raw mut list as isize)) };
    list.into_iter().filter(|(window, _)| *window != stage.window).map(|(_, text)| text).collect()
}

pub async fn run_in(tab: &Arc<dyn Tab>, session: &str, script: &str) -> Value {
    let params = json!({ "expression": script, "returnByValue": true, "awaitPromise": true, "userGesture": true });
    match tab.cdp().call(session, "Runtime.evaluate", params).await {
        Ok(said) if said["exceptionDetails"].is_null() => said["result"]["value"].clone(),
        other => panic!("{script}: {other:?}"),
    }
}

/// The next event that `pick` takes.
pub async fn next<T>(events: &mut unimux_browser::TabEvents, pick: impl Fn(TabEvent) -> Option<T>) -> Option<T> {
    let wanted = async {
        loop {
            match events.recv().await {
                Ok(event) => {
                    if let Some(it) = pick(event) {
                        return Some(it);
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => {}
                Err(_) => return None,
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(10), wanted).await.ok().flatten()
}
