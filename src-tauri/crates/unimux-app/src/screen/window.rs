//! The windows over the displays: one for each, made hidden and in its place, shown once its page has drawn the picture, and all
//! of them gone at the end, when the window that asked has the keyboard again.

use std::sync::Arc;
use std::time::{Duration, Instant};

use tauri::webview::NewWindowResponse;
use tauri::{Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio::sync::mpsc::UnboundedReceiver;
use unimux_ipc::guard::{SCREEN_PAGE, SCREEN_PREFIX, origin_of};
use unimux_platform::screen_picture::{Place, displays};
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Dwm::{
    DWMWA_TRANSITIONS_FORCEDISABLED, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND, DwmSetWindowAttribute,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GWL_EXSTYLE, GetForegroundWindow, GetWindowLongPtrW, GetWindowThreadProcessId, HWND_TOPMOST, IsWindowVisible, SWP_NOACTIVATE,
    SWP_NOSIZE, SWP_NOZORDER, SetForegroundWindow, SetWindowLongPtrW, SetWindowPos, WS_EX_TOOLWINDOW,
};

use super::{Front, Look, Round, SCREENS, Taken, over};
use crate::context::{AppContext, app_origins};

/// How often the watch looks.
const LOOKS: Duration = Duration::from_millis(200);
/// From its first moment on the screen until a window has to have the keyboard.
const COMES_UP: Duration = Duration::from_secs(1);
/// How long the end of the windows may take before the next picture is allowed anyway.
const ENDS_IN: Duration = Duration::from_secs(5);
/// Where a run off the screen keeps them.
const OFFSCREEN_X: i32 = -6000;

fn handle(window: &WebviewWindow) -> Option<HWND> {
    window.hwnd().ok().map(|hwnd| HWND(hwnd.0))
}

/// The windows that are there now.
fn all(ctx: &AppContext) -> Vec<WebviewWindow> {
    let windows = ctx.app().map(|app| app.webview_windows()).unwrap_or_default();
    windows.into_iter().filter(|(label, _)| label.starts_with(SCREEN_PREFIX)).map(|(_, window)| window).collect()
}

/// The page stays where it is, and nothing leads out of it.
fn stays(url: &tauri::Url) -> bool {
    app_origins().iter().any(|o| o.eq_ignore_ascii_case(origin_of(url.as_str()))) && url.path() == SCREEN_PAGE
}

/// The page knows neither the state nor the settings: its language comes with its address, the theme from the browser.
fn address(language: &str) -> String {
    format!("{}?language={language}", SCREEN_PAGE.trim_start_matches('/'))
}

/// Over the display. First only there: on a display of another scale Windows makes the window another size.
fn put(ctx: &AppContext, hwnd: HWND, place: Place) {
    let x = if ctx.overrides.offscreen { OFFSCREEN_X } else { place.x };
    // SAFETY: a live window of this app.
    unsafe {
        let _ = SetWindowPos(hwnd, None, x, place.y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
        let _ = SetWindowPos(hwnd, None, x, place.y, place.width, place.height, SWP_NOZORDER | SWP_NOACTIVATE);
    }
}

/// Not on the UI thread: Tauri waits for the browser inside the call.
fn build(ctx: &Arc<AppContext>, number: usize, place: Place) -> tauri::Result<()> {
    let Some(app) = ctx.app() else { return Ok(()) };
    let label = format!("{SCREEN_PREFIX}{number}");
    let page = WebviewUrl::App(address(&crate::lifecycle::language(ctx)).into());
    let mut builder = WebviewWindowBuilder::new(app, &label, page)
        .title("unimux")
        .inner_size(800.0, 500.0)
        .resizable(false)
        .decorations(false)
        .shadow(false)
        .visible(false)
        .skip_taskbar(true)
        .maximizable(false)
        .minimizable(false)
        .always_on_top(true)
        .initialization_script(crate::windows::boot_script(ctx, &label))
        .on_navigation(stays)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .devtools(cfg!(dev_overrides))
        .zoom_hotkeys_enabled(false)
        .browser_extensions_enabled(false)
        .general_autofill_enabled(false)
        .disable_drag_drop_handler()
        .additional_browser_args(&crate::windows::browser_args(ctx.overrides.debug_port))
        .data_directory(crate::windows::webview_dir(ctx));
    if ctx.overrides.offscreen {
        builder = builder.focused(false).focusable(false);
    }
    let window = builder.build()?;
    crate::theme::dress(&window);
    crate::windows::apply_webview_settings(&window);
    crate::windows::forget_on_destroy(&window, ctx.clone());
    crate::lifecycle::webview::watch_process_failed(
        &window,
        Arc::new(move |event| {
            // Also one that only hangs. The drawing process comes back by itself.
            if !matches!(event, crate::lifecycle::webview::ProcessEvent::GraphicsExited { .. }) {
                SCREENS.gone(number);
            }
        }),
    );
    if let Some(hwnd) = handle(&window) {
        for (attribute, value) in [(DWMWA_TRANSITIONS_FORCEDISABLED, 1), (DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND.0)] {
            // SAFETY: a value of the size that is passed, for a window of this app.
            let _ = unsafe { DwmSetWindowAttribute(hwnd, attribute, (&raw const value).cast(), size_of::<i32>() as u32) };
        }
        put(ctx, hwnd, place);
    }
    Ok(())
}

/// Brings up the window of a display whose page has drawn. The one under the pointer gets the keyboard, and the first that is
/// there has it until then.
pub fn show(ctx: &Arc<AppContext>, number: usize, place: Place) {
    crate::background::on_main(ctx, move |ctx| {
        // It may have ended since.
        if !SCREENS.is_shown() {
            return;
        }
        let label = format!("{SCREEN_PREFIX}{number}");
        let Some(window) = ctx.app().and_then(|app| app.get_webview_window(&label)) else { return };
        let Some(hwnd) = handle(&window) else { return };
        put(ctx, hwnd, place);
        if ctx.overrides.offscreen {
            return crate::windows::show_offscreen(&window);
        }
        // They went to another program while the picture was made: nothing may cover that one.
        if front(ctx) == Front::Other {
            return SCREENS.tell(Taken::Cancelled);
        }
        // A palette and no window of its own to switch to; the dock and the island would take it for a film otherwise.
        // SAFETY: a live window of this app, on its thread.
        unsafe {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, GetWindowLongPtrW(hwnd, GWL_EXSTYLE) | WS_EX_TOOLWINDOW.0 as isize);
        }
        crate::windows::show_without_focus(&window);
        // SAFETY: as above.
        unsafe {
            let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), place.x, place.y, place.width, place.height, SWP_NOACTIVATE);
        }
        // The dock, the island and the small chat look for the top whenever another window comes to the front.
        crate::desk::stay_behind(all(ctx).iter().filter_map(handle).collect());
        if number == 0 || front(ctx) != Front::Picture {
            take_keys(hwnd);
        }
    });
}

/// Whether it worked is seen by the next look at [`front`].
fn take_keys(hwnd: HWND) {
    // SAFETY: a window of this app; one that is gone answers with an error.
    let _ = unsafe { SetForegroundWindow(hwnd) };
}

/// Asks for the keyboard once more, with the first window that is up.
fn ask_for_keys(ctx: &Arc<AppContext>) {
    crate::background::on_main(ctx, |ctx| {
        let mut windows = all(ctx);
        windows.sort_by_key(|window| super::number_of(window.label()));
        // SAFETY: a plain query.
        let shown = windows.iter().filter_map(handle).find(|hwnd| unsafe { IsWindowVisible(*hwnd) }.as_bool());
        if let Some(hwnd) = shown.filter(|_| SCREENS.is_shown() && front(ctx) == Front::Ours) {
            take_keys(hwnd);
        }
    });
}

/// Who has the keyboard.
fn front(ctx: &AppContext) -> Front {
    let mut process = 0;
    // SAFETY: plain queries.
    let front = unsafe {
        let front = GetForegroundWindow();
        GetWindowThreadProcessId(front, Some(&mut process));
        front
    };
    if all(ctx).iter().filter_map(handle).any(|hwnd| hwnd == front) {
        Front::Picture
    } else if front.is_invalid() || process == std::process::id() {
        Front::Ours
    } else {
        Front::Other
    }
}

/// Builds the windows, the one under the pointer first, and waits for the end.
pub async fn run(ctx: &Arc<AppContext>, caller: &str, round: Round<'static>, mut told: UnboundedReceiver<Taken>) -> Taken {
    if ctx.app().is_none() {
        return Taken::Failed;
    }
    let all_of_them = Windows { ctx: ctx.clone(), caller: caller.to_string() };
    let places = SCREENS.open.lock().as_ref().map(|open| open.places.clone()).unwrap_or_default();
    let (builds, number, before) = (ctx.clone(), round.number, places.clone());
    // Beside the wait: the first window is used while the next one is still built.
    let building = tokio::task::spawn_blocking(move || {
        for (i, place) in places.into_iter().enumerate() {
            if !SCREENS.goes_on(number) {
                return;
            }
            if let Err(why) = build(&builds, i, place) {
                builds.crash.warn(&format!("window over the screen: {why}"));
                SCREENS.gone(i);
            }
        }
    });
    let start = Instant::now();
    let (mut shown_at, mut away, mut had_keys) = (None::<Instant>, 0, false);
    let mut clock = tokio::time::interval(LOOKS);
    let taken = loop {
        tokio::select! {
            said = told.recv() => break said.unwrap_or(Taken::Failed),
            _ = clock.tick() => {
                let is_shown = SCREENS.is_shown();
                if is_shown {
                    shown_at.get_or_insert_with(Instant::now);
                }
                let has_come_up = shown_at.is_some_and(|at| at.elapsed() >= COMES_UP);
                // Off the screen nobody has the keyboard, and nothing takes it.
                let front = if ctx.overrides.offscreen { Front::Picture } else { front(ctx) };
                had_keys |= front == Front::Picture;
                if is_shown && !had_keys && front == Front::Ours {
                    ask_for_keys(ctx);
                }
                away = if has_come_up && front != Front::Picture { away + 1 } else { 0 };
                let has_caller = ctx.app().is_some_and(|app| app.get_webview_window(caller).is_some());
                let is_same = has_caller && (ctx.overrides.offscreen || is_as_before(&before));
                if let Some(taken) = over(Look { waited: start.elapsed(), is_shown, is_same, away, had_keys }) {
                    break taken;
                }
            }
        }
    };
    SCREENS.finish();
    drop(all_of_them);
    // The answer does not wait for the last window, the next picture does.
    let ctx = ctx.clone();
    tokio::spawn(async move {
        let _round = round;
        let _ = tokio::time::timeout(ENDS_IN, building).await;
        // One may have been built since.
        crate::background::on_main(&ctx, |ctx| close(ctx));
        let end = Instant::now() + ENDS_IN;
        while !all(&ctx).is_empty() && Instant::now() < end {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    });
    taken
}

/// The pointer may be on another display by now, which changes only the order.
fn is_as_before(before: &[Place]) -> bool {
    let now = displays();
    now.len() == before.len() && now.iter().all(|display| before.contains(display))
}

/// All of them go when it does.
struct Windows {
    ctx: Arc<AppContext>,
    caller: String,
}

impl Drop for Windows {
    fn drop(&mut self) {
        let caller = self.caller.clone();
        crate::background::on_main(&self.ctx, move |ctx| {
            give_back(ctx, &caller);
            close(ctx);
        });
    }
}

/// The window that asked has the keyboard again, unless the user is in another program by now. While ours are still there: this
/// app may say then who is next.
fn give_back(ctx: &AppContext, caller: &str) {
    let window = ctx.app().filter(|_| !ctx.overrides.offscreen).and_then(|app| app.get_webview_window(caller));
    let Some(hwnd) = window.as_ref().and_then(handle) else { return };
    if front(ctx) != Front::Other {
        take_keys(hwnd);
    }
}

fn close(ctx: &AppContext) {
    for window in all(ctx) {
        // Out of sight at once; the end of the browser in it may take a moment.
        crate::windows::hide(&window);
        let _ = window.destroy();
    }
    crate::desk::stay_behind(Vec::new());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_stays_and_hears_its_language() {
        let at = |text: &str| stays(&tauri::Url::parse(text).unwrap());
        assert!(at("http://tauri.localhost/desk/screen.html?language=de"));
        for other in ["http://tauri.localhost/index.html", "https://example.com/desk/screen.html", "about:blank"] {
            assert!(!at(other), "{other}");
        }
        assert_eq!(address("de"), "desk/screen.html?language=de");
    }

    #[test]
    fn the_order_of_the_displays_does_not_count() {
        let mut now = displays();
        assert!(is_as_before(&now));
        now.reverse();
        assert!(is_as_before(&now));
        now.push(Place { x: 9, y: 9, width: 9, height: 9 });
        assert!(!is_as_before(&now));
    }
}
