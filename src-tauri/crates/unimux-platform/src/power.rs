//! Whether the computer runs on mains power, and the request that keeps it from falling asleep by itself. The screen may go
//! dark, and a closed lid or the user's own "Sleep" wins.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Power {
    pub on_mains: bool,
    pub has_battery: bool,
}

/// A computer that does not say is one without a battery.
pub fn read() -> Power {
    imp::read()
}

/// The computer stays awake as long as this lives. `reason` is what the system shows about it (`powercfg /requests`,
/// `pmset -g assertions`).
pub struct Awake(#[allow(dead_code, reason = "let go when it is dropped")] imp::Request);

impl Awake {
    pub fn hold(reason: &str) -> Result<Self, String> {
        imp::Request::new(reason).map(Self)
    }
}

/// The two bytes of `SYSTEM_POWER_STATUS`.
#[cfg_attr(not(windows), allow(dead_code, reason = "Windows only"))]
fn power_of(line: u8, battery: u8) -> Power {
    // 128: no battery. 255: unknown, which a computer without one may say too.
    let has_battery = battery & 128 == 0;
    Power { on_mains: line != 0 || !has_battery, has_battery }
}

#[cfg(windows)]
mod imp {
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::Power::{
        GetSystemPowerStatus, PowerClearRequest, PowerCreateRequest, PowerRequestSystemRequired, PowerSetRequest,
        SYSTEM_POWER_STATUS,
    };
    use windows::Win32::System::Threading::{POWER_REQUEST_CONTEXT_SIMPLE_STRING, REASON_CONTEXT, REASON_CONTEXT_0};
    use windows::core::PWSTR;

    use super::Power;

    pub fn read() -> Power {
        let mut status = SYSTEM_POWER_STATUS::default();
        // SAFETY: a struct of the right size.
        match unsafe { GetSystemPowerStatus(&mut status) } {
            Ok(()) => super::power_of(status.ACLineStatus, status.BatteryFlag),
            Err(_) => Power { on_mains: true, has_battery: false },
        }
    }

    pub struct Request(HANDLE);

    // SAFETY: the handle of a power request belongs to the process, not to a thread.
    unsafe impl Send for Request {}

    impl Request {
        pub fn new(reason: &str) -> Result<Self, String> {
            let mut text: Vec<u16> = reason.encode_utf16().chain(std::iter::once(0)).collect();
            // POWER_REQUEST_CONTEXT_VERSION is 0.
            let context = REASON_CONTEXT {
                Version: 0,
                Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
                Reason: REASON_CONTEXT_0 { SimpleReasonString: PWSTR(text.as_mut_ptr()) },
            };
            // SAFETY: the text outlives the call, which copies it.
            let request = unsafe { PowerCreateRequest(&context) }.map(Self).map_err(|e| e.to_string())?;
            // SAFETY: the handle just made.
            unsafe { PowerSetRequest(request.0, PowerRequestSystemRequired) }.map_err(|e| e.to_string())?;
            Ok(request)
        }
    }

    impl Drop for Request {
        fn drop(&mut self) {
            // SAFETY: the handle made in `new`, closed once.
            unsafe {
                let _ = PowerClearRequest(self.0, PowerRequestSystemRequired);
                let _ = CloseHandle(self.0);
            }
        }
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use std::ffi::c_void;

    use objc2_foundation::NSString;

    use super::Power;

    #[link(name = "IOKit", kind = "framework")]
    unsafe extern "C" {
        fn IOPMAssertionCreateWithName(kind: *const c_void, level: u32, name: *const c_void, id: *mut u32) -> i32;
        fn IOPMAssertionRelease(id: u32) -> i32;
        fn IOPSGetTimeRemainingEstimate() -> f64;
        fn IOPSCopyPowerSourcesInfo() -> *const c_void;
        fn IOPSCopyPowerSourcesList(info: *const c_void) -> *const c_void;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFArrayGetCount(array: *const c_void) -> isize;
        fn CFRelease(object: *const c_void);
    }

    /// `kIOPSTimeRemainingUnlimited`: the computer runs on mains power.
    const UNLIMITED: f64 = -2.0;
    /// `kIOPMAssertionLevelOn`.
    const ON: u32 = 255;

    pub fn read() -> Power {
        // SAFETY: plain C calls; what the two "Copy" ones answer is released once.
        unsafe {
            let info = IOPSCopyPowerSourcesInfo();
            let list = if info.is_null() { std::ptr::null() } else { IOPSCopyPowerSourcesList(info) };
            let has_battery = !list.is_null() && CFArrayGetCount(list) > 0;
            for object in [list, info] {
                if !object.is_null() {
                    CFRelease(object);
                }
            }
            Power { on_mains: !has_battery || IOPSGetTimeRemainingEstimate() == UNLIMITED, has_battery }
        }
    }

    pub struct Request(u32);

    impl Request {
        pub fn new(reason: &str) -> Result<Self, String> {
            let (kind, name) = (NSString::from_str("PreventUserIdleSystemSleep"), NSString::from_str(reason));
            let mut id = 0;
            // SAFETY: an NSString is a CFString; both live through the call.
            let result =
                unsafe { IOPMAssertionCreateWithName((&raw const *kind).cast(), ON, (&raw const *name).cast(), &mut id) };
            if result == 0 { Ok(Self(id)) } else { Err(format!("IOPMAssertionCreateWithName: {result}")) }
        }
    }

    impl Drop for Request {
        fn drop(&mut self) {
            // SAFETY: the assertion made in `new`, released once.
            unsafe {
                IOPMAssertionRelease(self.0);
            }
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod imp {
    use super::Power;

    pub fn read() -> Power {
        Power { on_mains: true, has_battery: false }
    }

    pub struct Request;

    impl Request {
        pub fn new(_reason: &str) -> Result<Self, String> {
            Err("not on this system".into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_computer_without_a_battery_is_always_on_mains_power() {
        let (mains, battery, desktop) = (
            Power { on_mains: true, has_battery: true },
            Power { on_mains: false, has_battery: true },
            Power { on_mains: true, has_battery: false },
        );
        assert_eq!(power_of(1, 8), mains, "charging");
        assert_eq!(power_of(0, 0), battery);
        assert_eq!(power_of(0, 4), battery, "nearly empty");
        assert_eq!(power_of(1, 128), desktop);
        assert_eq!(power_of(0, 128), desktop);
        assert_eq!(power_of(255, 255), desktop, "nobody knows");
        // Asking changes nothing on the computer.
        let now = read();
        assert!(now.on_mains || now.has_battery);
    }
}
