//! The start with the system: on Windows a value of the user's `Run` key (which the Task Manager can switch off beside it), on
//! macOS a launch agent. The system is the only place that keeps it.

use std::path::Path;

/// The argument of a start by the system: no window until somebody opens it.
pub const BACKGROUND_ARG: &str = "--background";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Start {
    Off,
    On,
    /// The entry is there, but the user switched it off in the Task Manager.
    TurnedOff,
}

/// Where the entry stands. Tests have one of their own.
#[derive(Debug, Clone)]
pub struct Place {
    /// Windows: the key under HKEY_CURRENT_USER with `Run` and `Explorer\StartupApproved\Run` in it. macOS: the folder of the
    /// launch agents.
    pub root: String,
    /// The value of the installed app, which its uninstaller removes; the name of the launch agent.
    pub name: String,
}

impl Place {
    /// The one the system reads.
    pub fn of_system() -> Self {
        if cfg!(target_os = "macos") {
            let home = std::env::var("HOME").unwrap_or_default();
            Self { root: format!("{home}/Library/LaunchAgents"), name: "com.unimux.app".into() }
        } else {
            Self { root: r"Software\Microsoft\Windows\CurrentVersion".into(), name: "unimux".into() }
        }
    }
}

/// The command line of the `Run` value.
#[cfg_attr(not(windows), allow(dead_code, reason = "Windows only"))]
fn command_line(exe: &Path) -> String {
    format!("\"{}\" {BACKGROUND_ARG}", exe.display())
}

/// Whether the Task Manager lets an entry run: an even first byte, or no mark at all.
#[cfg_attr(not(windows), allow(dead_code, reason = "Windows only"))]
fn is_approved(mark: Option<&[u8]>) -> bool {
    mark.and_then(|mark| mark.first()).is_none_or(|first| first % 2 == 0)
}

/// The launch agent. It starts the app once at the login and never again.
#[cfg_attr(not(target_os = "macos"), allow(dead_code, reason = "macOS only"))]
fn launch_agent(name: &str, exe: &Path) -> String {
    let escaped = |text: &str| text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{}</string>
    <string>{BACKGROUND_ARG}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
</dict>
</plist>
"#,
        escaped(name),
        escaped(&exe.to_string_lossy()),
    )
}

/// What the system says now.
pub fn read(place: &Place) -> Start {
    imp::read(place)
}

/// Writes or removes the entry. Switching it on also lifts what the Task Manager said, because the user just asked for it.
pub fn set(place: &Place, exe: Option<&Path>) -> Result<(), String> {
    imp::set(place, exe)
}

/// An entry that starts another file (the app was installed into another folder since) starts `exe` from now on. Never makes
/// one, and leaves the mark of the Task Manager alone.
pub fn correct(place: &Place, exe: &Path) -> Result<bool, String> {
    imp::correct(place, exe)
}

/// Whether the user may have programs that start with the system.
pub fn is_allowed() -> bool {
    imp::is_allowed()
}

#[cfg(windows)]
mod imp {
    use std::path::Path;

    use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS, WIN32_ERROR};
    use windows::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, REG_ROUTINE_FLAGS, REG_SZ, REG_VALUE_TYPE, RRF_RT_REG_BINARY,
        RRF_RT_REG_DWORD, RRF_RT_REG_SZ, RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW,
    };
    use windows::core::{HSTRING, PCWSTR};

    use super::{Place, Start, command_line, is_approved};

    const POLICIES: &str = r"Software\Microsoft\Windows\CurrentVersion\Policies\Explorer";

    fn run(place: &Place) -> String {
        format!(r"{}\Run", place.root)
    }

    /// Where the Task Manager notes what the user switched off.
    fn marks(place: &Place) -> String {
        format!(r"{}\Explorer\StartupApproved\Run", place.root)
    }

    fn value(root: HKEY, key: &str, name: &str, kind: REG_ROUTINE_FLAGS) -> Option<Vec<u8>> {
        let (key, name) = (HSTRING::from(key), HSTRING::from(name));
        let mut bytes = vec![0u8; 4096];
        let mut size = bytes.len() as u32;
        // SAFETY: the buffer and its size.
        let result = unsafe {
            RegGetValueW(
                root,
                PCWSTR(key.as_ptr()),
                PCWSTR(name.as_ptr()),
                kind,
                None,
                Some(bytes.as_mut_ptr().cast()),
                Some(&mut size),
            )
        };
        bytes.truncate(size as usize);
        (result == ERROR_SUCCESS).then_some(bytes)
    }

    fn text(place: &Place) -> Option<String> {
        let bytes = value(HKEY_CURRENT_USER, &run(place), &place.name, RRF_RT_REG_SZ)?;
        let units: Vec<u16> = bytes.as_chunks::<2>().0.iter().map(|two| u16::from_le_bytes(*two)).collect();
        Some(String::from_utf16_lossy(&units).trim_end_matches('\0').to_string())
    }

    fn done(result: WIN32_ERROR, what: &str) -> Result<(), String> {
        if result == ERROR_SUCCESS { Ok(()) } else { Err(format!("{what}: error {}", result.0)) }
    }

    fn remove(key: &str, name: &str) -> Result<(), String> {
        let (key, name) = (HSTRING::from(key), HSTRING::from(name));
        // SAFETY: two strings that end with a zero.
        let result = unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR(name.as_ptr())) };
        if result == ERROR_FILE_NOT_FOUND { Ok(()) } else { done(result, "RegDeleteKeyValue") }
    }

    fn write(place: &Place, exe: &Path) -> Result<(), String> {
        let (key, name) = (HSTRING::from(run(place)), HSTRING::from(&place.name));
        let line: Vec<u16> = command_line(exe).encode_utf16().chain(std::iter::once(0)).collect();
        let REG_VALUE_TYPE(kind) = REG_SZ;
        // SAFETY: the data and its size in bytes; the key is made when it is not there.
        let result = unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                PCWSTR(key.as_ptr()),
                PCWSTR(name.as_ptr()),
                kind,
                Some(line.as_ptr().cast()),
                (line.len() * 2) as u32,
            )
        };
        done(result, "RegSetKeyValue")
    }

    pub fn read(place: &Place) -> Start {
        if text(place).is_none() {
            Start::Off
        } else if is_approved(value(HKEY_CURRENT_USER, &marks(place), &place.name, RRF_RT_REG_BINARY).as_deref()) {
            Start::On
        } else {
            Start::TurnedOff
        }
    }

    pub fn set(place: &Place, exe: Option<&Path>) -> Result<(), String> {
        match exe {
            Some(exe) => {
                write(place, exe)?;
                remove(&marks(place), &place.name)
            }
            None => remove(&run(place), &place.name),
        }
    }

    pub fn correct(place: &Place, exe: &Path) -> Result<bool, String> {
        if text(place).is_none_or(|line| line.eq_ignore_ascii_case(&command_line(exe))) {
            return Ok(false);
        }
        write(place, exe).map(|()| true)
    }

    pub fn is_allowed() -> bool {
        [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE].into_iter().all(|root| {
            let forbids = value(root, POLICIES, "DisableCurrentUserRun", RRF_RT_REG_DWORD);
            forbids.is_none_or(|bytes| bytes.iter().all(|byte| *byte == 0))
        })
    }

    #[cfg(test)]
    pub mod testing {
        use windows::Win32::System::Registry::{REG_BINARY, RegDeleteTreeW};

        use super::*;

        pub fn mark(place: &Place, bytes: &[u8]) {
            let (key, name) = (HSTRING::from(marks(place)), HSTRING::from(&place.name));
            // SAFETY: the bytes and their count.
            let result = unsafe {
                RegSetKeyValueW(
                    HKEY_CURRENT_USER,
                    PCWSTR(key.as_ptr()),
                    PCWSTR(name.as_ptr()),
                    REG_BINARY.0,
                    Some(bytes.as_ptr().cast()),
                    bytes.len() as u32,
                )
            };
            assert_eq!(result, ERROR_SUCCESS);
        }

        pub fn line(place: &Place) -> Option<String> {
            text(place)
        }

        pub fn forget(place: &Place) {
            let key = HSTRING::from(&place.root);
            // SAFETY: a key of this test alone, with everything in it.
            unsafe {
                let _ = RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()));
            }
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use std::path::{Path, PathBuf};

    use super::{Place, Start, launch_agent};

    fn file(place: &Place) -> PathBuf {
        Path::new(&place.root).join(format!("{}.plist", place.name))
    }

    pub fn read(place: &Place) -> Start {
        if file(place).is_file() { Start::On } else { Start::Off }
    }

    pub fn set(place: &Place, exe: Option<&Path>) -> Result<(), String> {
        let file = file(place);
        let result = match exe {
            Some(exe) => {
                std::fs::create_dir_all(&place.root).and_then(|()| std::fs::write(&file, launch_agent(&place.name, exe)))
            }
            None => match std::fs::remove_file(&file) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                removed => removed,
            },
        };
        result.map_err(|e| format!("{}: {e}", file.display()))
    }

    pub fn correct(place: &Place, exe: &Path) -> Result<bool, String> {
        match std::fs::read_to_string(file(place)) {
            Ok(text) if text != launch_agent(&place.name, exe) => set(place, Some(exe)).map(|()| true),
            _ => Ok(false),
        }
    }

    pub fn is_allowed() -> bool {
        cfg!(target_os = "macos")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A place of this test alone, gone at its end also when it fails.
    struct Own {
        place: Place,
        #[cfg(not(windows))]
        _dir: tempfile::TempDir,
    }

    impl Own {
        fn new() -> Self {
            #[cfg(windows)]
            {
                let id = format!(
                    "{}-{:?}",
                    std::process::id(),
                    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
                );
                Self { place: Place { root: format!(r"Software\unimux-test-{id}"), name: "unimux".into() } }
            }
            #[cfg(not(windows))]
            {
                let dir = tempfile::tempdir().unwrap();
                Self {
                    place: Place { root: dir.path().to_string_lossy().into_owned(), name: "com.unimux.test".into() },
                    _dir: dir,
                }
            }
        }
    }

    #[cfg(windows)]
    impl Drop for Own {
        fn drop(&mut self) {
            imp::testing::forget(&self.place);
        }
    }

    #[test]
    fn the_entry_is_the_one_the_uninstaller_removes() {
        let place = Place::of_system();
        if cfg!(windows) {
            assert_eq!(place.root, r"Software\Microsoft\Windows\CurrentVersion");
            assert_eq!(place.name, "unimux");
        }
        let exe = Path::new(r"C:\Users\Jan Nowak\AppData\Local\unimux\unimux.exe");
        assert_eq!(command_line(exe), r#""C:\Users\Jan Nowak\AppData\Local\unimux\unimux.exe" --background"#);
    }

    #[test]
    fn the_task_manager_marks_what_it_switched_off_with_an_odd_byte() {
        assert!(is_approved(None) && is_approved(Some(&[])));
        assert!(is_approved(Some(&[2, 0, 0, 0])) && is_approved(Some(&[6, 0, 0, 0])));
        assert!(!is_approved(Some(&[3, 0, 0, 0, 1, 2])) && !is_approved(Some(&[7, 0])));
    }

    #[test]
    fn a_launch_agent_starts_the_app_once_without_a_window() {
        let text = launch_agent("com.unimux.app", Path::new("/Applications/R&D <x>/unimux.app/Contents/MacOS/unimux"));
        assert!(text.contains(
            "<string>/Applications/R&amp;D &lt;x&gt;/unimux.app/Contents/MacOS/unimux</string>\n    <string>--background</string>"
        ));
        assert!(text.contains("<key>RunAtLoad</key>\n  <true/>") && !text.contains("KeepAlive"));
    }

    #[test]
    fn it_is_written_read_corrected_and_removed() {
        let own = Own::new();
        let place = &own.place;
        let (old, new) = (Path::new(r"C:\old\unimux.exe"), Path::new(r"C:\new\unimux.exe"));
        assert_eq!(read(place), Start::Off);
        assert_eq!(correct(place, new), Ok(false), "nobody asked for one");
        assert_eq!(read(place), Start::Off);
        set(place, None).unwrap();
        set(place, Some(old)).unwrap();
        assert_eq!(read(place), Start::On);
        assert_eq!(correct(place, old), Ok(false));
        assert_eq!(correct(place, new), Ok(true));
        #[cfg(windows)]
        {
            assert_eq!(imp::testing::line(place), Some(command_line(new)));
            imp::testing::mark(place, &[3, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8]);
            assert_eq!(read(place), Start::TurnedOff);
            assert_eq!(correct(place, old), Ok(true));
            assert_eq!(read(place), Start::TurnedOff, "only the user switches it on again");
            set(place, Some(new)).unwrap();
            assert_eq!(read(place), Start::On);
        }
        set(place, None).unwrap();
        assert_eq!(read(place), Start::Off);
    }
}
