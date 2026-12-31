//! The small chat: an ordinary Tauri window with a page of its own, which lies in the shape of the dock or the island. The
//! guard lets it use one conversation and nothing else (`unimux_ipc::guard::DESK_CHAT_COMMANDS`), and it is no app window:
//! `state:changed` never reaches it.

#[cfg(windows)]
use std::sync::Arc;

use serde_json::Value;
use tauri::Manager;
#[cfg(windows)]
use tauri::webview::PageLoadEvent;
#[cfg(windows)]
use tauri::{WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use unimux_ipc::guard::{DESK_CHAT, DESK_CHAT_PAGE, origin_of};

use crate::context::{AppContext, app_origins};
#[cfg(windows)]
use crate::voice::session::{Ended, window_gone};

/// The page of the small chat may load itself again and nothing else; a link opens in the browser like in the other windows.
#[cfg_attr(not(windows), allow(dead_code))]
fn stays(url: &tauri::Url) -> bool {
    if app_origins().iter().any(|o| o.eq_ignore_ascii_case(origin_of(url.as_str()))) {
        return url.path() == DESK_CHAT_PAGE;
    }
    if matches!(url.scheme(), "http" | "https") {
        unimux_platform::open_url(url.as_str());
    }
    false
}

/// The small chat starts a chat with an agent as the agent is: the level, the model and the folder are chosen in the main
/// window.
pub fn limit_start(request: &mut Value) {
    const MAY_SAY: [&str; 7] = ["threadId", "agentRef", "provider", "projectId", "title", "initialMessage", "place"];
    if let Some(request) = request.as_object_mut() {
        request.retain(|key, _| MAY_SAY.contains(&key.as_str()));
    }
}

/// Builds it hidden, or answers with the one that is there. Not on the UI thread's stack of an event: Tauri waits for the
/// browser inside the call.
#[cfg(windows)]
pub fn ensure(app: &tauri::AppHandle, ctx: &Arc<AppContext>) -> tauri::Result<WebviewWindow> {
    if let Some(window) = app.get_webview_window(DESK_CHAT) {
        return Ok(window);
    }
    let builder = WebviewWindowBuilder::new(app, DESK_CHAT, WebviewUrl::App(DESK_CHAT_PAGE.trim_start_matches('/').into()))
        .title("unimux")
        .inner_size(368.0, 548.0)
        .resizable(false)
        .decorations(false)
        .shadow(false)
        // The dock or the island draws the shape under it, so an empty page is the empty shape.
        .transparent(true)
        .visible(false)
        .skip_taskbar(true)
        .maximizable(false)
        .minimizable(false)
        .always_on_top(true)
        .initialization_script(crate::windows::boot_script(ctx, DESK_CHAT))
        .on_navigation(stays)
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .devtools(cfg!(dev_overrides))
        .zoom_hotkeys_enabled(false)
        .browser_extensions_enabled(false)
        .general_autofill_enabled(false)
        .disable_drag_drop_handler()
        .additional_browser_args(&crate::windows::browser_args(ctx.overrides.debug_port))
        .data_directory(crate::windows::webview_dir(ctx));
    let page = ctx.clone();
    let builder = builder.on_page_load(move |_, payload| {
        if payload.event() == PageLoadEvent::Started {
            window_gone(&page, DESK_CHAT, Ended::Hidden);
        }
    });
    let window = builder.build()?;
    crate::windows::apply_webview_settings(&window);
    crate::windows::forget_on_destroy(&window, ctx.clone());
    crate::voice::permission::install(&window, ctx.clone());
    // The paths of dropped and pasted files, and a page that dies.
    crate::file_drop::install(&window, ctx.clone());
    crate::lifecycle::watch_renderer(&window, ctx);
    super::small_chat::follow(&window, ctx);
    Ok(window)
}

/// The window goes, so the next [`ensure`] builds one that works. Not inside a call of its browser, which may ask for it.
pub fn discard(ctx: &AppContext) {
    if let Some(window) = ctx.app().and_then(|app| app.get_webview_window(DESK_CHAT)) {
        tauri::async_runtime::spawn(async move { window.destroy() });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_small_chat_stays_on_its_page() {
        let url = |text: &str| tauri::Url::parse(text).unwrap();
        assert!(stays(&url("http://tauri.localhost/desk/desk-chat.html#t1")));
        for other in
            ["http://tauri.localhost/index.html", "http://tauri.localhost/desk/desk-dock.html", "about:blank", "file:///c:/x"]
        {
            assert!(!stays(&url(other)), "{other}");
        }
    }

    #[test]
    fn it_cannot_start_an_agent_with_more_rights() {
        let mut request = serde_json::json!({
            "agentRef": "builtin:claude", "projectId": "p", "initialMessage": { "text": "hi" }, "place": "main",
            "permission": "full", "model": "x", "cwd": "C:/", "automation": {},
        });
        limit_start(&mut request);
        assert_eq!(
            request,
            serde_json::json!({
                "agentRef": "builtin:claude", "projectId": "p", "initialMessage": { "text": "hi" }, "place": "main",
            }),
            "it still begins the main chat"
        );
    }
}
