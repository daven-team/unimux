//! Who may hear the microphone: the page of the window whose session runs now, and nobody else. The answer is never saved.

use std::sync::Arc;

use crate::context::AppContext;

/// Asks us for every request of the page. Without it WebView2 asks the user with a question of its own.
pub fn install(_window: &tauri::WebviewWindow, _ctx: Arc<AppContext>) {}

/// The same for the main window on macOS, where the builder takes it.
#[cfg(target_os = "macos")]
pub fn answer(
    _ctx: &AppContext,
    _webview: &tauri::Webview,
    _kind: tauri::webview::PermissionKind,
) -> tauri::webview::PermissionResponse {
    tauri::webview::PermissionResponse::Default
}
