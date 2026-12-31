//! The browser of the pages: one process tree with a data folder of its own, started with flags that leave the gate as the only
//! way out.

use std::path::Path;

use webview2_com::Microsoft::Web::WebView2::Win32::{
    CreateCoreWebView2EnvironmentWithOptions, ICoreWebView2Environment, ICoreWebView2Environment7,
    ICoreWebView2EnvironmentOptions,
};
use webview2_com::{CoreWebView2EnvironmentOptions, CreateCoreWebView2EnvironmentCompletedHandler, take_pwstr};
use windows::core::{Error, HRESULT, HSTRING, Interface, PCWSTR, PWSTR, Result};

/// ERROR_INVALID_STATE: a browser with other flags, one that is just ending, still has the folder.
pub const BUSY: HRESULT = HRESULT(0x8007_139F_u32 as i32);

/// Parts of the web that open windows of the system, speak with devices, or go past a proxy. A page has none of them here.
const NOT_FOR_PAGES: &[&str] = &[
    "DocumentPictureInPictureAPI",
    "EyeDropperAPI",
    "FileSystemAccess",
    "FileSystemAccessLocal",
    "PaymentRequest",
    "PictureInPicture",
    "Presentation",
    "RemotePlayback",
    "Serial",
    "SharedWorker",
    "WebBluetooth",
    "WebHID",
    "WebShare",
    "WebUSB",
];

/// Edge's own surfaces of WebView2, as in the windows of the app, and the search for screens in the network at home. And a process
/// for each frame with `sandbox`: such a frame can have its page in an attribute, without a request it could be stopped at, and
/// what it sent then was not held. In the process of the page around it, it is held with that. Frames of other sites keep theirs.
const NOT_NEEDED: &[&str] = &[
    "msWebOOUI",
    "msPdfOOUI",
    "CalculateNativeWinOcclusion",
    "MediaRouter",
    "DialMediaRouteProvider",
    "IsolateSandboxedIframes",
];

/// No video is encoded on the graphics card: nothing here has a camera, and the first page that asks for a call would stand
/// still for three seconds while the browser looks what the card can do. SmartScreen stays on. A flag that is wrong or missing shows in the check of the gate (`gate::Check`).
pub fn flags(gate: u16, more: &str) -> String {
    format!(
        "--proxy-server=http://127.0.0.1:{gate} --proxy-bypass-list=<-loopback> \
         --host-resolver-rules=\"MAP * ~NOTFOUND , EXCLUDE 127.0.0.1\" \
         --webrtc-ip-handling-policy=disable_non_proxied_udp --disable-quic \
         --blink-settings=pictureInPictureEnabled=false --disable-accelerated-video-encode --disable-backgrounding-occluded-windows --disable-renderer-backgrounding \
         --disable-features={} --disable-blink-features={}{}{more}",
        NOT_NEEDED.join(","),
        NOT_FOR_PAGES.join(","),
        if more.is_empty() { "" } else { " " },
    )
}

/// Starts the browser, or finds the one that runs with the same flags. On the thread of the window.
pub fn create(folder: &Path, flags: &str, done: impl FnOnce(Result<ICoreWebView2Environment>) + 'static) {
    let options = CoreWebView2EnvironmentOptions::default();
    // SAFETY: the options are ours and nobody else has them yet.
    unsafe {
        options.set_additional_browser_arguments(flags.into());
        options.set_are_browser_extensions_enabled(false);
        options.set_allow_single_sign_on_using_os_primary_account(false);
        options.set_exclusive_user_data_folder_access(true);
    }
    let options: ICoreWebView2EnvironmentOptions = options.into();
    let wanted = folder.to_path_buf();
    // The handler takes `done`, and the call may fail before there is a handler to be called.
    let done = std::rc::Rc::new(std::cell::Cell::new(Some(done)));
    let tell = done.clone();
    let handler = CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |code, environment| {
        let made = code.and_then(|()| environment.ok_or_else(Error::empty)).and_then(|environment| {
            // A variable of the system can name another folder: that one would not be ours.
            let mut folder = PWSTR::null();
            // SAFETY: the live environment; the text is ours to free.
            unsafe { environment.cast::<ICoreWebView2Environment7>()?.UserDataFolder(&mut folder)? };
            let is_ours = Path::new(&take_pwstr(folder)) == wanted;
            if is_ours { Ok(environment) } else { Err(Error::empty()) }
        });
        if let Some(done) = tell.take() {
            done(made);
        }
        Ok(())
    }));
    let folder = HSTRING::from(folder);
    // SAFETY: strings and options that live through the call.
    let begun = unsafe { CreateCoreWebView2EnvironmentWithOptions(PCWSTR::null(), &folder, &options, &handler) };
    if let (Err(why), Some(done)) = (begun, done.take()) {
        done(Err(why));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_flags_leave_no_way_but_the_gate() {
        let flags = flags(1234, "");
        for part in [
            "--proxy-server=http://127.0.0.1:1234 ",
            "--proxy-bypass-list=<-loopback> ",
            "--webrtc-ip-handling-policy=disable_non_proxied_udp ",
            "--disable-quic ",
            "--host-resolver-rules=\"MAP * ~NOTFOUND , EXCLUDE 127.0.0.1\" ",
        ] {
            assert!(flags.contains(part), "{part}");
        }
        // The check of pages that lie in wait, which the windows of the app do without.
        assert!(!flags.contains("SmartScreen"));
        // The browser takes the last one only.
        for once in ["--disable-features=", "--disable-blink-features=", "--proxy-server="] {
            assert_eq!(flags.matches(once).count(), 1);
        }
    }
}
