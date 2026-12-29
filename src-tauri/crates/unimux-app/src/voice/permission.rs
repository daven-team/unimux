//! Who may hear the microphone: the page of the window whose session runs now, and nobody else. The answer is never saved.

use std::sync::Arc;

use unimux_ipc::guard::{DESK_CHAT, origin_of};

use crate::context::{AppContext, app_origins};

/// What a page asks for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Asked {
    Microphone,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code, reason = "WebView2 asks the user for it, as before"))]
    Camera,
}

/// Whether the page at `uri` in the window `label` gets it. `session`: the window whose session runs now. A page inside ours (an
/// HTML page of the Dashboard) has another address, or none.
pub fn may_hear(asked: Asked, uri: &str, label: &str, session: Option<&str>) -> bool {
    let origin = origin_of(uri);
    asked == Asked::Microphone
        && matches!(label, crate::windows::MAIN | DESK_CHAT)
        && session == Some(label)
        && app_origins().iter().any(|own| own.eq_ignore_ascii_case(origin))
}

fn is_allowed(ctx: &AppContext, asked: Asked, uri: &str, label: &str) -> bool {
    may_hear(asked, uri, label, ctx.voice.sessions.window().as_deref())
}

/// Asks us for every request of the page. Without it WebView2 asks the user with a question of its own.
pub fn install(window: &tauri::WebviewWindow, ctx: Arc<AppContext>) {
    #[cfg(windows)]
    {
        let label = window.label().to_string();
        let crash = ctx.crash.clone();
        let asked = window.with_webview(move |webview| {
            // SAFETY: COM calls on the live controller, on the UI thread (with_webview).
            if let Err(e) = unsafe { os::watch(&webview, label, ctx) } {
                crash.warn(&format!("voice: no answer to the microphone: {e}"));
            }
        });
        if let Err(e) = asked {
            eprintln!("voice: {e}");
        }
    }
    #[cfg(not(windows))]
    let _ = (window, ctx);
}

/// The same for the main window on macOS, where the builder takes it. There nobody says which page asks.
#[cfg(target_os = "macos")]
pub fn answer(
    ctx: &AppContext,
    webview: &tauri::Webview,
    kind: tauri::webview::PermissionKind,
) -> tauri::webview::PermissionResponse {
    use tauri::webview::{PermissionKind, PermissionResponse};
    let asked = match kind {
        PermissionKind::Microphone => Asked::Microphone,
        PermissionKind::Camera => Asked::Camera,
        _ => return PermissionResponse::Default,
    };
    let uri = webview.url().map(String::from).unwrap_or_default();
    if is_allowed(ctx, asked, &uri, webview.label()) { PermissionResponse::Allow } else { PermissionResponse::Deny }
}

#[cfg(windows)]
mod os {
    use std::sync::Arc;

    use tauri::webview::PlatformWebview;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
        COREWEBVIEW2_PERMISSION_STATE_DENY, ICoreWebView2PermissionRequestedEventArgs3,
    };
    use webview2_com::{PermissionRequestedEventHandler, take_pwstr};
    use windows::core::{Interface, PWSTR};

    use super::{Asked, is_allowed};
    use crate::context::AppContext;

    /// Every other kind stays as it is.
    ///
    /// # Safety
    /// On the UI thread, with a live webview; the handler runs there too.
    pub unsafe fn watch(webview: &PlatformWebview, label: String, ctx: Arc<AppContext>) -> windows::core::Result<()> {
        let mut token = 0;
        // SAFETY: see above; the arguments are read during their event.
        unsafe {
            webview.controller().CoreWebView2()?.add_PermissionRequested(
                &PermissionRequestedEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else { return Ok(()) };
                    let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                    args.PermissionKind(&mut kind)?;
                    if kind != COREWEBVIEW2_PERMISSION_KIND_MICROPHONE {
                        return Ok(());
                    }
                    // A saved answer would count for good: a refusal for ever, a yes without a session.
                    args.cast::<ICoreWebView2PermissionRequestedEventArgs3>()?.SetSavesInProfile(false)?;
                    let mut uri = PWSTR::null();
                    args.Uri(&mut uri)?;
                    let is_allowed = is_allowed(&ctx, Asked::Microphone, &take_pwstr(uri), &label);
                    args.SetState(if is_allowed {
                        COREWEBVIEW2_PERMISSION_STATE_ALLOW
                    } else {
                        COREWEBVIEW2_PERMISSION_STATE_DENY
                    })
                })),
                &mut token,
            )
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_our_page_with_a_session_of_its_window_hears() {
        const HOME: &str = "http://tauri.localhost/";
        let hears = |uri, label, session| may_hear(Asked::Microphone, uri, label, session);
        assert!(hears(HOME, "main", Some("main")));
        assert!(hears("tauri://localhost", "main", Some("main")));
        assert!(hears("http://tauri.localhost/desk/desk-chat.html", DESK_CHAT, Some(DESK_CHAT)));
        assert!(!hears(HOME, "main", None), "no session");
        assert!(!hears(HOME, "main", Some(DESK_CHAT)), "the session of another window");
        assert!(!hears(HOME, "detached-1", Some("detached-1")));
        for uri in [
            "",
            "null",
            "about:blank",
            "http://unimux-page.localhost/a",
            "https://example.com/",
            "http://tauri.localhost.example.com/",
        ] {
            assert!(!hears(uri, "main", Some("main")), "{uri}");
        }
        assert!(!may_hear(Asked::Camera, HOME, "main", Some("main")));
    }
}
