//! The question about a window whose page hangs: a small window of our own over it, in the look of the app, with "wait" and
//! "reload". It has no commands: a button is a link that never loads, and [`Answer`] is what stands in it. It goes by itself
//! when the page answers again. Where it cannot come up (its own page does not load either) the system asks instead.

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use parking_lot::Mutex;
use serde_json::json;
use tauri::webview::PageLoadEvent;
use tauri::{WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use unimux_platform::lifecycle::{DialogKind, MessageDialog};

use super::{language, show_dialog, tr, window_of};
use crate::context::AppContext;

/// The page (`resources/update-splash`, which has the font and the colours of the app beside it).
const PAGE: &str = "update-splash/hang.html";
const SIZE: (f64, f64) = (440.0, 200.0);
/// Its page is small; one that is not there by now hangs too.
const LOADS_WITHIN: Duration = Duration::from_secs(5);
const TITLE: &str = "Okno aplikacji nie odpowiada.";
pub const DETAIL: &str = "Terminale i czaty działają dalej. Ta wiadomość zniknie sama, gdy okno znów zacznie odpowiadać.";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Answer {
    Wait,
    Reload,
}

/// What a link of the page says; `None` for the address of the page itself.
fn answer_in(url: &tauri::Url) -> Option<Answer> {
    match url.query_pairs().find(|(key, _)| key == "answer")?.1.as_ref() {
        "reload" => Some(Answer::Reload),
        _ => Some(Answer::Wait),
    }
}

type Reply = Box<dyn FnOnce(Answer) + Send>;

/// One question: answered once.
struct Asked {
    reply: Mutex<Option<Reply>>,
    is_there: AtomicBool,
}

impl Asked {
    /// Off the thread of the window it came from.
    fn answer(&self, answer: Answer) {
        if let Some(reply) = self.reply.lock().take() {
            std::thread::spawn(move || reply(answer));
        }
    }
}

#[derive(Default)]
pub struct HungWindows(Mutex<HashMap<String, Arc<Asked>>>);

fn label_for(label: &str) -> String {
    format!("hang-{label}")
}

/// Takes the question about `label` away. Whoever asked hears nothing more.
pub fn close(ctx: &AppContext, label: &str) {
    let Some(asked) = ctx.lifecycle.hung_windows.0.lock().remove(label) else { return };
    asked.reply.lock().take();
    destroy(ctx, label);
}

fn destroy(ctx: &AppContext, label: &str) {
    if let Some(window) = window_of(ctx, &label_for(label)) {
        // Not inside a call of its browser.
        tauri::async_runtime::spawn(async move { window.destroy() });
    }
}

/// Asks about the page of `window`; `reply` runs on a thread of its own. One question about a window at a time.
pub fn ask(ctx: &Arc<AppContext>, window: &WebviewWindow, reply: impl FnOnce(Answer) + Send + 'static) {
    let label = window.label().to_string();
    let asked = Arc::new(Asked { reply: Mutex::new(None), is_there: AtomicBool::new(false) });
    let (c, of) = (ctx.clone(), label.clone());
    *asked.reply.lock() = Some(Box::new(move |answer| {
        c.lifecycle.hung_windows.0.lock().remove(&of);
        destroy(&c, &of);
        reply(answer);
    }));
    {
        let mut open = ctx.lifecycle.hung_windows.0.lock();
        if open.contains_key(&label) {
            return;
        }
        open.insert(label.clone(), asked.clone());
    }
    let (c, over) = (ctx.clone(), window.clone());
    // Tauri waits for the browser inside the call.
    std::thread::spawn(move || {
        if let Err(e) = create(&c, &over, &asked) {
            c.crash.warn(&format!("the question about a hung window: {e}"));
            return ask_natively(&c, &label, &asked);
        }
        std::thread::sleep(LOADS_WITHIN);
        if !asked.is_there.load(Ordering::SeqCst) && asked.reply.lock().is_some() {
            c.crash.warn("the question about a hung window did not load");
            ask_natively(&c, &label, &asked);
        }
    });
}

/// The message box of the system.
fn ask_natively(ctx: &Arc<AppContext>, label: &str, asked: &Arc<Asked>) {
    asked.is_there.store(true, Ordering::SeqCst);
    let language = language(ctx);
    let dialog = MessageDialog {
        kind: DialogKind::Warning,
        title: "unimux".into(),
        message: tr(&language, TITLE),
        detail: tr(&language, "Terminale działają dalej. Możesz poczekać albo wczytać okno ponownie."),
        buttons: vec![tr(&language, "Czekaj"), tr(&language, "Wczytaj ponownie")],
        default_id: 0,
        cancel_id: 0,
    };
    let reply = asked.clone();
    destroy(ctx, label);
    show_dialog(ctx, label, dialog, move |response| reply.answer(if response == 1 { Answer::Reload } else { Answer::Wait }));
}

fn create(ctx: &Arc<AppContext>, over: &WebviewWindow, asked: &Arc<Asked>) -> tauri::Result<()> {
    let Some(app) = ctx.app() else { return Ok(()) };
    let language = language(ctx);
    let words = json!({
        "language": language,
        "title": tr(&language, TITLE),
        "detail": tr(&language, DETAIL),
        "wait": tr(&language, "Czekaj"),
        "reload": tr(&language, "Wczytaj ponownie"),
    });
    let (loaded, answered) = (asked.clone(), asked.clone());
    let (c, below) = (ctx.clone(), over.clone());
    let mut builder = WebviewWindowBuilder::new(app, label_for(over.label()), WebviewUrl::App(PAGE.into()))
        .title("unimux")
        .inner_size(SIZE.0, SIZE.1)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .initialization_script(format!("window.hang = {words};"))
        .on_navigation(move |url| match answer_in(url) {
            Some(answer) => {
                answered.answer(answer);
                false
            }
            None => url.path().ends_with("/hang.html"),
        })
        .on_page_load(move |window, payload| {
            if payload.event() != PageLoadEvent::Finished || loaded.is_there.swap(true, Ordering::SeqCst) {
                return;
            }
            if c.overrides.offscreen {
                crate::windows::show_offscreen(&window);
            } else if below.is_focused().unwrap_or(false) {
                let _ = window.show();
                let _ = window.set_focus();
            } else {
                // The user is somewhere else: it waits over its own window.
                crate::windows::show_without_focus(&window);
            }
        })
        .devtools(cfg!(dev_overrides))
        .zoom_hotkeys_enabled(false)
        .browser_extensions_enabled(false)
        .general_autofill_enabled(false);
    #[cfg(windows)]
    {
        builder = builder
            .additional_browser_args(&crate::windows::browser_args(ctx.overrides.debug_port))
            .data_directory(crate::windows::webview_dir(ctx))
            // It stays over the window it is about, and goes to the taskbar and away with it.
            .owner(over)?;
    }
    #[cfg(target_os = "macos")]
    {
        builder = builder.parent(over)?;
    }
    if ctx.overrides.offscreen {
        builder = builder.position(-6000.0, 0.0).focusable(false);
    } else if let (Ok(at), Ok(size), Ok(scale)) = (over.outer_position(), over.outer_size(), over.scale_factor()) {
        let (at, size) = (at.to_logical::<f64>(scale), size.to_logical::<f64>(scale));
        builder = builder.position(at.x + (size.width - SIZE.0) / 2.0, at.y + (size.height - SIZE.1) / 2.0);
    }
    let window = builder.build()?;
    crate::theme::dress(&window);
    let gone = asked.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            // Alt+F4: nobody wants to reload. After an answer this is nothing.
            if gone.is_there.load(Ordering::SeqCst) {
                gone.answer(Answer::Wait);
            }
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_link_of_its_buttons_is_an_answer() {
        let answer = |url: &str| answer_in(&tauri::Url::parse(url).unwrap());
        assert_eq!(answer("http://tauri.localhost/update-splash/hang.html"), None);
        assert_eq!(answer("http://tauri.localhost/update-splash/hang.html?answer=reload"), Some(Answer::Reload));
        assert_eq!(answer("http://tauri.localhost/update-splash/hang.html?answer=wait"), Some(Answer::Wait));
    }

    #[test]
    fn a_question_is_answered_once() {
        let (tx, rx) = std::sync::mpsc::channel();
        let asked =
            Asked { reply: Mutex::new(Some(Box::new(move |answer| tx.send(answer).unwrap()))), is_there: AtomicBool::new(true) };
        asked.answer(Answer::Reload);
        asked.answer(Answer::Wait);
        assert_eq!(rx.iter().collect::<Vec<_>>(), [Answer::Reload]);
    }

    /// The page and what it is built from are where the window looks for them.
    #[test]
    fn its_page_is_there() {
        let page = std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../resources")).join(PAGE);
        let html = std::fs::read_to_string(page).unwrap();
        for id in ["title", "detail", "wait", "reload"] {
            assert!(html.contains(&format!("id=\"{id}\"")), "{id}");
        }
    }
}
