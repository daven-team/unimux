//! The browser as a whole: the gate, the process, the pages, and how they begin and end.

use std::cell::{Cell, RefCell};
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
use tokio::sync::mpsc;
use url::Url;
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    BytesReceivedChangedEventHandler, CreateCoreWebView2ControllerCompletedHandler, StateChangedEventHandler,
    TrySuspendCompletedHandler, take_pwstr,
};
use windows::Win32::Foundation::{HANDLE, HWND, WAIT_OBJECT_0};
use windows::Win32::System::Threading::{
    GetProcessId, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE, TerminateProcess,
    WaitForSingleObject,
};
use windows::core::{Error, HSTRING, Interface, PWSTR, Result as WinResult};

use super::peers::BrowserPeers;
use super::sessions::short;
use super::tab::WinTab;
use super::{Ui, calm, cdp, environment, host, left, lock, on_ui, popups, safe, safe_once};
use crate::cdp::Cdp;
use crate::engine::{Engine, Hold, Keys, Tab, TabEvent, TabState};
use crate::error::BrowserError;
use crate::gate::{Builder, Gate, LocalPorts, Why};
use crate::limits::{MAX_DOWNLOAD, TABS_OF_CHAT, UNASKED};
use crate::pages::local_port;
use crate::storage::Folders;

/// What the app gives.
pub struct Options {
    pub folders: Folders,
    pub ui: Ui,
    /// The window the pages lie in, asked on its thread. 0: there is none.
    pub parent: Arc<dyn Fn() -> isize + Send + Sync>,
    pub ports: Arc<dyn LocalPorts>,
    /// Whether a key that the user pressed in a page belongs to the app; then the page does not get it. Asked on the thread of the
    /// window for each such key, so it looks up what the app has now and does not wait. Never asked while the page is not the
    /// user's, nor for what [`Keys::may_write`].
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
    /// Every tab that is there or on its way.
    tabs: Mutex<HashMap<u32, Known>>,
    known: Arc<Mutex<HashSet<u32>>>,
    runtime: OnceLock<Handle>,
    /// The browser that ran last. It may still be ending.
    process: Mutex<Option<Arc<OwnedHandle>>>,
    me: Weak<Inner>,
}

struct Known {
    thread: String,
    /// Its chat was closed before the tab was there.
    is_over: bool,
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
    openings: RefCell<HashMap<u64, Opening>>,
    /// Nothing new begins to wait here.
    is_over: Cell<bool>,
}

// The browser waits for an answer to these two. It takes them away together with their page, and whoever touches one later ends
// the whole app: so they belong to the page, nobody else keeps one, and [`Page::let_go`] ends them before the page goes.

/// A file that waits for an answer.
struct Waiting {
    args: ICoreWebView2DownloadStartingEventArgs,
    deferral: ICoreWebView2Deferral,
    operation: ICoreWebView2DownloadOperation,
    is_answered: Rc<Cell<bool>>,
}

/// A window that the page opened and that waits for a page of ours.
struct Opening {
    args: ICoreWebView2NewWindowRequestedEventArgs,
    deferral: ICoreWebView2Deferral,
}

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

/// The page goes, as soon as it is certain that nothing leaves with it.
pub fn close(id: u32) {
    let Some(page) = page(id) else { return };
    page.let_go();
    let Some(has_to_wait) = page.tab.begin_to_leave() else { return };
    let Some(engine) = page.tab.engine.upgrade() else { return finish(id) };
    engine.tabs.lock().remove(&id);
    let Some(runtime) = engine.runtime.get().cloned().filter(|_| has_to_wait) else { return finish(id) };
    _ = host::place(page.window, &page.controller, None);
    page.answer_dialogs(true);
    let tab = page.tab.clone();
    runtime.spawn(async move {
        let ui = tab.ui.clone();
        // Also when that breaks.
        if !tokio::spawn(tab.leave()).await.unwrap_or(false) {
            engine.end_process();
        }
        ui(Box::new(move || finish(id)));
    });
}

/// The end of a page.
pub fn finish(id: u32) {
    if let Some(page) = PAGES.with_borrow_mut(|pages| pages.remove(&id)) {
        end(&page);
        host::destroy(page.window);
    }
}

/// Its window was destroyed with the one of the app.
pub fn lost(id: u32) {
    if let Some(page) = PAGES.with_borrow_mut(|pages| pages.remove(&id)) {
        // Nobody can wait here. Without the gate nothing leaves.
        if let Some(gate) = page.tab.engine.upgrade().and_then(|engine| engine.gate.lock().clone()) {
            gate.stop();
        }
        page.tab.refuse_waiting();
        end(&page);
    }
}

fn end(page: &Page) {
    page.let_go();
    page.give_popups(false);
    // SAFETY: the controller of a page that goes away.
    _ = unsafe { page.controller.Close() };
    page.tab.end(true);
    page.tab.emit(TabEvent::Closed);
    if let Some(engine) = page.tab.engine.upgrade() {
        engine.tabs.lock().remove(&page.tab.id);
        if let Some(other) = pages_of(engine.id, None).first() {
            // The browser forgot with this tab what no page may do.
            drop(other.refuse_rights());
        }
        end_unused(engine.id);
    }
}

/// The tabs of an engine, or of one of its chats.
fn pages_of(engine: u64, thread: Option<&str>) -> Vec<Arc<WinTab>> {
    let is_of_it = |page: &&Rc<Page>| {
        page.tab.engine.upgrade().is_none_or(|of| of.id == engine) && thread.is_none_or(|thread| page.tab.thread == thread)
    };
    PAGES.with_borrow(|pages| pages.values().filter(is_of_it).map(|page| page.tab.clone()).collect())
}

/// Without a page there is no browser.
fn end_unused(engine: u64) {
    let has_pages =
        PAGES.with_borrow(|pages| pages.values().any(|page| page.tab.engine.upgrade().is_some_and(|of| of.id == engine)));
    let gone = BROWSERS.with_borrow_mut(|all| match all.get(&engine) {
        Some(browser) if browser.begun == 0 && !has_pages => all.remove(&engine),
        _ => None,
    });
    if gone.is_some() {
        popups::forget(engine);
    }
    drop(gone);
}

fn close_all(engine: u64) {
    pages_of(engine, None).iter().for_each(|tab| close(tab.id));
    end_unused(engine);
}

type Made = Box<dyn FnOnce(WinResult<Arc<WinTab>>)>;

/// What a new page is to be: its chat, what is held in it, and the port of the page of this computer that opened it.
type Wanted = (String, Hold, Option<u16>);

/// Begins a page for the chat; `done` is called on this thread.
fn begin(inner: &Arc<Inner>, wanted: Wanted, done: Made) {
    let id = LAST_TAB.fetch_add(1, SeqCst) + 1;
    // It counts from now on, and a chat that is closed meanwhile closes it too.
    inner.tabs.lock().insert(id, Known { thread: wanted.0.clone(), is_over: false });
    let own = inner.clone();
    let done: Made = Box::new(move |made| {
        if made.is_err() {
            own.tabs.lock().remove(&id);
        }
        done(made);
    });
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
    let own = inner.clone();
    let done = Rc::new(Cell::new(Some(done)));
    let tell = done.clone();
    let handler = CreateCoreWebView2ControllerCompletedHandler::create(safe_once(Box::new(move |code, controller| {
        let made = code
            .and_then(|()| controller.ok_or_else(Error::empty))
            .and_then(|controller| dress(&own, id, &wanted, window, controller));
        if made.is_err() {
            host::destroy(window);
        }
        begun(own.id);
        if let Some(done) = tell.take() {
            done(made);
        }
        Ok(())
    })));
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
            browser.begun = browser.begun.saturating_sub(1);
        }
    });
    end_unused(engine);
}

/// Makes a tab of the controller. Whatever cannot be locked is an error: then there is no page.
fn dress(
    inner: &Arc<Inner>,
    id: u32,
    (thread, hold, born_of): &Wanted,
    window: HWND,
    controller: ICoreWebView2Controller,
) -> WinResult<Arc<WinTab>> {
    let (to, from) = mpsc::unbounded_channel();
    let of = (thread.as_str(), *hold, *born_of);
    let tab = WinTab::new(id, of, &inner.options.ui, inner.me.clone(), inner.held(), to.clone());
    let made = (|| {
        if inner.tabs.lock().get(&id).is_none_or(|known| known.is_over) {
            return Err(Error::empty());
        }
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
    let (downloads, openings) = Default::default();
    let page = Page { tab: tab.clone(), window, controller, core, downloads, openings, is_over: Cell::new(false) };
    PAGES.with_borrow_mut(|pages| pages.insert(id, Rc::new(page)));
    Ok(tab)
}

/// The page of `tab` wants a new window: a tab of the same chat under the same rules, dressed before anything opens in it.
pub fn open_from(tab: &Arc<WinTab>, args: ICoreWebView2NewWindowRequestedEventArgs) {
    let (Some(inner), Some(page)) = (tab.engine.upgrade(), page(tab.id)) else { return };
    // Here too, because a page asks faster than anybody else can count.
    if page.is_over.get() || inner.count(&tab.thread) >= TABS_OF_CHAT {
        return;
    }
    // SAFETY: arguments of the event that runs.
    let Ok(deferral) = (unsafe { args.GetDeferral() }) else { return };
    let number = LAST_OPENING.with(|last| last.replace(last.get() + 1));
    page.openings.borrow_mut().insert(number, Opening { args, deferral });
    drop(page);
    let (opener, hold) = (tab.clone(), tab.sessions.lock().hold);
    let state = tab.state();
    let born_of = local_port(&state.url).or(tab.born_of.filter(|_| state.url.starts_with("about:")));
    let own = inner.clone();
    begin(
        &inner,
        (tab.thread.clone(), hold, born_of),
        Box::new(move |made| {
            let (Ok(new), Some(runtime)) = (made, own.runtime.get()) else { return finish_opening(opener.id, number) };
            let ui = own.options.ui.clone();
            runtime.spawn(async move {
                let is_good = new.prepare().await.is_ok();
                let (id, from, own_new) = (new.id, opener.id, new.clone());
                let given = on_ui(&ui, move |tell| {
                    let both = PAGES.with_borrow(|pages| pages.get(&id).cloned().zip(pages.get(&from).cloned()));
                    let is_given = is_good && both.is_some_and(|(new, opener)| opener.give(number, &new));
                    // The page has another beginning now, and forgot some of it. In the same turn: nothing in it asks sooner.
                    _ = tell.send(is_given.then(|| own_new.prepare()));
                });
                let is_good = match given.await.flatten() {
                    Some(prepared) => prepared.await.is_ok(),
                    None => false,
                };
                ui(Box::new(move || {
                    finish_opening(from, number);
                    // Without its opener nobody would hear of it.
                    if is_good && PAGES.with_borrow(|pages| pages.get(&from).is_some_and(|page| !page.is_over.get())) {
                        opener.emit(TabEvent::Opened(new));
                    } else {
                        close(id);
                    }
                }));
            });
        }),
    );
}

/// The page that opened a window goes on, with or without it.
fn finish_opening(opener: u32, number: u64) {
    let opening = page(opener).and_then(|page| page.openings.borrow_mut().remove(&number));
    if let Some(Opening { deferral, .. }) = opening {
        // SAFETY: its page is there.
        _ = unsafe { deferral.Complete() };
    }
}

thread_local! {
    static LAST_OPENING: Cell<u64> = const { Cell::new(0) };
}

impl Page {
    /// Everything that the browser waits for here has its answer: no. From now on nothing waits.
    pub fn let_go(&self) {
        self.is_over.set(true);
        for (_, Opening { deferral, .. }) in self.openings.take() {
            // SAFETY: its page is there.
            _ = unsafe { deferral.Complete() };
        }
        for (_, Waiting { args, deferral, .. }) in self.downloads.take() {
            // SAFETY: as above.
            _ = unsafe { args.SetCancel(true).and_then(|()| deferral.Complete()) };
        }
    }

    /// `new` becomes the window that this page asked for.
    fn give(&self, number: u64, new: &Page) -> bool {
        let openings = self.openings.borrow();
        let Some(opening) = openings.get(&number).filter(|_| !self.is_over.get() && !new.is_over.get()) else { return false };
        // SAFETY: both pages are there, on their thread, and the arguments are kept by their deferral.
        unsafe { opening.args.SetNewWindow(&new.core) }.is_ok()
    }

    /// Whether lists and the like may open beside the page.
    pub fn give_popups(&self, to_user: bool) {
        if let Some(engine) = self.tab.engine.upgrade() {
            popups::give(engine.id, self.window, to_user);
        }
    }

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
                self.core
                    .cast::<ICoreWebView2_3>()?
                    .TrySuspend(&TrySuspendCompletedHandler::create(safe_once(Box::new(|_, _| Ok(())))))
            })()
        };
    }

    /// One file at a time waits; a page that wants to give more is refused. It stands still until there is an answer.
    pub fn download(&self, args: ICoreWebView2DownloadStartingEventArgs) -> WinResult<()> {
        // SAFETY: arguments of the event that runs, and texts that are ours to free.
        unsafe {
            if self.is_over.get() || !self.downloads.borrow().is_empty() {
                return args.SetCancel(true);
            }
            let operation = args.DownloadOperation()?;
            let (mut url, mut path, mut size) = (PWSTR::null(), PWSTR::null(), -1);
            operation.Uri(&mut url)?;
            args.ResultFilePath(&mut path)?;
            operation.TotalBytesToReceive(&mut size)?;
            let (url, path) = (take_pwstr(url), take_pwstr(path));
            let is_answered = Rc::new(Cell::new(false));
            let id = lock::LAST_DOWNLOAD.with(|last| {
                last.set(last.get() + 1);
                last.get()
            });
            // From its first byte on: what the server says of the size may be wrong.
            let (own, knows, mut token) = (self.tab.clone(), is_answered.clone(), 0);
            operation.add_BytesReceivedChanged(
                &BytesReceivedChangedEventHandler::create(safe(Box::new(move |operation, _| {
                    let Some(operation) = operation else { return Ok(()) };
                    let mut read = 0;
                    operation.BytesReceived(&mut read)?;
                    let limit = if knows.get() { MAX_DOWNLOAD } else { UNASKED };
                    if u64::try_from(read).is_ok_and(|read| read <= limit) {
                        return Ok(());
                    }
                    operation.Cancel()?;
                    if !knows.get() {
                        own.answer_download(id, None);
                    }
                    Ok(())
                }))),
                &mut token,
            )?;
            // One that is there already cannot be stopped, and needs nothing more.
            _ = operation.Pause();
            let deferral = args.GetDeferral()?;
            self.downloads.borrow_mut().insert(id, Waiting { args, deferral, operation, is_answered });
            // The browser says 0 when it does not know.
            let size = u64::try_from(size).ok().filter(|size| *size > 0);
            self.tab.emit(TabEvent::Download { id, url: short(&url), file: file_name(&path), size });
            let tab = self.tab.clone();
            if let Some(engine) = tab.engine.upgrade()
                && let Some(runtime) = engine.runtime.get().cloned()
            {
                runtime.spawn(async move {
                    engine.note_left().await;
                    drop(engine);
                    tokio::time::sleep(tab.held).await;
                    tab.answer_download(id, None);
                });
            }
        }
        Ok(())
    }

    pub fn answer_download(&self, id: u64, to: Option<PathBuf>) {
        let Some(waiting) = self.downloads.borrow_mut().remove(&id) else { return };
        // SAFETY: arguments that were kept by their deferral, of a page that is there.
        unsafe {
            let begun = to.ok_or_else(Error::empty).and_then(|to| self.begin_download(id, &waiting, &to));
            waiting.is_answered.set(begun.is_ok());
            if begun.is_err() {
                _ = waiting.args.SetCancel(true);
                self.tab.emit(TabEvent::Downloaded { id, is_there: false });
            }
            _ = waiting.deferral.Complete();
            if begun.is_ok() {
                _ = waiting.operation.Resume();
            }
        }
    }

    unsafe fn begin_download(&self, id: u64, waiting: &Waiting, to: &std::path::Path) -> WinResult<()> {
        // Never over a file that is there, and never to a place that depends on where the app was started.
        let is_free =
            to.is_absolute() && !to.exists() && to.parent().is_some_and(|folder| std::fs::create_dir_all(folder).is_ok());
        unsafe {
            let mut size = -1;
            waiting.operation.TotalBytesToReceive(&mut size)?;
            if !is_free || u64::try_from(size).is_ok_and(|size| size > MAX_DOWNLOAD) {
                return Err(Error::empty());
            }
            let (own, mut token) = (self.tab.clone(), 0);
            waiting.operation.add_StateChanged(
                &StateChangedEventHandler::create(safe(Box::new(move |operation, _| {
                    let Some(operation) = operation else { return Ok(()) };
                    let mut state = COREWEBVIEW2_DOWNLOAD_STATE::default();
                    operation.State(&mut state)?;
                    if state != COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS {
                        own.emit(TabEvent::Downloaded { id, is_there: state == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED });
                    }
                    Ok(())
                }))),
                &mut token,
            )?;
            waiting.args.SetResultFilePath(&HSTRING::from(to))
        }
    }
}

/// The name of a file as the page wants it, with its end in sight: many spaces would push it out of every line.
fn file_name(path: &str) -> String {
    let name = path.rsplit(['\\', '/']).next().unwrap_or_default();
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    // A space before the point stays one way to hide what comes behind it.
    match name.rsplit_once('.') {
        Some((stem, end)) => format!("{}.{}", stem.trim_end(), end.trim_start()),
        None => name,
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
            OwnedHandle::from_raw_handle(
                OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE | PROCESS_TERMINATE, false, id)?.0,
            )
        };
        *self.process.lock() = Some(Arc::new(process));
        popups::watch(self.id, id);
        Ok(())
    }

    /// The file that just began is ours: when the browser breaks, it is to go too.
    async fn note_left(&self) {
        let Some(process) = self.process.lock().clone() else { return };
        let folder = self.options.folders.profile();
        let note = move || {
            // SAFETY: a live handle of the browser that this engine began.
            let id = unsafe { GetProcessId(HANDLE(process.as_raw_handle())) };
            left::note(&folder, &std::env::temp_dir(), id);
        };
        _ = tokio::task::spawn_blocking(note).await;
    }

    /// The last way to keep what waits from leaving: a browser that ended sends nothing.
    fn end_process(&self) {
        if let Some(process) = self.process.lock().clone() {
            // SAFETY: a live handle of the browser that this engine began.
            _ = unsafe { TerminateProcess(HANDLE(process.as_raw_handle()), 0) };
        }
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
        self.tabs.lock().values().filter(|known| known.thread == thread).count()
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
                begin(&own, (thread, Hold::default(), None), done);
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
        if !is_writable || environment::prefer(&folder).is_err() {
            return Err(BrowserError::Failed);
        }
        #[cfg(any(test, feature = "testing"))]
        let flags = match self.options.testing.is_open {
            true => self.options.testing.flags.clone(),
            false => environment::flags(gate.port(), &self.options.testing.flags),
        };
        #[cfg(not(any(test, feature = "testing")))]
        let flags = environment::flags(gate.port(), "");
        let from = folder.clone();
        _ = tokio::task::spawn_blocking(move || left::clean(&from, &std::env::temp_dir())).await;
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
        let end = tokio::time::Instant::now() + LETS_GO;
        let is_empty = || on_ui(&self.options.ui, move |tell| _ = tell.send(pages_of(id, None).is_empty()));
        while !is_empty().await.unwrap_or(true) && tokio::time::Instant::now() < end {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        self.wait_for_end().await;
        let folder = self.options.folders.profile();
        let gone = tokio::task::spawn_blocking(move || {
            left::clean(&folder, &std::env::temp_dir());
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
    pub fn new(mut options: Options) -> Arc<Self> {
        // Whatever is done on the thread of the window is called by Windows.
        let ui = options.ui.clone();
        options.ui = Arc::new(move |work| ui(Box::new(move || _ = calm(work))));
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
            pages_of(engine, Some(&thread)).iter().for_each(|tab| tab.leave_local(&ports));
        }));
    }

    fn close_chat(&self, thread: &str) {
        for known in self.0.tabs.lock().values_mut().filter(|known| known.thread == thread) {
            known.is_over = true;
        }
        self.0.local.lock().remove(thread);
        if let Some(gate) = &*self.0.gate.lock() {
            gate.allow_local(thread, &[]);
        }
        let (engine, thread) = (self.0.id, thread.to_string());
        (self.0.options.ui)(Box::new(move || pages_of(engine, Some(&thread)).iter().for_each(|tab| close(tab.id))));
    }

    fn clear(&self) -> BoxFuture<'static, Result<(), BrowserError>> {
        self.0.clone().clear().boxed()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_shows_what_the_file_is() {
        for (path, name) in [
            (r"C:\a\invoice.pdf          .exe", "invoice.pdf.exe"),
            ("in\u{a0}\u{2003}\u{3000}voice.pdf\u{3000}\u{3000}. exe", "in voice.pdf.exe"),
            ("C:/a/plain", "plain"),
        ] {
            assert_eq!(file_name(path), name);
        }
    }
}
