//! The theme (`settings.appearance.theme`). Tauri is told which one the user wants, before the first window and on every change;
//! every page of the app follows by itself, because `prefers-color-scheme` is then the choice of the user: it belongs to the
//! browser profile, which the dock and the island share with the main window. What is left for this module are the parts that are
//! no page: the background of the windows, and the menus of the system.

use std::sync::Arc;

use serde_json::Value;
use tauri::window::Color;
use tauri::{AppHandle, Theme, WebviewWindow, WindowEvent};

use crate::context::AppContext;

/// What the user chose, as it is saved: `"system"`, `"light"` or `"dark"`.
pub fn saved(state: &Value) -> Option<&str> {
    state.pointer("/settings/appearance/theme")?.as_str()
}

/// The same as Tauri takes it: `None` is the theme of the system.
pub fn wanted(choice: Option<&str>) -> Option<Theme> {
    match choice {
        Some("light") => Some(Theme::Light),
        Some("dark") => Some(Theme::Dark),
        _ => None,
    }
}

/// The background of a window: the colour of the page at its edge.
fn background(theme: Theme) -> Color {
    use unimux_core::theme::{WINDOW_BG_DARK, WINDOW_BG_LIGHT};
    let (r, g, b, a) = if theme == Theme::Light { WINDOW_BG_LIGHT } else { WINDOW_BG_DARK };
    Color(r, g, b, a)
}

fn paint(window: &WebviewWindow) {
    let _ = window.set_background_color(Some(background(window.theme().unwrap_or(Theme::Dark))));
}

/// For every window right after it was built, while it is hidden: only then is it known which theme the system has. The window
/// follows from there on, also while nobody sees it.
pub fn dress(window: &WebviewWindow) {
    paint(window);
    let painted = window.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::ThemeChanged(theme) = event {
            let _ = painted.set_background_color(Some(background(*theme)));
        }
    });
}

/// Before the first window.
pub fn start(app: &AppHandle, ctx: &Arc<AppContext>) {
    apply(app, wanted(saved(&ctx.state.get())));
    let weak = Arc::downgrade(ctx);
    ctx.state.on_change(move |change| {
        if wanted(saved(change.previous)) == wanted(saved(&change.snapshot.state)) {
            return;
        }
        if let Some(ctx) = weak.upgrade() {
            // What is saved when its turn comes: of two quick changes the last one stays.
            crate::background::on_main(&ctx, |ctx| {
                if let Some(app) = ctx.app() {
                    apply(app, wanted(saved(&ctx.state.get())));
                }
            });
        }
    });
}

/// On the main thread.
pub fn apply(app: &AppHandle, theme: Option<Theme>) {
    #[cfg(windows)]
    menus::follow(theme);
    app.set_theme(theme);
    // macOS tells a window only when the system changes.
    #[cfg(target_os = "macos")]
    for window in tauri::Manager::webview_windows(app).values() {
        paint(window);
    }
}

/// Check build: every window as it is behind its page (scripts/verify-theme.mjs): the theme it has, and the colour the browser shows
/// where the page has drawn nothing yet.
#[cfg(all(windows, feature = "test-bridge"))]
pub async fn probe(app: &AppHandle) -> Value {
    use webview2_com::Microsoft::Web::WebView2::Win32::{COREWEBVIEW2_COLOR, ICoreWebView2Controller2};
    use windows::core::Interface;
    let mut all = serde_json::Map::new();
    for (label, window) in tauri::Manager::webview_windows(app) {
        let (tell, told) = tokio::sync::oneshot::channel();
        let _ = window.with_webview(move |webview| {
            let mut color = COREWEBVIEW2_COLOR::default();
            // SAFETY: a COM getter on the live controller, on the thread Tauri runs this closure on.
            let read = unsafe {
                webview.controller().cast::<ICoreWebView2Controller2>().and_then(|c| c.DefaultBackgroundColor(&mut color))
            };
            let _ = tell.send(read.is_ok().then(|| {
                let COREWEBVIEW2_COLOR { A: a, R: r, G: g, B: b } = color;
                if a == 0 { "transparent".to_string() } else { format!("#{r:02x}{g:02x}{b:02x}") }
            }));
        });
        let behind = tokio::time::timeout(std::time::Duration::from_secs(5), told).await.ok().and_then(Result::ok).flatten();
        let theme = window.theme().map(|theme| theme.to_string()).unwrap_or_default();
        all.insert(label, serde_json::json!({ "theme": theme, "behind": behind }));
    }
    Value::Object(all)
}

/// The menus the system draws (of the dock, the island and the icon next to the clock). They follow Windows, whatever the app
/// looks like, unless the process says otherwise. There is no public call for it; tao makes the same one once at the start, and
/// where it is missing the menus stay as they are.
#[cfg(windows)]
mod menus {
    use tauri::Theme;
    use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
    use windows::core::{PCSTR, w};

    /// The first Windows where number 135 of uxtheme.dll takes a mode (1903); before that it takes yes or no.
    const FIRST_BUILD: u32 = 18362;
    const SET_PREFERRED_APP_MODE: usize = 135;
    const FLUSH_MENU_THEMES: usize = 136;
    const ALLOW_DARK: i32 = 1;
    const FORCE_DARK: i32 = 2;
    const FORCE_LIGHT: i32 = 3;

    /// The mode before, when the system knows the call.
    pub fn follow(theme: Option<Theme>) -> Option<i32> {
        if unimux_platform::windows_build() < FIRST_BUILD {
            return None;
        }
        let mode = match theme {
            None => ALLOW_DARK,
            Some(Theme::Light) => FORCE_LIGHT,
            Some(_) => FORCE_DARK,
        };
        // SAFETY: two functions of a library that stays loaded, by their numbers and with the signatures they have had since
        // FIRST_BUILD.
        unsafe {
            let library = GetModuleHandleW(w!("uxtheme.dll")).ok()?;
            let by_number = |number: usize| GetProcAddress(library, PCSTR(number as *const u8));
            let set = by_number(SET_PREFERRED_APP_MODE)?;
            let flush = by_number(FLUSH_MENU_THEMES)?;
            let set: unsafe extern "system" fn(i32) -> i32 = std::mem::transmute(set);
            let flush: unsafe extern "system" fn() = std::mem::transmute(flush);
            let before = set(mode);
            flush();
            Some(before)
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn the_menus_are_told_the_choice_of_the_user() {
            // The library is there once a window was made; a test has none.
            // SAFETY: a library of the system.
            unsafe { windows::Win32::System::LibraryLoader::LoadLibraryW(w!("uxtheme.dll")) }.unwrap();
            let is_known = unimux_platform::windows_build() >= FIRST_BUILD;
            assert_eq!(follow(Some(Theme::Light)).is_some(), is_known);
            if !is_known {
                return;
            }
            assert_eq!(follow(Some(Theme::Dark)), Some(FORCE_LIGHT));
            assert_eq!(follow(None), Some(FORCE_DARK));
            assert_eq!(follow(None), Some(ALLOW_DARK));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_saved_choice_is_what_tauri_is_told() {
        let of = |state: Value| wanted(saved(&state));
        assert_eq!(of(json!({ "settings": { "appearance": { "theme": "light" } } })), Some(Theme::Light));
        assert_eq!(of(json!({ "settings": { "appearance": { "theme": "dark" } } })), Some(Theme::Dark));
        for system in [
            json!({}),
            json!({ "settings": {} }),
            json!({ "settings": { "appearance": { "density": "compact" } } }),
            json!({ "settings": { "appearance": { "theme": "system" } } }),
        ] {
            assert_eq!(of(system.clone()), None, "{system}");
        }
    }

    #[test]
    fn a_window_has_the_colour_of_its_theme() {
        assert_eq!(background(Theme::Light), Color(0xf1, 0xf1, 0xf1, 0xff));
        assert_eq!(background(Theme::Dark), Color(0x0f, 0x0f, 0x0f, 0xff));
    }

    /// A window that is built without [`dress`] flashes white or keeps the old colour at its edge.
    #[test]
    fn every_window_is_dressed() {
        let mut stack = vec![std::path::PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/src"))];
        let mut windows = 0;
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(dir).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    stack.push(path);
                    continue;
                }
                let text = std::fs::read_to_string(&path).unwrap_or_default();
                let count = |what: String| text.matches(&what).count();
                let built = count(["WebviewWindowBuilder", "::new("].concat());
                // The small chat is transparent: the dock or the island draws the shape under it.
                let bare = count([".transparent", "(true)"].concat());
                assert_eq!(count(["theme::", "dress(&"].concat()), built - bare, "{}", path.display());
                assert_eq!(count([".background", "_color("].concat()), 0, "{}: one place chooses the colour", path.display());
                windows += built;
            }
        }
        assert!(windows >= 6, "{windows}");
    }
}
