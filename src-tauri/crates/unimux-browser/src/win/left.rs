//! What a browser leaves behind when it breaks. A file that nobody has answered yet lies in the folder for such files of the user,
//! where every program has its own: only one that our browser had open is ours. Its name is kept with the profile, so it is found
//! also when the app broke too.

use std::fs::{self, OpenOptions};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::AsRawHandle;
use std::path::Path;
use std::time::Duration;

use windows::Win32::Foundation::HANDLE;
use windows::Win32::System::IO::IO_STATUS_BLOCK;

#[link(name = "ntdll")]
unsafe extern "system" {
    fn NtQueryInformationFile(file: HANDLE, status: *mut IO_STATUS_BLOCK, to: *mut usize, length: u32, class: i32) -> i32;
}

/// The processes that have a file open.
const FILE_PROCESS_IDS: i32 = 47;
const NAMES: &str = "unimux-left";
/// A file that is asked about now began a moment ago.
const NEW: Duration = Duration::from_secs(60);

/// As the browser names it: `942cc4b8-164f-4763-b3d3-830d198401ff.tmp`.
fn is_name(name: &str) -> bool {
    let parts: Vec<_> = name.strip_suffix(".tmp").unwrap_or_default().split('-').collect();
    parts.iter().map(|part| part.len()).eq([8, 4, 4, 4, 12]) && parts.concat().bytes().all(|b| b.is_ascii_hexdigit())
}

fn is_open_in(path: &Path, process: u32) -> bool {
    // Only to ask about it: the browser goes on writing.
    let Ok(file) = OpenOptions::new().access_mode(0x80).share_mode(7).open(path) else { return false };
    let mut room = [0usize; 64];
    // SAFETY: a live handle and a room of the length that is said. It begins with the count, and each number has its own place.
    let code = unsafe {
        NtQueryInformationFile(
            HANDLE(file.as_raw_handle()),
            &mut IO_STATUS_BLOCK::default(),
            room.as_mut_ptr(),
            size_of_val(&room) as u32,
            FILE_PROCESS_IDS,
        )
    };
    let count = room[0] as u32 as usize;
    code >= 0 && room[1..].iter().take(count).any(|one| *one == process as usize)
}

/// Keeps the names of the files in `beside` that `process` writes now.
pub fn note(folder: &Path, beside: &Path, process: u32) {
    let mut names = noted(folder);
    let is_new =
        |one: &fs::DirEntry| one.metadata().and_then(|of| of.created()).is_ok_and(|at| at.elapsed().is_ok_and(|ago| ago < NEW));
    for one in fs::read_dir(beside).into_iter().flatten().flatten() {
        let Ok(name) = one.file_name().into_string() else { continue };
        if is_name(&name) && !names.contains(&name) && is_new(&one) && is_open_in(&one.path(), process) {
            names.push(name);
        }
    }
    write(folder, &names);
}

fn noted(folder: &Path) -> Vec<String> {
    let names = fs::read_to_string(folder.join(NAMES)).unwrap_or_default();
    names.lines().filter(|name| is_name(name)).map(String::from).collect()
}

fn write(folder: &Path, names: &[String]) {
    _ = if names.is_empty() { fs::remove_file(folder.join(NAMES)) } else { fs::write(folder.join(NAMES), names.join("\n")) };
}

/// Takes away what was noted, once the browser ended. What is still open waits for the next time.
pub fn clean(folder: &Path, beside: &Path) {
    let mut names = noted(folder);
    names.retain(|name| {
        let path = beside.join(name);
        fs::remove_file(&path).is_err() && path.exists()
    });
    write(folder, &names);
}

#[cfg(test)]
mod tests {
    use std::fs::File;

    use super::*;

    #[test]
    fn only_what_the_browser_had_open_is_taken_away() {
        let (folder, beside) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let names = [
            "942cc4b8-164f-4763-b3d3-830d198401ff.tmp",
            // Of another program: nobody of ours has it open.
            "ff09ea0e-d723-454a-bad2-2f8e6bb74d54.tmp",
            "notes.tmp",
        ];
        let open = names.map(|name| File::create(beside.path().join(name)).unwrap());
        let [ours, theirs, notes] = open;
        drop(theirs);
        note(folder.path(), beside.path(), std::process::id() + 1);
        assert_eq!(noted(folder.path()), [""; 0]);
        note(folder.path(), beside.path(), std::process::id());
        note(folder.path(), beside.path(), std::process::id());
        assert_eq!(noted(folder.path()), names[..1]);
        drop((ours, notes));
        clean(folder.path(), beside.path());
        assert_eq!(names.map(|name| beside.path().join(name).exists()), [false, true, true]);
        assert!(!folder.path().join(NAMES).exists());
        // Somebody else wrote the list.
        fs::write(folder.path().join(NAMES), "..\\notes.tmp\nnotes.tmp\n").unwrap();
        clean(folder.path(), beside.path());
        assert!(beside.path().join("notes.tmp").exists());
    }
}
