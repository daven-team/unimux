//! The update window inside the app process (port of src/main/gateWindow.ts): the startup check's window and the window of
//! the status bar button. It reuses the page of the update window (`resources/update-splash`, the `window.updateSplash`
//! contract); the update window process takes over when the installer starts (U2).
//!
//! The user's update rules (PLAN.md): never always-on-top; it never pushes a full-screen app aside (shown without taking the
//! focus while one is in front); an unattended run (MC_OFFSCREEN) keeps it off screen and never focused.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use parking_lot::Mutex;
use serde_json::{Value, json};
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Emitter, EventTarget, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

use unimux_core::i18n::translate;
use unimux_update::gate::{GateHandle, GateView};

use crate::context::AppContext;

pub const LABEL: &str = "update-gate";
const EVENT: &str = "update-splash:state";

/// `GateTexts` of gateWindow.ts, translated.
#[derive(Debug, Clone)]
pub struct GateTexts {
    language: String,
    checking: String,
    downloading: String,
    hint: String,
    preparing: String,
    failed: String,
    close: String,
    ask_message: String,
    ask_hint: String,
    install: String,
    later: String,
    checking_line: String,
    downloading_line: String,
    slow: String,
    failed_line: String,
}

impl GateTexts {
    /// `gateTexts(failed)` of index.ts; `failed` is the Polish key of the failure line.
    pub fn new(language: &str, failed: &str) -> Self {
        let t = |key: &str| translate(language, key, &[]);
        Self {
            language: language.to_string(),
            checking: t("Sprawdzanie aktualizacji…"),
            downloading: t("Pobieranie aktualizacji…"),
            hint: t("Nie wyłączaj komputera. unimux uruchomi się automatycznie."),
            preparing: t("Przygotowanie aktualizacji…"),
            failed: t(failed),
            close: t("Zamknij"),
            ask_message: t("Zainstalować ją teraz?"),
            ask_hint: t("„Później” uruchamia obecną wersję. Zainstalujesz ją przyciskiem na górnym pasku."),
            install: t("Zainstaluj teraz"),
            later: t("Później"),
            checking_line: t("Zajmie to tylko chwilę."),
            downloading_line: t("Nowe części już do nas jadą."),
            slow: t("Łącze zwolniło. Czekamy na resztę."),
            failed_line: t("Możesz spróbować ponownie przyciskiem na górnym pasku."),
        }
    }

    fn updating(&self, version: &str) -> String {
        translate(&self.language, "Aktualizacja do wersji {version}", &[("version", version)])
    }

    fn available(&self, version: &str) -> String {
        translate(&self.language, "Dostępna nowa wersja {version}", &[("version", version)])
    }
}

/// `gateState`: what the update window shows for a gate view (the `SplashState` of the page).
pub fn gate_state(view: &GateView, texts: &GateTexts, current: &str) -> Value {
    let versions = |next: &str| format!("{current} → {next}");
    match view {
        GateView::Checking => json!({
            "stage": "checking", "percent": 0, "message": "", "title": texts.checking, "versions": current, "hint": texts.checking_line,
            "closable": true,
        }),
        GateView::Ask { version } => json!({
            "stage": "ask", "percent": 0, "message": texts.ask_message, "title": texts.available(version),
            "versions": versions(version), "hint": texts.ask_hint, "closable": true, "primary": texts.install,
            "secondary": texts.later,
        }),
        GateView::Downloading { version, percent } => json!({
            "stage": "downloading", "percent": percent, "message": texts.downloading, "title": texts.updating(version),
            "versions": versions(version), "hint": texts.downloading_line, "slow": texts.slow, "closable": true,
        }),
        // From here the installer is being started and the window cannot be cancelled any more.
        GateView::Installing { version } => json!({
            "stage": "downloading", "percent": 100, "message": texts.preparing, "title": texts.updating(version),
            "versions": versions(version), "hint": texts.hint, "closable": false,
        }),
        GateView::Failed { version } => json!({
            "stage": "failed", "percent": 0, "message": texts.failed, "title": texts.updating(version),
            "versions": versions(version), "hint": texts.failed_line, "closable": false,
        }),
    }
}

/// What a [`GateWindow::show`] has to do.
#[derive(Debug, PartialEq, Eq)]
enum Show {
    /// There is no window: build one.
    Create,
    /// It is there, unseen, with its page: bring it up.
    Reveal,
    /// It is there or being built; its page shows itself.
    Update,
}

/// Where the window stands. It may be built before anybody needs it, so three sides meet here: the flow that shows and hides
/// it, the thread that builds it ahead and the page that loads.
#[derive(Default)]
struct Stand {
    /// It exists or is being built.
    created: AtomicBool,
    loaded: AtomicBool,
    /// Its page must not bring it up.
    hidden: AtomicBool,
    /// The flow showed something: somebody may wait for this window.
    asked: AtomicBool,
    /// The flow is through with it.
    done: AtomicBool,
    /// True while `dispose()` destroys the window itself, so its Destroyed event is not mistaken for a crash.
    closing: AtomicBool,
}

impl Stand {
    /// Whether the caller is the one that builds the window.
    fn claim(&self) -> bool {
        !self.created.swap(true, Ordering::SeqCst)
    }

    fn show(&self) -> Show {
        self.done.store(false, Ordering::SeqCst);
        self.asked.store(true, Ordering::SeqCst);
        let was_hidden = self.hidden.swap(false, Ordering::SeqCst);
        if self.claim() {
            Show::Create
        } else if was_hidden && self.loaded.load(Ordering::SeqCst) {
            Show::Reveal
        } else {
            Show::Update
        }
    }

    fn hide(&self) {
        self.hidden.store(true, Ordering::SeqCst);
        self.done.store(true, Ordering::SeqCst);
    }

    /// The page is there; whether it brings the window up.
    fn page_loaded(&self) -> bool {
        self.loaded.store(true, Ordering::SeqCst);
        !self.hidden.load(Ordering::SeqCst)
    }

    /// There is no window (any more).
    fn gone(&self) {
        self.created.store(false, Ordering::SeqCst);
        self.loaded.store(false, Ordering::SeqCst);
    }

    /// Whether somebody waits for a window right now.
    fn is_awaited(&self) -> bool {
        self.asked.load(Ordering::SeqCst) && !self.done.load(Ordering::SeqCst)
    }

    /// The window was destroyed; whether that ends the check: nobody could answer the prompt. One that was built ahead and
    /// never shown is only built again when it is needed.
    fn destroyed(&self) -> bool {
        self.gone();
        self.asked.load(Ordering::SeqCst) && !self.closing.load(Ordering::SeqCst)
    }
}

/// How long [`GateWindow::prepare`] waits for the WebView2 folder of the last unimux, as the main window does.
const FOLDER_WAIT: Duration = Duration::from_secs(10);

/// One gate window (created ahead by `prepare` or on the first `show`, destroyed by `dispose`).
pub struct GateWindow {
    app: AppHandle,
    ctx: Arc<AppContext>,
    texts: GateTexts,
    current: String,
    handle: Arc<GateHandle>,
    latest: Mutex<Option<Value>>,
    stand: Stand,
    me: std::sync::Weak<GateWindow>,
}

impl GateWindow {
    pub fn new(ctx: &Arc<AppContext>, app: AppHandle, texts: GateTexts, handle: Arc<GateHandle>) -> Arc<Self> {
        Arc::new_cyclic(|me| Self {
            app,
            ctx: ctx.clone(),
            texts,
            current: unimux_core::VERSION.to_string(),
            handle,
            latest: Mutex::new(None),
            stand: Stand::default(),
            me: me.clone(),
        })
    }

    fn window(&self) -> Option<WebviewWindow> {
        self.app.get_webview_window(LABEL)
    }

    fn closable(&self) -> bool {
        self.latest.lock().as_ref().and_then(|s| s.get("closable")).and_then(Value::as_bool).unwrap_or(false)
    }

    fn push(&self) {
        if !self.stand.loaded.load(Ordering::SeqCst) {
            return;
        }
        if let Some(state) = self.latest.lock().clone() {
            let _ = self.app.emit_to(EventTarget::webview_window(LABEL), EVENT, state);
        }
    }

    /// Builds the window now and keeps it unseen until the flow shows it, while the check waits for the network. The first
    /// webview of the process starts the WebView2 browser, which takes most of the time the main window needs; the main window
    /// finds it running then. Nothing waits for this, and when it fails the start goes on as without it.
    pub fn prepare(self: &Arc<Self>) {
        // Before the flow begins, so a `show` that comes first is not undone.
        self.stand.hidden.store(true, Ordering::SeqCst);
        *self.latest.lock() = Some(gate_state(&GateView::Checking, &self.texts, &self.current));
        let me = self.clone();
        // A thread of its own: the build waits for the event loop, and maybe for the folder of the last unimux.
        let _ = std::thread::Builder::new().name("update-window-ahead".into()).spawn(move || me.build_ahead());
    }

    fn build_ahead(self: &Arc<Self>) {
        if !self.stand.claim() {
            return;
        }
        let built = crate::windows::while_folder_is_busy(FOLDER_WAIT, || {
            // The check is over: the main window comes and needs no other one.
            if self.stand.done.load(Ordering::SeqCst) { Ok(false) } else { create(self).map(|()| true) }
        });
        match built {
            Ok(true) => return,
            Ok(false) => {}
            Err(e) => self.ctx.crash.warn(&format!("update window ahead of time: {e}")),
        }
        self.stand.gone();
        // The flow asked for it meanwhile and counted on this one.
        if self.stand.is_awaited() && self.stand.claim() {
            self.build(self);
        }
    }

    pub fn show(&self, view: &GateView) {
        *self.latest.lock() = Some(gate_state(view, &self.texts, &self.current));
        match self.stand.show() {
            Show::Create => {
                if let Some(me) = self.me.upgrade() {
                    self.build(&me);
                }
            }
            Show::Reveal => {
                self.push();
                if let Some(window) = self.window() {
                    reveal(self, &window);
                }
            }
            Show::Update => self.push(),
        }
    }

    /// The window the flow waits for.
    fn build(&self, me: &Arc<Self>) {
        if let Err(e) = create(me) {
            self.ctx.crash.warn(&format!("update window: {e}"));
            self.stand.gone();
            // A window that cannot be created must never leave the app waiting for an answer nobody can give.
            self.handle.cancel();
        }
    }

    /// Takes the window off the screen. It is destroyed only by [`GateWindow::dispose`], once the main window exists: closing
    /// the last webview of the process lets the WebView2 browser process shut down, and a main window created while it does
    /// never got its page (seen in the U1 harness). Electron kept its browser process; this keeps it too.
    pub fn hide(&self) {
        self.stand.hide();
        if let Some(window) = self.window() {
            crate::windows::hide(&window);
        }
    }

    /// Destroys the window (after the main window was created, or when the process ends anyway).
    pub fn dispose(&self) {
        self.stand.closing.store(true, Ordering::SeqCst);
        if let Some(window) = self.window() {
            let _ = window.destroy();
        }
        self.stand.closing.store(false, Ordering::SeqCst);
        self.stand.gone();
    }

    /// `update-splash:init`.
    pub fn init_info(&self) -> Value {
        let latest = self.latest.lock().clone();
        let field = |key: &str| latest.as_ref().and_then(|s| s.get(key)).cloned().unwrap_or(json!(""));
        json!({
            "title": field("title"), "hint": field("hint"), "fromVersion": self.current, "version": "",
            "state": latest, "open": "", "close": self.texts.close,
        })
    }

    /// The user closed the window (X, Escape, Alt+F4); the gate decides whether that is still allowed.
    pub fn request_close(&self) {
        if self.closable() {
            self.handle.cancel();
        }
    }

    /// "Install now" of the 'ask' prompt; ignored at any other stage.
    pub fn request_install(&self) {
        let ask = self.latest.lock().as_ref().and_then(|s| s.get("stage")).and_then(Value::as_str) == Some("ask");
        if ask {
            self.handle.install();
        }
    }
}

/// Whether a full-screen app (a game, a presentation) is in front: the window then appears without taking the focus.
fn full_screen_app_in_front() -> bool {
    #[cfg(windows)]
    {
        use windows::Win32::UI::Shell::{
            QUNS_BUSY, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN, SHQueryUserNotificationState,
        };
        // SAFETY: a plain query without arguments to keep.
        match unsafe { SHQueryUserNotificationState() } {
            Ok(state) => matches!(state, QUNS_BUSY | QUNS_RUNNING_D3D_FULL_SCREEN | QUNS_PRESENTATION_MODE),
            Err(_) => false,
        }
    }
    #[cfg(not(windows))]
    {
        false
    }
}

fn reveal(gate: &GateWindow, window: &WebviewWindow) {
    if gate.ctx.overrides.offscreen {
        crate::windows::show_offscreen(window);
    } else if full_screen_app_in_front() {
        crate::windows::show_without_focus(window);
    } else {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn create(gate: &Arc<GateWindow>) -> tauri::Result<()> {
    let page = gate.clone();
    let mut builder = WebviewWindowBuilder::new(&gate.app, LABEL, WebviewUrl::App("update-splash/index.html".into()))
        .title("unimux")
        .inner_size(crate::update_window::SIZE.0, crate::update_window::SIZE.1)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        // A normal window that others may cover (PLAN.md U2 / U1).
        .always_on_top(false)
        .focused(false)
        .visible(false)
        .initialization_script(crate::update_window::BRIDGE)
        .on_navigation(|url| {
            let origin = unimux_ipc::guard::origin_of(url.as_str());
            crate::context::app_origins().iter().any(|o| o.eq_ignore_ascii_case(origin))
        })
        .on_page_load(move |window, payload| {
            if payload.event() == PageLoadEvent::Finished {
                let is_wanted = page.stand.page_loaded();
                page.push();
                if is_wanted && window.is_visible().ok() != Some(true) {
                    reveal(&page, &window);
                }
            }
        })
        .devtools(cfg!(dev_overrides))
        .zoom_hotkeys_enabled(false)
        .browser_extensions_enabled(false)
        // No WebView2 "Suggestions" popups over the app's own inputs (and no form data it would store for them).
        .general_autofill_enabled(false);
    // The app's WebView2 folder and browser arguments: every webview of this process must use the same ones (0x8007139F).
    #[cfg(windows)]
    {
        builder = builder
            .additional_browser_args(&crate::windows::browser_args(gate.ctx.overrides.debug_port))
            .data_directory(crate::windows::webview_dir(&gate.ctx));
    }
    if gate.ctx.overrides.offscreen {
        builder = builder.position(-6000.0, 0.0).skip_taskbar(true).focusable(false);
    } else {
        builder = builder.center();
    }
    let window = builder.build()?;
    crate::theme::dress(&window);
    let events = gate.clone();
    window.on_window_event(move |event| match event {
        // X, Escape and Alt+F4 while the gate may still be cancelled: the gate decides (the window stays until it hides it).
        WindowEvent::CloseRequested { api, .. } => {
            if events.closable() {
                api.prevent_close();
                events.request_close();
            }
        }
        // Gone without `hide()` (crashed or destroyed): nobody could answer the prompt, so start the current version.
        WindowEvent::Destroyed => {
            let ends_the_check = events.stand.destroyed();
            if ends_the_check {
                events.handle.cancel();
            }
        }
        _ => {}
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A window that was built ahead, as `prepare` leaves it.
    fn ahead() -> Stand {
        let stand = Stand::default();
        stand.hidden.store(true, Ordering::SeqCst);
        assert!(stand.claim());
        stand
    }

    #[test]
    fn a_window_built_ahead_stays_unseen_until_the_flow_shows_it() {
        let stand = ahead();
        assert!(!stand.page_loaded(), "nobody asked for it yet");
        assert_eq!(stand.show(), Show::Reveal);
        assert_eq!(stand.show(), Show::Update, "it is on the screen");
        stand.hide();
        assert_eq!(stand.show(), Show::Reveal, "a failure after the hand-over");
    }

    #[test]
    fn a_window_asked_for_while_it_loads_comes_up_with_its_page() {
        let stand = ahead();
        assert_eq!(stand.show(), Show::Update, "no second window");
        assert!(stand.page_loaded());
        // The check ended first: the page finds nobody.
        let stand = ahead();
        stand.show();
        stand.hide();
        assert!(!stand.page_loaded());
    }

    #[test]
    fn without_a_window_ahead_the_first_show_builds_one() {
        let stand = Stand::default();
        assert_eq!(stand.show(), Show::Create);
        assert!(!stand.claim(), "the thread that comes late builds no second one");
        assert!(stand.page_loaded());
    }

    #[test]
    fn a_window_ahead_that_fails_or_dies_does_not_end_the_check() {
        let stand = ahead();
        stand.page_loaded();
        assert!(!stand.destroyed(), "nobody waited for it");
        assert_eq!(stand.show(), Show::Create, "it is built again when it is needed");
        assert!(stand.destroyed(), "a prompt that nobody can answer any more");
        stand.closing.store(true, Ordering::SeqCst);
        assert!(!stand.destroyed(), "unimux took it down itself");
    }

    #[test]
    fn a_failed_window_ahead_is_built_again_only_for_a_flow_that_waits() {
        let stand = ahead();
        stand.gone();
        assert!(!stand.is_awaited());
        let stand = ahead();
        assert_eq!(stand.show(), Show::Update, "it counts on the one being built");
        stand.gone();
        assert!(stand.is_awaited() && stand.claim());
        stand.hide();
        assert!(!stand.is_awaited(), "the main window comes, no other one is needed");
    }

    /// The order is the point: the window is built beside the check, and before the flow can show or hide it.
    #[test]
    fn the_startup_check_has_its_window_built_ahead() {
        let source = include_str!("update.rs");
        let gate = &source[source.find("pub fn startup_gate(").unwrap()..];
        let at = |what: &str| gate.find(what).unwrap_or_else(|| panic!("{what}"));
        assert!(at("window.prepare()") < at("gate::run_startup_gate("));
    }

    #[test]
    fn gate_states_match_gate_window_ts() {
        let texts = GateTexts::new("pl", "Aktualizacja nie powiodła się");
        let ask = gate_state(&GateView::Ask { version: "1.2.1".into() }, &texts, "1.2.0");
        assert_eq!(
            ask,
            json!({"stage": "ask", "percent": 0, "message": "Zainstalować ją teraz?", "title": "Dostępna nowa wersja 1.2.1",
                "versions": "1.2.0 → 1.2.1", "hint": "„Później” uruchamia obecną wersję. Zainstalujesz ją przyciskiem na górnym pasku.",
                "closable": true, "primary": "Zainstaluj teraz", "secondary": "Później"})
        );
        let checking = gate_state(&GateView::Checking, &texts, "1.2.0");
        assert_eq!(checking["versions"], "1.2.0");
        assert_eq!(checking["title"], "Sprawdzanie aktualizacji…");
        let installing = gate_state(&GateView::Installing { version: "1.2.1".into() }, &texts, "1.2.0");
        assert_eq!((installing["stage"].as_str(), installing["closable"].as_bool()), (Some("downloading"), Some(false)));
        assert_eq!(installing["message"], "Przygotowanie aktualizacji…");
        let failed = gate_state(&GateView::Failed { version: "1.2.1".into() }, &texts, "1.2.0");
        assert_eq!(
            (failed["stage"].as_str(), failed["message"].as_str()),
            (Some("failed"), Some("Aktualizacja nie powiodła się"))
        );
        let en = GateTexts::new("en", "Aktualizacja nie powiodła się");
        let downloading = gate_state(&GateView::Downloading { version: "1.2.1".into(), percent: 42.0 }, &en, "1.2.0");
        assert_eq!(downloading["percent"], 42.0);
        assert_ne!(downloading["title"], "Aktualizacja do wersji 1.2.1");
        // The page says the second one when the download stands still; the installer that is being started is no download.
        assert_eq!(downloading["hint"], "The new parts are on their way.");
        assert_eq!(downloading["slow"], "The connection has slowed down. Waiting for the rest.");
        assert_eq!(installing["slow"], Value::Null);
        assert_eq!(failed["hint"], "Możesz spróbować ponownie przyciskiem na górnym pasku.");
    }
}
