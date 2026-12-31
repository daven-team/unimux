//! The browser as a whole: the gate, the process, the pages, and how they begin and end.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering::SeqCst};
use std::sync::{Arc, OnceLock, Weak};
use std::time::Duration;

use futures::FutureExt;
use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde_json::json;
use tokio::runtime::Handle;
use tokio::sync::{mpsc, oneshot};
use url::Url;
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    BytesReceivedChangedEventHandler, CreateCoreWebView2ControllerCompletedHandler, StateChangedEventHandler,
    TrySuspendCompletedHandler, take_pwstr,
};
use windows::Win32::Foundation::{HANDLE, HWND, WAIT_OBJECT_0};
use windows::Win32::System::Threading::{
    OpenProcess, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE, TerminateProcess, WaitForSingleObject,
};
use windows::core::{Error, HSTRING, Interface, PWSTR, Result as WinResult};

use super::peers::BrowserPeers;
use super::tab::WinTab;
use super::{Ui, cdp, environment, host, lock, on_ui};
use crate::cdp::Cdp;
use crate::engine::{Engine, Hold, Keys, Tab, TabEvent, TabState};
use crate::error::BrowserError;
use crate::gate::{Builder, Gate, LocalPorts, Why};
use crate::limits::{MAX_DOWNLOAD, TABS_OF_CHAT};
use crate::storage::Folders;

/// What the app gives.
pub struct Options {
    pub folders: Folders,
    pub ui: Ui,
    /// The window the pages lie in, asked on its thread. 0: there is none.
    pub parent: Arc<dyn Fn() -> isize + Send + Sync>,
    pub ports: Arc<dyn LocalPorts>,
    /// Whether a key that the user pressed in a page belongs to the app. Asked on the thread of the window.
    pub is_shortcut: Arc<dyn Fn(Keys) -> bool + Send + Sync>,
    #[cfg(any(test, feature = "testing"))]
    pub testing: Testing,
}

impl Options {
    /// The app builds it so: `testing` is there in some builds and not in others.
    pub fn new(
        folders: Folders,
        ui: Ui,
        parent: Arc<dyn Fn() -> isize + Send + Sync>,
        ports: Arc<dyn LocalPorts>,
        is_shortcut: Arc<dyn Fn(Keys) -> bool + Send + Sync>,
    ) -> Self {
        Self {
            folders,
            ui,
            parent,
            ports,
            is_shortcut,
            #[cfg(any(test, feature = "testing"))]
            testing: Testing::default(),
        }
    }
}

/// The names of a fake web, and more flags for the browser. Never in a release build.
#[cfg(any(test, feature = "testing"))]
#[derive(Default)]
pub struct Testing {
    pub names: Option<crate::gate::Names>,
    pub flags: String,
    /// Only `flags`, without the ones of the gate, to see what it is good for.
    pub is_open: bool,
    /// A browser that is not behind the gate opens all the same.
    pub is_unchecked: bool,
    /// Instead of [`crate::limits::HELD`].
    pub held: Option<Duration>,
    /// The permissions pages asked for: the kind, and what the request says after our answer.
    pub asked: Arc<Mutex<Vec<(i32, i32)>>>,
}

/// How long a browser that just ended may keep its folder.
const LETS_GO: Duration = Duration::from_secs(10);
/// How long a browser that is in the way may take to end by itself.
const ENDS: Duration = Duration::from_secs(2);
const AGAIN: Duration = Duration::from_millis(100);

pub struct Inner {
    id: u64,
    options: Options,
    /// One tab is opened at a time, and none while the data is cleared.
    opening: tokio::sync::Mutex<()>,
    gate: Mutex<Option<Arc<Gate>>>,
    local: Mutex<HashMap<String, Vec<u16>>>,
    /// The chat of every tab that is there.
    tabs: Mutex<HashMap<u32, String>>,
    known: Arc<Mutex<HashSet<u32>>>,
    runtime: OnceLock<Handle>,
    /// The browser that ran last. It may still be ending.
    process: Mutex<Option<Arc<OwnedHandle>>>,
    me: Weak<Inner>,
}

/// The pages of WebView2. The last tab ends the browser; the gate stays, for the next one.
pub struct WinEngine(Arc<Inner>);

/// A page on the thread of the window.
pub struct Page {
    pub tab: Arc<WinTab>,
    pub window: HWND,
    pub controller: ICoreWebView2Controller,
    pub core: ICoreWebView2,
    downloads: RefCell<HashMap<u64, Waiting>>,
}

/// A file that waits for an answer.
struct Waiting(ICoreWebView2DownloadStartingEventArgs, ICoreWebView2Deferral);

/// The process of one engine.
struct Browser {
    environment: ICoreWebView2Environment,
    /// Pages that are on their way.
    begun: u32,
    /// It was seen to go through the gate.
    is_good: bool,
}

thread_local! {
    static PAGES: RefCell<HashMap<u32, Rc<Page>>> = RefCell::default();
    static BROWSERS: RefCell<HashMap<u64, Browser>> = RefCell::default();
}

static LAST_ENGINE: AtomicU64 = AtomicU64::new(0);
static LAST_TAB: AtomicU32 = AtomicU32::new(0);

// No borrow of the two lasts while the browser or Windows is called: both come back into the window procedure and the events.

pub fn page(id: u32) -> Option<Rc<Page>> {
    PAGES.with_borrow(|pages| pages.get(&id).cloned())
}

/// The processes of the browser; `None`: it does not run.
pub fn processes(engine: u64) -> Option<HashSet<u32>> {
    let environment = BROWSERS.with_borrow(|all| all.get(&engine).map(|browser| browser.environment.clone()))?;
    // SAFETY: the live environment, on its thread.
    unsafe {
        let list = environment.cast::<ICoreWebView2Environment8>().ok()?.GetProcessInfos().ok()?;
        let mut count = 0;
        list.Count(&mut count).ok()?;
        let id = |at| {
            let mut id = 0;
            list.GetValueAtIndex(at).and_then(|one| one.ProcessId(&mut id)).ok().map(|()| id as u32)
        };
        Some((0..count).filter_map(id).collect())
    }
}

/// The keyboard goes into the page.
pub fn focus(id: u32, back: bool) {
    if let Some(page) = page(id).filter(|page| page.tab.is_users()) {
        host::focus(&page.controller, back);
    }
}

pub fn close(id: u32) {
    if let Some(page) = PAGES.with_borrow_mut(|pages| pages.remove(&id)) {
        end(&page);
        host::destroy(page.window);
    }
}

/// Its window was destroyed with the one of the app.
pub fn lost(id: u32) {
    if let Some(page) = PAGES.with_borrow_mut(|pages| pages.remove(&id)) {
        end(&page);
    }
}

fn end(page: &Page) {
    for (_, Waiting(args, deferral)) in page.downloads.take() {
        // SAFETY: arguments that were kept by their deferral.
        _ = unsafe { args.SetCancel(true).and_then(|()| deferral.Complete()) };
    }
    // SAFETY: the controller of a page that goes away.
    _ = unsafe { page.controller.Close() };
    page.tab.end(true);
    page.tab.emit(TabEvent::Closed);
    if let Some(engine) = page.tab.engine.upgrade() {
        engine.tabs.lock().remove(&page.tab.id);
        end_unused(engine.id);
    }
}

/// Without a page there is no browser.
fn end_unused(engine: u64) {
    let has_pages =
        PAGES.with_borrow(|pages| pages.values().any(|page| page.tab.engine.upgrade().is_some_and(|of| of.id == engine)));
    let gone = BROWSERS.with_borrow_mut(|all| match all.get(&engine) {
        Some(browser) if browser.begun == 0 && !has_pages => all.remove(&engine),
        _ => None,
    });
    drop(gone);
}

fn close_all(engine: u64) {
    let of_it = |page: &&Rc<Page>| page.tab.engine.upgrade().is_none_or(|of| of.id == engine);
    let all: Vec<u32> = PAGES.with_borrow(|pages| pages.values().filter(of_it).map(|page| page.tab.id).collect());
    all.into_iter().for_each(close);
    end_unused(engine);
}

type Made = Box<dyn FnOnce(WinResult<Arc<WinTab>>)>;

/// Begins a page for the chat; `done` is called on this thread.
fn begin(inner: &Arc<Inner>, thread: &str, hold: Hold, done: Made) {
    let id = LAST_TAB.fetch_add(1, SeqCst) + 1;
    let environment = BROWSERS.with_borrow_mut(|all| {
        let browser = all.get_mut(&inner.id)?;
        browser.begun += 1;
        Some(browser.environment.clone())
    });
    let Some(environment) = environment else { return done(Err(Error::empty())) };
    let parent = HWND((inner.options.parent)() as *mut _);
    let window = if parent.is_invalid() { Err(Error::empty()) } else { host::create(parent, id) };
    let window = match window {
        Ok(window) => window,
        Err(why) => {
            begun(inner.id);
            return done(Err(why));
        }
    };
    let (own, thread) = (inner.clone(), thread.to_string());
    let done = Rc::new(std::cell::Cell::new(Some(done)));
    let tell = done.clone();
    let handler = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |code, controller| {
        let made = code
            .and_then(|()| controller.ok_or_else(Error::empty))
            .and_then(|controller| dress(&own, id, &thread, hold, window, controller));
        if made.is_err() {
            host::destroy(window);
        }
        begun(own.id);
        if let Some(done) = tell.take() {
            done(made);
        }
        Ok(())
    }));
    // SAFETY: the window is alive, and the handler keeps what it needs.
    if let Err(why) = unsafe { environment.CreateCoreWebView2Controller(window, &handler) } {
        host::destroy(window);
        begun(inner.id);
        if let Some(done) = done.take() {
            done(Err(why));
        }
    }
}

fn begun(engine: u64) {
    BROWSERS.with_borrow_mut(|all| {
        if let Some(browser) = all.get_mut(&engine) {
            browser.begun -= 1;
        }
    });
    end_unused(engine);
}

/// Makes a tab of the controller. Whatever cannot be locked is an error: then there is no page.
fn dress(
    inner: &Arc<Inner>,
    id: u32,
    thread: &str,
    hold: Hold,
    window: HWND,
    controller: ICoreWebView2Controller,
) -> WinResult<Arc<WinTab>> {
    let tab = WinTab::new(id, thread, &inner.options.ui, inner.me.clone(), hold, inner.held());
    let made = (|| {
        host::fill(&controller)?;
        host::give_mouse(window, false);
        // SAFETY: the live controller, on its thread.
        let core = unsafe { controller.CoreWebView2()? };
        inner.remember(&core)?;
        lock::settings(&core, &inner.options.folders.profile().join("downloads"))?;
        #[cfg(any(test, feature = "testing"))]
        let asked = {
            let list = inner.options.testing.asked.clone();
            move |args: &ICoreWebView2PermissionRequestedEventArgs| {
                let (mut kind, mut state) = Default::default();
                // SAFETY: the live request.
                let is = unsafe { args.PermissionKind(&mut kind).and_then(|()| args.State(&mut state)) };
                list.lock().push(is.map_or((-1, -1), |()| (kind.0, state.0)));
            }
        };
        #[cfg(not(any(test, feature = "testing")))]
        let asked = |_: &ICoreWebView2PermissionRequestedEventArgs| {};
        lock::refuse(&core, asked)?;
        lock::navigation(&core, &tab)?;
        lock::doings(&core, &tab)?;
        lock::keys(&controller, &tab)?;
        let (to, from) = mpsc::unbounded_channel();
        cdp::listen(&core, &to)?;
        let runtime = inner.runtime.get().ok_or_else(Error::empty)?;
        runtime.spawn(tab.clone().hear(from));
        Ok(core)
    })();
    let core = match made {
        Ok(core) => core,
        Err(why) => {
            // SAFETY: a controller nobody else has.
            _ = unsafe { controller.Close() };
            return Err(why);
        }
    };
    inner.tabs.lock().insert(id, thread.into());
    let page = Page { tab: tab.clone(), window, controller, core, downloads: RefCell::default() };
    PAGES.with_borrow_mut(|pages| pages.insert(id, Rc::new(page)));
    Ok(tab)
}

/// The page of `tab` wants a new window: a tab of the same chat under the same rules, dressed before anything opens in it.
pub fn open_from(tab: &Arc<WinTab>, args: ICoreWebView2NewWindowRequestedEventArgs) {
    let Some(inner) = tab.engine.upgrade() else { return };
    // Here too, because a page asks faster than anybody else can count.
    if inner.count(&tab.thread) >= TABS_OF_CHAT {
        return;
    }
    // SAFETY: arguments of the event that runs.
    let Ok(deferral) = (unsafe { args.GetDeferral() }) else { return };
    let (opener, hold) = (tab.clone(), tab.sessions.lock().hold);
    let own = inner.clone();
    begin(
        &inner,
        &tab.thread,
        hold,
        Box::new(move |made| {
            let finish = move || _ = unsafe { deferral.Complete() };
            let (Ok(new), Some(runtime)) = (made, own.runtime.get()) else { return finish() };
            // The two stay on this thread and wait here for the page.
            let (ready, is_ready) = oneshot::channel::<bool>();
            WAITING.with_borrow_mut(|all| all.insert(new.id, (args, Box::new(finish) as Box<dyn FnOnce()>)));
            let made = new.clone();
            runtime.spawn(async move {
                let is_good = made.prepare().await.is_ok();
                _ = ready.send(is_good);
            });
            let ui = own.options.ui.clone();
            runtime.spawn(async move {
                let is_good = is_ready.await.unwrap_or(false);
                let (id, own_new) = (new.id, new.clone());
                let given = on_ui(&ui, move |tell| {
                    let given = page(id).filter(|_| is_good).is_some_and(|page| {
                        WAITING.with_borrow(|all| {
                            // SAFETY: arguments that are kept by their deferral, and a page of the same browser.
                            all.get(&id).is_some_and(|(args, _)| unsafe { args.SetNewWindow(&page.core) }.is_ok())
                        })
                    });
                    // The page has another beginning now, and forgot some of it. In the same turn: nothing in it asks sooner.
                    _ = tell.send(given.then(|| own_new.prepare()));
                });
                let is_good = match given.await.flatten() {
                    Some(prepared) => prepared.await.is_ok(),
                    None => false,
                };
                ui(Box::new(move || {
                    if let Some((_, finish)) = WAITING.with_borrow_mut(|all| all.remove(&id)) {
                        finish();
                    }
                    if is_good {
                        opener.emit(TabEvent::Opened(new));
                    } else {
                        close(id);
                    }
                }));
            });
        }),
    );
}

type Opening = (ICoreWebView2NewWindowRequestedEventArgs, Box<dyn FnOnce()>);

thread_local! {
    static WAITING: RefCell<HashMap<u32, Opening>> = RefCell::default();
}

impl Page {
    /// Whether the dialogs of the page are answered by us; else the user sees them.
    pub fn answer_dialogs(&self, by_us: bool) {
        // SAFETY: the live page, on its thread.
        _ = unsafe { self.core.Settings().and_then(|settings| settings.SetAreDefaultScriptDialogsEnabled(!by_us)) };
    }

    pub fn rest(&self, is_resting: bool) {
        // SAFETY: the live page, on its thread.
        _ = unsafe {
            (|| {
                if !is_resting {
                    self.core.cast::<ICoreWebView2_3>()?.Resume()?;
                    return self.controller.SetIsVisible(true);
                }
                self.controller.SetIsVisible(false)?;
                self.core.cast::<ICoreWebView2_3>()?.TrySuspend(&TrySuspendCompletedHandler::create(Box::new(|_, _| Ok(()))))
            })()
        };
    }

    /// One file at a time waits; a page that wants to give more is refused.
    pub fn download(&self, args: ICoreWebView2DownloadStartingEventArgs) -> WinResult<()> {
        // SAFETY: arguments of the event that runs, and texts that are ours to free.
        unsafe {
            if !self.downloads.borrow().is_empty() {
                return args.SetCancel(true);
            }
            let operation = args.DownloadOperation()?;
            let (mut url, mut path, mut size) = (PWSTR::null(), PWSTR::null(), -1);
            operation.Uri(&mut url)?;
            args.ResultFilePath(&mut path)?;
            operation.TotalBytesToReceive(&mut size)?;
            let (url, path) = (take_pwstr(url), take_pwstr(path));
            let file = path.rsplit(['\\', '/']).next().unwrap_or_default().to_string();
            let deferral = args.GetDeferral()?;
            let id = lock::LAST_DOWNLOAD.with(|last| {
                last.set(last.get() + 1);
                last.get()
            });
            self.downloads.borrow_mut().insert(id, Waiting(args, deferral));
            self.tab.emit(TabEvent::Download { id, url, file, size: u64::try_from(size).ok() });
        }
        Ok(())
    }

    pub fn answer_download(&self, id: u64, to: Option<PathBuf>) {
        let Some(Waiting(args, deferral)) = self.downloads.borrow_mut().remove(&id) else { return };
        // SAFETY: arguments that were kept by their deferral.
        unsafe {
            let begun = to.ok_or_else(Error::empty).and_then(|to| self.begin_download(id, &args, &to));
            if begun.is_err() {
                _ = args.SetCancel(true);
                self.tab.emit(TabEvent::Downloaded { id, is_there: false });
            }
            _ = deferral.Complete();
        }
    }

    unsafe fn begin_download(
        &self,
        id: u64,
        args: &ICoreWebView2DownloadStartingEventArgs,
        to: &std::path::Path,
    ) -> WinResult<()> {
        // Never over a file that is there, and never to a place that depends on where the app was started.
        let is_free =
            to.is_absolute() && !to.exists() && to.parent().is_some_and(|folder| std::fs::create_dir_all(folder).is_ok());
        unsafe {
            let operation = args.DownloadOperation()?;
            let mut size = -1;
            operation.TotalBytesToReceive(&mut size)?;
            if !is_free || u64::try_from(size).is_ok_and(|size| size > MAX_DOWNLOAD) {
                return Err(Error::empty());
            }
            let (own, mut token) = (self.tab.clone(), 0);
            operation.add_StateChanged(
                &StateChangedEventHandler::create(Box::new(move |operation, _| {
                    let Some(operation) = operation else { return Ok(()) };
                    let mut state = COREWEBVIEW2_DOWNLOAD_STATE::default();
                    operation.State(&mut state)?;
                    if state != COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS {
                        own.emit(TabEvent::Downloaded { id, is_there: state == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED });
                    }
                    Ok(())
                })),
                &mut token,
            )?;
            // The size is only what the server says.
            operation.add_BytesReceivedChanged(
                &BytesReceivedChangedEventHandler::create(Box::new(|operation, _| {
                    let Some(operation) = operation else { return Ok(()) };
                    let mut read = 0;
                    operation.BytesReceived(&mut read)?;
                    if u64::try_from(read).is_ok_and(|read| read > MAX_DOWNLOAD) { operation.Cancel() } else { Ok(()) }
                })),
                &mut token,
            )?;
            args.SetResultFilePath(&HSTRING::from(to))
        }
    }
}

impl Inner {
    pub fn why_refused(&self, url: &Url) -> Option<Why> {
        self.gate.lock().as_ref()?.why_refused(url)
    }

    /// Whether the chat may have pages of this computer at `port`.
    pub fn has_local(&self, thread: &str, port: u16) -> bool {
        self.local.lock().get(thread).is_some_and(|ports| ports.contains(&port))
    }

    fn held(&self) -> Duration {
        #[cfg(any(test, feature = "testing"))]
        if let Some(held) = self.options.testing.held {
            return held;
        }
        crate::limits::HELD
    }

    pub fn is_shortcut(&self, keys: Keys) -> bool {
        (self.options.is_shortcut)(keys)
    }

    fn remember(&self, core: &ICoreWebView2) -> WinResult<()> {
        let mut id = 0;
        // SAFETY: the live page, and a handle that nobody else has.
        let process = unsafe {
            core.BrowserProcessId(&mut id)?;
            OwnedHandle::from_raw_handle(OpenProcess(PROCESS_SYNCHRONIZE | PROCESS_TERMINATE, false, id)?.0)
        };
        *self.process.lock() = Some(Arc::new(process));
        Ok(())
    }

    /// Waits for the browser that ran last. Sometimes it takes many seconds to put its data in order: after [`ENDS`] it is ended.
    async fn wait_for_end(&self) {
        let Some(process) = self.process.lock().clone() else { return };
        let ended = tokio::task::spawn_blocking(move || {
            let process = HANDLE(process.as_raw_handle());
            // SAFETY: a live handle of the browser that this engine began.
            unsafe {
                if WaitForSingleObject(process, ENDS.as_millis() as u32) != WAIT_OBJECT_0 {
                    _ = TerminateProcess(process, 0);
                    WaitForSingleObject(process, LETS_GO.as_millis() as u32);
                }
            }
        });
        _ = ended.await;
    }

    fn count(&self, thread: &str) -> usize {
        self.tabs.lock().values().filter(|of| *of == thread).count()
    }

    async fn open(self: Arc<Self>, thread: String) -> Result<Arc<dyn Tab>, BrowserError> {
        _ = self.runtime.set(Handle::current());
        let _one = self.opening.lock().await;
        if self.count(&thread) >= TABS_OF_CHAT {
            return Err(BrowserError::TooManyTabs);
        }
        let gate = self.gate().await?;
        let id = self.id;
        let is_good = on_ui(&self.options.ui, move |tell| {
            _ = tell.send(BROWSERS.with_borrow(|all| all.get(&id).is_some_and(|browser| browser.is_good)));
        });
        let is_new = !is_good.await.unwrap_or(false);
        let end = tokio::time::Instant::now() + LETS_GO;
        let tab = loop {
            if is_new {
                self.start(&gate).await?;
            }
            let (own, thread) = (self.clone(), thread.clone());
            let made = on_ui(&self.options.ui, move |tell| {
                let done = Box::new(move |made: WinResult<Arc<WinTab>>| _ = tell.send(made.map_err(|why| why.code())));
                begin(&own, &thread, Hold::default(), done);
            });
            match made.await {
                Some(Ok(tab)) => break tab,
                // The browser with the last gate has the folder: often this is seen only here.
                Some(Err(environment::BUSY)) if is_new && tokio::time::Instant::now() < end => self.wait_for_end().await,
                _ => {
                    (self.options.ui)(Box::new(move || end_unused(id)));
                    return Err(BrowserError::Failed);
                }
            }
        };
        #[cfg(any(test, feature = "testing"))]
        let is_new = is_new && !self.options.testing.is_unchecked;
        if is_new && !self.is_behind(&gate, &tab).await {
            tab.close();
            return Err(BrowserError::NoGate);
        }
        if tab.prepare().await.is_err() {
            tab.close();
            return Err(BrowserError::Failed);
        }
        Ok(tab)
    }

    /// The gate of this run; another one once the last one ended.
    async fn gate(self: &Arc<Self>) -> Result<Arc<Gate>, BrowserError> {
        if let Some(gate) = self.gate.lock().clone() {
            return Ok(gate);
        }
        let peers = BrowserPeers { ui: self.options.ui.clone(), engine: self.id, known: self.known.clone() };
        let builder = Builder::new(self.options.ports.clone(), Arc::new(peers)).map_err(|_| BrowserError::NoGate)?;
        #[cfg(any(test, feature = "testing"))]
        let builder = match self.options.testing.names.clone() {
            Some(names) => builder.with_names(names).with_networks(Vec::new).proxy(Arc::new(unimux_net::proxy::NoProxy)),
            None => builder,
        };
        let gate = Arc::new(builder.start().await.map_err(|_| BrowserError::NoGate)?);
        self.local.lock().iter().for_each(|(thread, ports)| gate.allow_local(thread, ports));
        *self.gate.lock() = Some(gate.clone());
        // Without it the pages reach nothing, and somebody else could take its port: they are closed.
        let (ended, me) = (gate.ended(), self.me.clone());
        tokio::spawn(async move {
            ended.await;
            let Some(inner) = me.upgrade() else { return };
            *inner.gate.lock() = None;
            let id = inner.id;
            (inner.options.ui)(Box::new(move || close_all(id)));
        });
        Ok(gate)
    }

    /// Starts the browser. One that just ended may still have the folder.
    async fn start(&self, gate: &Gate) -> Result<(), BrowserError> {
        let folder = self.options.folders.profile();
        // WebView2 shows a window of its own for a folder that cannot be written.
        let probe = folder.join("unimux-probe");
        let is_writable = std::fs::create_dir_all(&folder).and_then(|()| std::fs::write(&probe, b"")).is_ok();
        _ = std::fs::remove_file(&probe);
        if !is_writable {
            return Err(BrowserError::Failed);
        }
        #[cfg(any(test, feature = "testing"))]
        let flags = match self.options.testing.is_open {
            true => self.options.testing.flags.clone(),
            false => environment::flags(gate.port(), &self.options.testing.flags),
        };
        #[cfg(not(any(test, feature = "testing")))]
        let flags = environment::flags(gate.port(), "");
        self.known.lock().clear();
        let end = tokio::time::Instant::now() + LETS_GO;
        loop {
            let (id, folder, flags) = (self.id, folder.clone(), flags.clone());
            let begun = on_ui(&self.options.ui, move |tell| {
                environment::create(&folder, &flags, move |made| {
                    let done = made.map_err(|why| why.code()).map(|environment| {
                        let browser = Browser { environment, begun: 0, is_good: false };
                        BROWSERS.with_borrow_mut(|all| all.insert(id, browser));
                    });
                    _ = tell.send(done);
                });
            });
            match begun.await {
                Some(Ok(())) => return Ok(()),
                Some(Err(environment::BUSY)) if tokio::time::Instant::now() < end => {
                    self.wait_for_end().await;
                    tokio::time::sleep(AGAIN).await;
                }
                _ => return Err(BrowserError::Failed),
            }
        }
    }

    /// Rule G7, in the first tab of a new browser. Afterwards that one is as new.
    async fn is_behind(&self, gate: &Gate, tab: &Arc<WinTab>) -> bool {
        let Ok(check) = gate.check().await else { return false };
        let go = |url: &str| tab.cdp.call("", "Page.navigate", json!({ "url": url }));
        let url = check.url.clone();
        // A page that does not even open ends it; one that opens tells the gate how it went.
        let opens = async { matches!(go(&url).await, Ok(said) if said["errorText"].is_null()) };
        let is_good = tokio::select! {
            is_good = check.passed() => is_good,
            false = opens => false,
        };
        gate.end_check();
        if !is_good || go("about:blank").await.is_err() {
            return false;
        }
        let end = tokio::time::Instant::now() + LETS_GO;
        while tab.state().is_loading || tab.state().url != "about:blank" {
            if tokio::time::Instant::now() > end {
                return false;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        if tab.cdp.call("", "Page.resetNavigationHistory", json!({})).await.is_err() {
            return false;
        }
        tab.change(|state| *state = TabState { url: "about:blank".into(), ..TabState::default() });
        let id = self.id;
        on_ui(&self.options.ui, move |tell| {
            BROWSERS.with_borrow_mut(|all| {
                if let Some(browser) = all.get_mut(&id) {
                    browser.is_good = true;
                }
            });
            _ = tell.send(());
        })
        .await;
        true
    }

    async fn clear(self: Arc<Self>) -> Result<(), BrowserError> {
        let _one = self.opening.lock().await;
        let id = self.id;
        let closed = on_ui(&self.options.ui, move |tell| {
            close_all(id);
            _ = tell.send(());
        });
        closed.await;
        self.wait_for_end().await;
        let folder = self.options.folders.profile();
        let gone = tokio::task::spawn_blocking(move || {
            // On a busy computer the helpers of a browser that was ended hold their files for long.
            let end = std::time::Instant::now() + 3 * LETS_GO;
            loop {
                match std::fs::remove_dir_all(&folder) {
                    Ok(()) => return true,
                    Err(why) if why.kind() == std::io::ErrorKind::NotFound => return true,
                    Err(_) if std::time::Instant::now() > end => return false,
                    // Its helpers end a little after the browser.
                    Err(_) => std::thread::sleep(AGAIN),
                }
            }
        });
        if gone.await.unwrap_or(false) { Ok(()) } else { Err(BrowserError::Failed) }
    }
}

impl WinEngine {
    pub fn new(options: Options) -> Arc<Self> {
        Arc::new(Self(Arc::new_cyclic(|me| Inner {
            id: LAST_ENGINE.fetch_add(1, SeqCst) + 1,
            options,
            opening: tokio::sync::Mutex::default(),
            gate: Mutex::default(),
            local: Mutex::default(),
            tabs: Mutex::default(),
            known: Arc::default(),
            runtime: OnceLock::new(),
            process: Mutex::default(),
            me: me.clone(),
        })))
    }

    /// The gate that runs, for tests.
    #[cfg(any(test, feature = "testing"))]
    pub fn gate(&self) -> Option<Arc<Gate>> {
        self.0.gate.lock().clone()
    }
}

impl Drop for WinEngine {
    fn drop(&mut self) {
        let id = self.0.id;
        (self.0.options.ui)(Box::new(move || close_all(id)));
    }
}

impl Engine for WinEngine {
    fn open_tab(&self, thread: &str) -> BoxFuture<'static, Result<Arc<dyn Tab>, BrowserError>> {
        self.0.clone().open(thread.into()).boxed()
    }

    fn local_pages(&self, thread: &str, ports: &[u16]) {
        self.0.local.lock().insert(thread.into(), ports.to_vec());
        if let Some(gate) = &*self.0.gate.lock() {
            gate.allow_local(thread, ports);
        }
        let (engine, thread, ports) = (self.0.id, thread.to_string(), ports.to_vec());
        (self.0.options.ui)(Box::new(move || {
            let is_of_it =
                |page: &&Rc<Page>| page.tab.thread == thread && page.tab.engine.upgrade().is_some_and(|of| of.id == engine);
            let tabs: Vec<_> = PAGES.with_borrow(|pages| pages.values().filter(is_of_it).map(|page| page.tab.clone()).collect());
            tabs.iter().for_each(|tab| tab.leave_local(&ports));
        }));
    }

    fn clear(&self) -> BoxFuture<'static, Result<(), BrowserError>> {
        self.0.clone().clear().boxed()
    }
}
