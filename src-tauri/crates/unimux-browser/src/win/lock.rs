//! What a page may not do, and what it says about itself: the settings and the events of WebView2. Whatever would open a window
//! of the system, start a program or ask the user something is refused here, and never left to the browser's own answer.

use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use std::path::Path;
use std::rc::Rc;
use std::sync::Arc;
use std::time::{Duration, Instant};

use url::Url;
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    AcceleratorKeyPressedEventHandler, BasicAuthenticationRequestedEventHandler, ClientCertificateRequestedEventHandler,
    ContextMenuRequestedEventHandler, DocumentTitleChangedEventHandler, DownloadStartingEventHandler, HistoryChangedEventHandler,
    LaunchingExternalUriSchemeEventHandler, MoveFocusRequestedEventHandler, NavigationCompletedEventHandler,
    NavigationStartingEventHandler, NewWindowRequestedEventHandler, NotificationReceivedEventHandler,
    PermissionRequestedEventHandler, ProcessFailedEventHandler, SaveAsUIShowingEventHandler, ScreenCaptureStartingEventHandler,
    ScriptDialogOpeningEventHandler, ServerCertificateErrorDetectedEventHandler, SourceChangedEventHandler,
    WindowCloseRequestedEventHandler, take_pwstr,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_LWIN, VK_MENU, VK_RMENU, VK_RWIN, VK_SHIFT};
use windows::core::{BOOL, HSTRING, Interface, PWSTR, Result};

use super::sessions::short;
use super::tab::WinTab;
use super::{engine, safe};
use crate::engine::{Failed, Keys, Tab, TabEvent};
use crate::gate::{Why, is_page_port};
use crate::limits::{MAX_TITLE, TABS_BY_PAGE};
use crate::pages::{local_port, may_be_frame, may_be_page, may_redirect};
use crate::view::{Dialog, DialogKind};

/// What of the menu of the right button stays: nothing that saves, prints, translates or opens another program.
const MENU: &[&str] =
    &["undo", "redo", "cut", "copy", "paste", "pasteAndMatchStyle", "selectAll", "copyLinkLocation", "back", "forward", "reload"];
/// A page opens at most [`TABS_BY_PAGE`] tabs in this time.
const STEP: Duration = Duration::from_secs(5);

fn text(get: impl FnOnce(*mut PWSTR) -> Result<()>) -> Result<String> {
    let mut text = PWSTR::null();
    get(&mut text)?;
    Ok(take_pwstr(text))
}

fn flag(get: impl FnOnce(*mut BOOL) -> Result<()>) -> Result<bool> {
    let mut flag = BOOL::default();
    get(&mut flag)?;
    Ok(flag.as_bool())
}

/// SAFETY of everything here: the live page on its thread, and arguments of an event during that event. Texts that the browser
/// gives are freed by [`take_pwstr`].
pub fn settings(core: &ICoreWebView2, downloads: &Path) -> Result<()> {
    unsafe {
        // The beginning of a file is written before anybody could be asked: never into the folder of the user.
        let profile = core.cast::<ICoreWebView2_13>()?.Profile()?;
        profile.SetDefaultDownloadFolderPath(&HSTRING::from(downloads))?;
        let settings = core.Settings()?;
        settings.SetIsWebMessageEnabled(false)?;
        settings.SetAreHostObjectsAllowed(false)?;
        settings.SetAreDevToolsEnabled(false)?;
        settings.SetAreDefaultScriptDialogsEnabled(false)?;
        // The panel says what is wrong.
        settings.SetIsBuiltInErrorPageEnabled(false)?;
        // Printing, saving, searching, the console: the shortcuts are the app's.
        settings.cast::<ICoreWebView2Settings3>()?.SetAreBrowserAcceleratorKeysEnabled(false)?;
        let forms: ICoreWebView2Settings4 = settings.cast()?;
        forms.SetIsPasswordAutosaveEnabled(false)?;
        forms.SetIsGeneralAutofillEnabled(false)?;
        settings.cast::<ICoreWebView2Settings6>()?.SetIsSwipeNavigationEnabled(false)?;
        settings.cast::<ICoreWebView2Settings7>()?.SetHiddenPdfToolbarItems(
            COREWEBVIEW2_PDF_TOOLBAR_ITEMS_SAVE
                | COREWEBVIEW2_PDF_TOOLBAR_ITEMS_SAVE_AS
                | COREWEBVIEW2_PDF_TOOLBAR_ITEMS_PRINT
                | COREWEBVIEW2_PDF_TOOLBAR_ITEMS_MORE_SETTINGS,
        )?;
        settings.cast::<ICoreWebView2Settings9>()?.SetIsNonClientRegionSupportEnabled(false)
    }
}

/// No page gets a permission, of whatever kind, and none is kept for the next time.
fn refuse_permission(args: &ICoreWebView2PermissionRequestedEventArgs) -> Result<()> {
    // SAFETY: the live request.
    unsafe {
        args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
        args.cast::<ICoreWebView2PermissionRequestedEventArgs2>()?.SetHandled(true)?;
        args.cast::<ICoreWebView2PermissionRequestedEventArgs3>()?.SetSavesInProfile(false)
    }
}

/// Everything that is refused whoever has the page. `asked` hears of every permission that was refused.
pub fn refuse(core: &ICoreWebView2, asked: impl Fn(&ICoreWebView2PermissionRequestedEventArgs) + 'static) -> Result<()> {
    let mut token = 0;
    unsafe {
        core.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(safe(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                refuse_permission(&args)?;
                asked(&args);
                Ok(())
            }))),
            &mut token,
        )?;
        core.cast::<ICoreWebView2_18>()?.add_LaunchingExternalUriScheme(
            &LaunchingExternalUriSchemeEventHandler::create(safe(Box::new(|_, args| {
                args.map_or(Ok(()), |args| args.SetCancel(true))
            }))),
            &mut token,
        )?;
        core.cast::<ICoreWebView2_5>()?.add_ClientCertificateRequested(
            &ClientCertificateRequestedEventHandler::create(safe(Box::new(|_, args| {
                let Some(args) = args else { return Ok(()) };
                args.SetCancel(true)?;
                args.SetHandled(true)
            }))),
            &mut token,
        )?;
        core.cast::<ICoreWebView2_10>()?.add_BasicAuthenticationRequested(
            &BasicAuthenticationRequestedEventHandler::create(safe(Box::new(|_, args| {
                args.map_or(Ok(()), |args| args.SetCancel(true))
            }))),
            &mut token,
        )?;
        core.cast::<ICoreWebView2_24>()?.add_NotificationReceived(
            &NotificationReceivedEventHandler::create(safe(Box::new(|_, args| {
                args.map_or(Ok(()), |args| args.SetHandled(true))
            }))),
            &mut token,
        )?;
        core.cast::<ICoreWebView2_25>()?.add_SaveAsUIShowing(
            &SaveAsUIShowingEventHandler::create(safe(Box::new(|_, args| {
                let Some(args) = args else { return Ok(()) };
                args.SetSuppressDefaultDialog(true)?;
                args.SetCancel(true)
            }))),
            &mut token,
        )?;
        core.cast::<ICoreWebView2_27>()?.add_ScreenCaptureStarting(
            &ScreenCaptureStartingEventHandler::create(safe(Box::new(|_, args| {
                let Some(args) = args else { return Ok(()) };
                args.SetCancel(true)?;
                args.SetHandled(true)
            }))),
            &mut token,
        )?;
        core.cast::<ICoreWebView2_11>()?.add_ContextMenuRequested(
            &ContextMenuRequestedEventHandler::create(safe(Box::new(|_, args| {
                let Some(args) = args else { return Ok(()) };
                let items = args.MenuItems()?;
                let mut count = 0;
                items.Count(&mut count)?;
                for at in (0..count).rev() {
                    let item = items.GetValueAtIndex(at)?;
                    if !MENU.contains(&text(|to| item.Name(to))?.as_str()) {
                        items.RemoveValueAtIndex(at)?;
                    }
                }
                Ok(())
            }))),
            &mut token,
        )
    }
}

/// Where a page goes, and what it says of itself.
pub fn navigation(core: &ICoreWebView2, tab: &Arc<WinTab>) -> Result<()> {
    let mut token = 0;
    // The navigation that runs, and its last address.
    let now = Rc::new(RefCell::new((0u64, String::new())));
    // The one whose certificate was wrong.
    let bad_certificate = Rc::new(Cell::new(u64::MAX));
    unsafe {
        let (own, last) = (tab.clone(), now.clone());
        core.add_NavigationStarting(
            &NavigationStartingEventHandler::create(safe(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let to = text(|to| args.Uri(to))?;
                let mut id = 0;
                args.NavigationId(&mut id)?;
                let from = std::mem::replace(&mut *last.borrow_mut(), (id, to.clone()));
                let is_led = flag(|to| args.IsRedirected(to))?;
                let from = if from.0 == id { from.1.as_str() } else { "" };
                if !may_be_page(&to) || (is_led && !may_redirect(from, &to)) {
                    return args.SetCancel(true);
                }
                own.change(|state| state.is_loading = true);
                Ok(())
            }))),
            &mut token,
        )?;
        core.add_FrameNavigationStarting(
            &NavigationStartingEventHandler::create(safe(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let to = text(|to| args.Uri(to))?;
                if may_be_frame(&to) { Ok(()) } else { args.SetCancel(true) }
            }))),
            &mut token,
        )?;
        // The browser says of such a page only that it was withdrawn.
        let (last, bad) = (now.clone(), bad_certificate.clone());
        core.cast::<ICoreWebView2_14>()?.add_ServerCertificateErrorDetected(
            &ServerCertificateErrorDetectedEventHandler::create(safe(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                args.SetAction(COREWEBVIEW2_SERVER_CERTIFICATE_ERROR_ACTION_CANCEL)?;
                let to = text(|to| args.RequestUri(to))?;
                let last = last.borrow();
                if last.1 == to {
                    bad.set(last.0);
                }
                Ok(())
            }))),
            &mut token,
        )?;
        let own = tab.clone();
        core.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(safe(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut id = 0;
                args.NavigationId(&mut id)?;
                let (last, to) = now.borrow().clone();
                if id != last {
                    return Ok(());
                }
                let is_good = flag(|to| args.IsSuccess(to))?;
                let mut status = COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
                args.WebErrorStatus(&mut status)?;
                let mut code = 0;
                args.cast::<ICoreWebView2NavigationCompletedEventArgs2>()?.HttpStatusCode(&mut code)?;
                let failed = match bad_certificate.get() == id {
                    true => Some(Some(Failed::Blocked)),
                    false => how_it_failed(&own, &to, is_good, status, code),
                };
                own.change(|state| {
                    state.is_loading = false;
                    // Withdrawn: the page is the one it was.
                    if let Some(failed) = failed {
                        state.failed = failed;
                        state.is_secure = failed.is_none() && to.starts_with("https:");
                    }
                });
                Ok(())
            }))),
            &mut token,
        )?;
        let own = tab.clone();
        core.add_SourceChanged(
            &SourceChangedEventHandler::create(safe(Box::new(move |core, _| {
                let Some(core) = core else { return Ok(()) };
                let url = short(&text(|to| core.Source(to))?);
                own.change(|state| {
                    // What was found out of the page before is not true of this one.
                    state.is_secure &= url.starts_with("https:");
                    state.url = url;
                });
                Ok(())
            }))),
            &mut token,
        )?;
        let own = tab.clone();
        core.add_DocumentTitleChanged(
            &DocumentTitleChangedEventHandler::create(safe(Box::new(move |core, _| {
                let Some(core) = core else { return Ok(()) };
                let title = text(|to| core.DocumentTitle(to))?;
                own.change(|state| state.title = title.chars().take(MAX_TITLE).collect());
                Ok(())
            }))),
            &mut token,
        )?;
        let own = tab.clone();
        core.add_HistoryChanged(
            &HistoryChangedEventHandler::create(safe(Box::new(move |core, _| {
                let Some(core) = core else { return Ok(()) };
                let (back, forward) = (flag(|to| core.CanGoBack(to))?, flag(|to| core.CanGoForward(to))?);
                own.change(|state| (state.can_go_back, state.can_go_forward) = (back, forward));
                Ok(())
            }))),
            &mut token,
        )
    }
}

/// `None`: the navigation was withdrawn.
fn how_it_failed(
    tab: &WinTab,
    to: &str,
    is_good: bool,
    status: COREWEBVIEW2_WEB_ERROR_STATUS,
    code: i32,
) -> Option<Option<Failed>> {
    let why = || {
        let (engine, mut url) = (tab.engine.upgrade()?, Url::parse(to).ok()?);
        engine.why_refused(&url).or_else(|| {
            // The browser tries the encrypted way first and does not say so.
            _ = url.set_scheme("https");
            engine.why_refused(&url)
        })
    };
    if !is_good && tab.was_refused(to) {
        return Some(Some(Failed::Blocked));
    }
    // The browser itself refuses some ports, and then the gate never hears of them.
    let is_port = || Url::parse(to).is_ok_and(|url| url.port_or_known_default().is_some_and(is_page_port));
    let by_gate = |why| match why {
        Why::Private | Why::Foreign | Why::Port | Why::Stranger => Failed::Blocked,
        Why::Unknown | Why::Proxy | Why::Unreachable => Failed::Offline,
    };
    if is_good || code >= 400 {
        // An answer, though it may be 404: the page is what came with it. The gate answers with these two, but a site can do so as well.
        return Some(why().filter(|_| matches!(code, 403 | 502)).map(by_gate));
    }
    match status {
        COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED | COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED => None,
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT
        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED
        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID
        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED
        | COREWEBVIEW2_WEB_ERROR_STATUS_CLIENT_CERTIFICATE_CONTAINS_ERRORS => Some(Some(Failed::Blocked)),
        _ if !is_port() => Some(Some(Failed::Blocked)),
        _ => Some(Some(why().map_or(Failed::Offline, by_gate))),
    }
}

/// Dialogs, new windows, files, and the end of the process.
pub fn doings(core: &ICoreWebView2, tab: &Arc<WinTab>) -> Result<()> {
    let mut token = 0;
    unsafe {
        let own = tab.clone();
        core.add_ScriptDialogOpening(
            &ScriptDialogOpeningEventHandler::create(safe(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_SCRIPT_DIALOG_KIND::default();
                args.Kind(&mut kind)?;
                let kind = match kind {
                    COREWEBVIEW2_SCRIPT_DIALOG_KIND_ALERT => DialogKind::Alert,
                    COREWEBVIEW2_SCRIPT_DIALOG_KIND_CONFIRM => DialogKind::Confirm,
                    COREWEBVIEW2_SCRIPT_DIALOG_KIND_PROMPT => DialogKind::Prompt,
                    _ => DialogKind::BeforeUnload,
                };
                if matches!(kind, DialogKind::Alert | DialogKind::BeforeUnload) {
                    args.Accept()?;
                }
                own.emit(TabEvent::Dialog(Dialog { kind, text: text(|to| args.Message(to))? }));
                Ok(())
            }))),
            &mut token,
        )?;
        let own = tab.clone();
        let opened = RefCell::new(VecDeque::<Instant>::new());
        core.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(safe(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                // Without a window of ours it is refused.
                args.SetHandled(true)?;
                let to = text(|to| args.Uri(to))?;
                let mut opened = opened.borrow_mut();
                opened.retain(|at| at.elapsed() < STEP);
                // The browser does not say to the server who asked when the page made it look like a click with Ctrl or Shift. Here it
                // does, and it may be a frame of another site in a page of this computer.
                let asks = args.cast::<ICoreWebView2NewWindowRequestedEventArgs3>().and_then(|args| {
                    let frame = args.OriginalSourceFrameInfo()?;
                    text(|to| frame.Source(to))
                });
                let is_led_well = local_port(&to).is_none()
                    || (may_redirect(&own.state().url, &to) && asks.is_ok_and(|from| may_redirect(&from, &to)));
                if (to.is_empty() || may_be_page(&to)) && is_led_well && opened.len() < TABS_BY_PAGE {
                    opened.push_back(Instant::now());
                    engine::open_from(&own, args);
                }
                Ok(())
            }))),
            &mut token,
        )?;
        let own = tab.clone();
        core.add_WindowCloseRequested(
            &WindowCloseRequestedEventHandler::create(safe(Box::new(move |_, _| {
                // Not from inside of its own event.
                let id = own.id;
                (own.ui)(Box::new(move || engine::close(id)));
                Ok(())
            }))),
            &mut token,
        )?;
        let id = tab.id;
        core.cast::<ICoreWebView2_4>()?.add_DownloadStarting(
            &DownloadStartingEventHandler::create(safe(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                // No list of files of the browser, whatever comes of it.
                args.SetHandled(true)?;
                match engine::page(id) {
                    Some(page) => page.download(args),
                    None => args.SetCancel(true),
                }
            }))),
            &mut token,
        )?;
        let own = tab.clone();
        core.add_ProcessFailed(
            &ProcessFailedEventHandler::create(safe(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                args.ProcessFailedKind(&mut kind)?;
                let is_browser = kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED;
                // The others start again by themselves, or are a frame's.
                if !is_browser && kind != COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                    return Ok(());
                }
                // It is closed, and its process was in the way.
                if own.sessions.lock().is_leaving && !is_browser {
                    return Ok(());
                }
                own.end(false);
                // What waited would go once somebody lets it go, and its page is gone.
                own.refuse_waiting();
                if let Some(page) = engine::page(own.id).filter(|_| is_browser) {
                    page.let_go();
                }
                own.change(|state| (state.failed, state.is_loading) = (Some(Failed::Crashed), false));
                own.emit(TabEvent::Crashed);
                if is_browser {
                    let id = own.id;
                    (own.ui)(Box::new(move || engine::finish(id)));
                }
                Ok(())
            }))),
            &mut token,
        )
    }
}

/// The keys of the user.
pub fn keys(controller: &ICoreWebView2Controller, tab: &Arc<WinTab>) -> Result<()> {
    let mut token = 0;
    unsafe {
        let own = tab.clone();
        controller.add_AcceleratorKeyPressed(
            &AcceleratorKeyPressedEventHandler::create(safe(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
                args.KeyEventKind(&mut kind)?;
                let is_down = matches!(kind, COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN | COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN);
                let mut key = 0;
                args.VirtualKey(&mut key)?;
                let holds = |key: u16| GetKeyState(key.into()) < 0;
                // AltGr writes letters: Windows says Ctrl and Alt for it.
                if !is_down || !own.is_users() || holds(VK_RMENU.0) {
                    return Ok(());
                }
                let keys = Keys { key: key as u16, ctrl: holds(VK_CONTROL.0), alt: holds(VK_MENU.0), shift: holds(VK_SHIFT.0) };
                let is_ours = !keys.may_write() && !holds(VK_LWIN.0) && !holds(VK_RWIN.0);
                if is_ours && own.engine.upgrade().is_some_and(|engine| engine.is_shortcut(keys)) {
                    args.SetHandled(true)?;
                    own.emit(TabEvent::Shortcut(keys));
                }
                Ok(())
            }))),
            &mut token,
        )?;
        let own = tab.clone();
        controller.add_MoveFocusRequested(
            &MoveFocusRequestedEventHandler::create(safe(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut reason = COREWEBVIEW2_MOVE_FOCUS_REASON::default();
                args.Reason(&mut reason)?;
                own.emit(TabEvent::FocusOut { back: reason == COREWEBVIEW2_MOVE_FOCUS_REASON_PREVIOUS });
                args.SetHandled(true)
            }))),
            &mut token,
        )
    }
}

thread_local! {
    /// Numbers of downloads, over all tabs.
    pub static LAST_DOWNLOAD: Cell<u64> = const { Cell::new(0) };
}

#[cfg(test)]
mod tests {
    use windows::core::implement;

    use super::*;

    /// A request that no page made: what is answered stays here.
    #[implement(ICoreWebView2PermissionRequestedEventArgs3)]
    struct MadeUp {
        kind: i32,
        state: Cell<COREWEBVIEW2_PERMISSION_STATE>,
        is_handled: Cell<bool>,
        is_saved: Cell<bool>,
    }

    impl ICoreWebView2PermissionRequestedEventArgs_Impl for MadeUp_Impl {
        fn Uri(&self, _: *mut PWSTR) -> Result<()> {
            Ok(())
        }
        fn PermissionKind(&self, kind: *mut COREWEBVIEW2_PERMISSION_KIND) -> Result<()> {
            // SAFETY: the place the caller gave.
            unsafe { *kind = COREWEBVIEW2_PERMISSION_KIND(self.kind) };
            Ok(())
        }
        fn IsUserInitiated(&self, _: *mut BOOL) -> Result<()> {
            Ok(())
        }
        fn State(&self, state: *mut COREWEBVIEW2_PERMISSION_STATE) -> Result<()> {
            // SAFETY: the place the caller gave.
            unsafe { *state = self.state.get() };
            Ok(())
        }
        fn SetState(&self, state: COREWEBVIEW2_PERMISSION_STATE) -> Result<()> {
            self.state.set(state);
            Ok(())
        }
        fn GetDeferral(&self) -> Result<ICoreWebView2Deferral> {
            Err(windows::core::Error::empty())
        }
    }

    impl ICoreWebView2PermissionRequestedEventArgs2_Impl for MadeUp_Impl {
        fn Handled(&self, _: *mut BOOL) -> Result<()> {
            Ok(())
        }
        fn SetHandled(&self, is: BOOL) -> Result<()> {
            self.is_handled.set(is.as_bool());
            Ok(())
        }
    }

    impl ICoreWebView2PermissionRequestedEventArgs3_Impl for MadeUp_Impl {
        fn SavesInProfile(&self, _: *mut BOOL) -> Result<()> {
            Ok(())
        }
        fn SetSavesInProfile(&self, is: BOOL) -> Result<()> {
            self.is_saved.set(is.as_bool());
            Ok(())
        }
    }

    #[test]
    fn no_page_gets_a_permission() {
        // The kinds of today are 0 to 12; a newer browser may ask for more.
        for kind in 0..40 {
            // As the browser gives it: it would ask the user, and keep the answer.
            let state = Cell::new(COREWEBVIEW2_PERMISSION_STATE_DEFAULT);
            let request = MadeUp { kind, state, is_handled: Cell::new(false), is_saved: Cell::new(true) };
            let request = windows::core::ComObject::new(request);
            refuse_permission(&request.to_interface::<ICoreWebView2PermissionRequestedEventArgs3>()).unwrap();
            assert_eq!(request.state.get(), COREWEBVIEW2_PERMISSION_STATE_DENY, "{kind}");
            assert!(request.is_handled.get() && !request.is_saved.get(), "{kind}");
        }
    }
}
