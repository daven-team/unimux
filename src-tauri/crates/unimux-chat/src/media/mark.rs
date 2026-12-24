//! The mark a system puts on a downloaded file: the `Zone.Identifier` stream of Windows and `com.apple.quarantine` of macOS. A
//! copy without it would open a document from the internet as if the user had written it, so unimux keeps the mark and gives it
//! back to every copy that leaves its store.
use std::io;
use std::path::Path;

/// The longest mark that is kept.
#[cfg(any(windows, target_os = "macos"))]
const MAX_MARK: usize = 4096;

/// The mark of a file of which only is known that it came from the internet.
const PLAIN_MARK: &str = if cfg!(windows) { "[ZoneTransfer]\r\nZoneId=3\r\n" } else { "0081;00000000;unimux;" };

/// The mark of `path`, when it says that the file came from the internet.
pub(super) fn read(path: &Path) -> Option<String> {
    read_raw(path).filter(|mark| cfg!(not(windows)) || is_from_internet(mark))
}

/// Marks `path` with `mark`, or with a plain one.
pub(super) fn write(path: &Path, mark: Option<&str>) -> io::Result<()> {
    write_raw(path, mark.unwrap_or(PLAIN_MARK))
}

/// Whether the disk of `path` can hold a mark, after writing one failed with `error`. FAT and exFAT, as on most USB sticks, and
/// some network shares have no place for it.
#[cfg(windows)]
pub(super) fn can_hold(path: &Path, error: &io::Error) -> bool {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::{ERROR_INVALID_NAME, ERROR_NOT_SUPPORTED, HANDLE};
    use windows::Win32::Storage::FileSystem::GetVolumeInformationByHandleW;
    // Of winnt.h.
    const FILE_NAMED_STREAMS: u32 = 0x0004_0000;
    // The file itself is there already, so it is the name of the stream that is refused.
    let is_refused = |code: u32| error.raw_os_error().is_some_and(|e| e.cast_unsigned() == code);
    if is_refused(ERROR_INVALID_NAME.0) || is_refused(ERROR_NOT_SUPPORTED.0) {
        return false;
    }
    let mut flags = 0;
    let asked = std::fs::File::open(path).is_ok_and(|file| {
        // SAFETY: the handle is open for the time of the call, and the flags are written to a number of this function.
        unsafe { GetVolumeInformationByHandleW(HANDLE(file.as_raw_handle()), None, None, None, Some(&mut flags), None) }.is_ok()
    });
    !asked || flags & FILE_NAMED_STREAMS != 0
}

#[cfg(unix)]
pub(super) fn can_hold(_path: &Path, error: &io::Error) -> bool {
    !error.raw_os_error().is_some_and(|code| code == libc::ENOTSUP || code == libc::EOPNOTSUPP)
}

/// Whether a `Zone.Identifier` names the zone of the internet (3) or the one of untrusted sites (4).
fn is_from_internet(mark: &str) -> bool {
    let zone = |line: &str| {
        let (key, value) = line.split_once('=')?;
        key.trim().eq_ignore_ascii_case("ZoneId").then(|| value.trim().parse::<u32>().ok())?
    };
    mark.lines().find_map(zone).is_some_and(|zone| zone >= 3)
}

#[cfg(windows)]
fn stream(path: &Path) -> std::path::PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(":Zone.Identifier");
    name.into()
}

#[cfg(windows)]
fn read_raw(path: &Path) -> Option<String> {
    use std::io::Read;
    let mut text = Vec::new();
    std::fs::File::open(stream(path)).ok()?.take(MAX_MARK as u64).read_to_end(&mut text).ok()?;
    Some(String::from_utf8_lossy(&text).into_owned())
}

#[cfg(windows)]
fn write_raw(path: &Path, mark: &str) -> io::Result<()> {
    std::fs::write(stream(path), mark)
}

#[cfg(target_os = "macos")]
fn attribute(path: &Path) -> io::Result<std::ffi::CString> {
    use std::os::unix::ffi::OsStrExt;
    std::ffi::CString::new(path.as_os_str().as_bytes()).map_err(io::Error::other)
}

#[cfg(target_os = "macos")]
const QUARANTINE: &std::ffi::CStr = c"com.apple.quarantine";

#[cfg(target_os = "macos")]
fn read_raw(path: &Path) -> Option<String> {
    let path = attribute(path).ok()?;
    let mut value = vec![0u8; MAX_MARK];
    // SAFETY: two strings that end in a zero, and a buffer with its own length.
    let len = unsafe {
        libc::getxattr(path.as_ptr(), QUARANTINE.as_ptr(), value.as_mut_ptr().cast(), value.len(), 0, libc::XATTR_NOFOLLOW)
    };
    value.truncate(usize::try_from(len).ok()?);
    String::from_utf8(value).ok()
}

#[cfg(target_os = "macos")]
fn write_raw(path: &Path, mark: &str) -> io::Result<()> {
    let path = attribute(path)?;
    // SAFETY: two strings that end in a zero, and a value with its own length.
    let done =
        unsafe { libc::setxattr(path.as_ptr(), QUARANTINE.as_ptr(), mark.as_ptr().cast(), mark.len(), 0, libc::XATTR_NOFOLLOW) };
    if done == 0 { Ok(()) } else { Err(io::Error::last_os_error()) }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn read_raw(_path: &Path) -> Option<String> {
    None
}

#[cfg(not(any(windows, target_os = "macos")))]
fn write_raw(_path: &Path, _mark: &str) -> io::Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_zones_of_the_internet_count() {
        for (mark, is_marked) in [
            ("[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://x.example/a\r\n", true),
            ("[ZoneTransfer]\r\nzoneid = 4\r\n", true),
            ("[ZoneTransfer]\r\nZoneId=1\r\n", false),
            ("ZoneId=\r\n", false),
            ("", false),
        ] {
            assert_eq!(is_from_internet(mark), is_marked, "{mark}");
        }
    }

    #[cfg(any(windows, target_os = "macos"))]
    #[test]
    fn a_mark_is_read_back() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.txt");
        std::fs::write(&file, "x").unwrap();
        assert_eq!(read(&file), None);
        write(&file, None).unwrap();
        assert_eq!(read(&file).as_deref(), Some(PLAIN_MARK));
        assert_eq!(std::fs::read(&file).unwrap(), b"x");
        // This disk can, whatever went wrong.
        assert!(can_hold(&file, &io::ErrorKind::PermissionDenied.into()));
    }
}
