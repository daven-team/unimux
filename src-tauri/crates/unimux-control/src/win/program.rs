//! Which programs have windows, and what kind of program one is: its path, what its file says, its rights.

use std::collections::HashMap;
use std::path::Path;

use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, LPARAM, RECT};
use windows::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
use windows::Win32::Security::{
    GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, TOKEN_ELEVATION_TYPE, TOKEN_MANDATORY_LABEL, TOKEN_QUERY,
    TokenElevationType, TokenElevationTypeFull, TokenIntegrityLevel,
};
use windows::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW};
use windows::Win32::Storage::Packaging::Appx::{GetApplicationUserModelId, GetPackageFamilyName};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, RRF_RT_REG_SZ, RegCloseKey, RegEnumKeyExW, RegGetValueW, RegOpenKeyExW,
};
use windows::Win32::System::RemoteDesktop::{
    WTS_CONNECTSTATE_CLASS, WTS_CURRENT_SESSION, WTS_SESSIONSTATE_UNLOCK, WTSActive, WTSFreeMemory, WTSINFOEXW,
    WTSQuerySessionInformationW, WTSSessionInfoEx,
};
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetProcessTimes, OpenProcess, OpenProcessToken, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    QueryFullProcessImageNameW,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumChildWindows, EnumWindows, GA_ROOTOWNER, GWL_EXSTYLE, GWL_STYLE, GetAncestor, GetClassNameW, GetForegroundWindow,
    GetWindowLongW, GetWindowRect, GetWindowThreadProcessId, InternalGetWindowText, IsHungAppWindow, IsIconic, IsWindow,
    IsWindowVisible, SMTO_ABORTIFHUNG, SPI_GETSCREENSAVERRUNNING, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS, SendMessageTimeoutW,
    SystemParametersInfoW, WM_NULL, WS_DISABLED, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
};
use windows::core::{BOOL, PCWSTR, PWSTR, w};

use super::{Hwnd, Rect, wide};
use crate::helper::Scope;
use crate::policy::{self, Facts, Group};

/// The frame of an app of the Store: the app itself is the process of a window inside of it.
const APP_FRAME: &str = "ApplicationFrameWindow";
const APP_CORE: &str = "Windows.UI.Core.CoreWindow";

/// A program with everything the policy asks for.
#[derive(Debug, Clone, PartialEq)]
pub struct Known {
    pub pid: u32,
    pub key: String,
    pub name: String,
    pub group: Group,
    /// Its file, when the name does not say it.
    pub file: Option<String>,
    /// Its folder, when it is none where programs are installed for everybody.
    pub folder: Option<String>,
}

pub struct Programs {
    scope: Scope,
    /// The process of the app.
    app: u32,
    own_path: Option<String>,
    own_rights: u32,
    /// What the files say, by path: they do not change while the helper runs.
    files: HashMap<String, FileNames>,
    /// The browsers Windows knows about, by path: also the ones no list of names has.
    browsers: Vec<String>,
}

#[derive(Debug, Clone, Default)]
struct FileNames {
    description: Option<String>,
    product: Option<String>,
    original: Option<String>,
}

impl Programs {
    pub fn new(scope: Scope, app: u32) -> Self {
        let own_path = std::env::current_exe().ok().map(|path| path.to_string_lossy().to_lowercase());
        // SAFETY: the pseudo handle of this process needs no closing.
        let own_rights = rights(unsafe { GetCurrentProcess() }).map_or(0, |rights| rights.level);
        Self { scope, app, own_path, own_rights, files: HashMap::new(), browsers: browsers() }
    }

    /// Whether this program exists for the control at all.
    pub fn is_in_scope(&self, path: Option<&str>) -> bool {
        let Scope::Only(programs) = &self.scope else { return true };
        let same = |a: &str, b: &Path| a.replace('/', "\\").eq_ignore_ascii_case(&b.to_string_lossy().replace('/', "\\"));
        path.is_some_and(|path| programs.iter().any(|program| same(path, program)))
    }

    pub fn scope(&self) -> &Scope {
        &self.scope
    }

    /// The program of a window, with the group of just this window; None when it is out of the scope.
    pub fn of_window(&mut self, window: Hwnd) -> Option<Known> {
        let class = class_of(window);
        let mut pid = pid_of(window);
        if class == APP_FRAME {
            pid = core_window(window).map(pid_of).unwrap_or(0);
        }
        self.of_process(pid, &class)
    }

    pub fn of_process(&mut self, pid: u32, class: &str) -> Option<Known> {
        let facts = self.facts(pid, class);
        self.is_in_scope(facts.path.as_deref()).then(|| self.known(pid, facts))
    }

    /// What may be done with something another process draws inside of the window of `host`. The user allowed one program: only
    /// that program itself counts, and the web view it started for its own window. None for everything else.
    pub fn part(&mut self, pid: u32, host: &Known) -> Option<Group> {
        if pid == host.pid {
            return Some(host.group);
        }
        let facts = self.facts(pid, "");
        if facts.is_embedded_browser() {
            return self.is_started_by(pid, host).then_some(host.group);
        }
        if !self.is_in_scope(facts.path.as_deref()) {
            return None;
        }
        let known = self.known(pid, facts);
        (!host.key.is_empty() && known.key == host.key && !matches!(known.group, Group::Never(_))).then_some(known.group)
    }

    /// Whether a process of the program `host` started this one, over any number of steps.
    fn is_started_by(&mut self, pid: u32, host: &Known) -> bool {
        let parents = parents();
        let mut at = pid;
        for _ in 0..8 {
            let Some(parent) = parents.get(&at).copied().filter(|parent| *parent != 0 && *parent != at) else { return false };
            // Numbers are used again: a parent is older than its child.
            let (Some(older), Some(younger)) = (started_at(parent), started_at(at)) else { return false };
            if older > younger {
                return false;
            }
            if parent == host.pid {
                return true;
            }
            let facts = self.facts(parent, "");
            if !facts.is_embedded_browser() {
                return !host.key.is_empty() && self.known(parent, facts).key == host.key;
            }
            at = parent;
        }
        false
    }

    fn facts(&self, pid: u32, class: &str) -> Facts {
        let mut facts =
            Facts { class: class.to_string(), is_own: pid == self.app || pid == std::process::id(), ..Facts::default() };
        let process = Process::open(pid);
        if let Some(process) = &process {
            facts.path = process.path();
            facts.package = process.package();
            facts.app = facts.package.as_ref().and_then(|_| process.app());
            // Rights nobody may ask about are more rights than ours.
            facts.is_elevated = rights(process.0).is_none_or(|rights| rights.is_full || rights.level > self.own_rights);
        }
        facts
    }

    /// The program of a file that may not run yet.
    pub fn of_file(&mut self, path: &str) -> Known {
        self.known(0, Facts { path: Some(path.to_string()), ..Facts::default() })
    }

    /// An app of the Store that may not run yet, by its id (`Family!App`): the one it has while it runs.
    pub fn of_app(&mut self, id: &str, name: &str) -> Known {
        let package = id.split('!').next().unwrap_or(id);
        // The real path has the version in it, and the package says as much.
        let path = format!("{}.exe", package.split('_').next().unwrap_or(package));
        self.known(
            0,
            Facts {
                path: Some(path),
                package: Some(package.to_string()),
                app: Some(id.to_string()),
                description: Some(name.to_string()),
                ..Facts::default()
            },
        )
    }

    fn known(&mut self, pid: u32, mut facts: Facts) -> Known {
        if let Some(path) = &facts.path {
            facts.is_own |= self.own_path.as_deref() == Some(path.to_lowercase().as_str());
            let names = self.files.entry(path.clone()).or_insert_with(|| file_names(path)).clone();
            facts.description = facts.description.or(names.description);
            (facts.product, facts.original) = (names.product, names.original);
        }
        let system = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
        let folder = facts.path.as_deref().filter(|_| facts.package.is_none());
        let folder = folder.and_then(|path| policy::strange_folder(path, &system));
        // What a developer named for the control is known.
        facts.is_strange = folder.is_some() && !matches!(self.scope, Scope::Only(_));
        facts.is_browser = facts.path.as_ref().is_some_and(|path| self.browsers.contains(&path.to_lowercase()));
        let name = facts.name();
        let file = facts.file().filter(|file| !name.eq_ignore_ascii_case(policy::file_stem(file)));
        Known {
            pid,
            key: facts.key().unwrap_or_default(),
            name: if name.is_empty() { "?".into() } else { name },
            group: policy::group(&facts),
            file,
            folder,
        }
    }
}

struct Process(HANDLE);

impl Process {
    fn open(pid: u32) -> Option<Self> {
        if pid == 0 {
            return None;
        }
        // SAFETY: a plain call; the handle is closed on drop.
        unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok().map(Self)
    }

    fn path(&self) -> Option<String> {
        let mut buffer = vec![0u16; 32_768];
        let mut length = buffer.len() as u32;
        // SAFETY: `length` says how much room the buffer has.
        unsafe { QueryFullProcessImageNameW(self.0, PROCESS_NAME_WIN32, PWSTR(buffer.as_mut_ptr()), &mut length) }.ok()?;
        Some(String::from_utf16_lossy(&buffer[..length as usize]))
    }

    fn package(&self) -> Option<String> {
        let mut buffer = [0u16; 256];
        let mut length = buffer.len() as u32;
        // SAFETY: as in `path`; the length counts the zero at the end.
        unsafe { GetPackageFamilyName(self.0, &mut length, Some(PWSTR(buffer.as_mut_ptr()))) }.ok().ok()?;
        Some(String::from_utf16_lossy(&buffer[..(length as usize).saturating_sub(1)])).filter(|name| !name.is_empty())
    }
}

impl Process {
    /// The app of the package that runs in it.
    fn app(&self) -> Option<String> {
        let mut buffer = [0u16; 512];
        let mut length = buffer.len() as u32;
        // SAFETY: as in `path`; the length counts the zero at the end.
        unsafe { GetApplicationUserModelId(self.0, &mut length, Some(PWSTR(buffer.as_mut_ptr()))) }.ok().ok()?;
        Some(String::from_utf16_lossy(&buffer[..(length as usize).saturating_sub(1)])).filter(|id| id.contains('!'))
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        // SAFETY: our own handle.
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

/// Which process started which.
fn parents() -> HashMap<u32, u32> {
    let mut parents = HashMap::new();
    // SAFETY: a snapshot walked with the documented calls; the handle is closed.
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return parents };
        let mut entry = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut more = Process32FirstW(snapshot, &mut entry).is_ok();
        while more {
            parents.insert(entry.th32ProcessID, entry.th32ParentProcessID);
            more = Process32NextW(snapshot, &mut entry).is_ok();
        }
        let _ = CloseHandle(snapshot);
    }
    parents
}

fn started_at(pid: u32) -> Option<u64> {
    let process = Process::open(pid)?;
    let (mut started, mut ended, mut kernel, mut user) = Default::default();
    // SAFETY: a plain query.
    unsafe { GetProcessTimes(process.0, &mut started, &mut ended, &mut kernel, &mut user) }.ok()?;
    Some(u64::from(started.dwHighDateTime) << 32 | u64::from(started.dwLowDateTime))
}

struct Rights {
    /// The integrity level: 0x2000 for an ordinary program, 0x3000 for an administrator.
    level: u32,
    /// Started with "Run as administrator".
    is_full: bool,
}

fn rights(process: HANDLE) -> Option<Rights> {
    // SAFETY: the buffers are as large as given, the token is closed, the SID lies inside of the buffer that is still alive.
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(process, TOKEN_QUERY, &mut token).ok()?;
        let read = || {
            let mut kind = TOKEN_ELEVATION_TYPE::default();
            let mut used = 0;
            GetTokenInformation(token, TokenElevationType, Some((&raw mut kind).cast()), size_of_val(&kind) as u32, &mut used)
                .ok()?;
            let mut buffer = [0u64; 32];
            GetTokenInformation(
                token,
                TokenIntegrityLevel,
                Some(buffer.as_mut_ptr().cast()),
                size_of_val(&buffer) as u32,
                &mut used,
            )
            .ok()?;
            let sid = (*buffer.as_ptr().cast::<TOKEN_MANDATORY_LABEL>()).Label.Sid;
            let count = *GetSidSubAuthorityCount(sid);
            let level = *GetSidSubAuthority(sid, u32::from(count).checked_sub(1)?);
            Some(Rights { level, is_full: kind == TokenElevationTypeFull })
        };
        let rights = read();
        let _ = CloseHandle(token);
        rights
    }
}

/// Every program that told Windows it is a browser: the list `Default apps` is made of.
fn browsers() -> Vec<String> {
    const LIST: &str = r"SOFTWARE\Clients\StartMenuInternet";
    let mut out = Vec::new();
    for root in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
        let mut key = HKEY::default();
        // SAFETY: read only; the buffers bring their length, and the key is closed.
        unsafe {
            if RegOpenKeyExW(root, PCWSTR(wide(LIST).as_ptr()), None, KEY_READ, &mut key).is_err() {
                continue;
            }
            for at in 0.. {
                let mut name = [0u16; 256];
                let mut length = name.len() as u32;
                if RegEnumKeyExW(key, at, Some(PWSTR(name.as_mut_ptr())), &mut length, None, None, None, None).is_err() {
                    break;
                }
                let command = format!(r"{}\shell\open\command", String::from_utf16_lossy(&name[..length as usize]));
                let mut value = [0u16; 2048];
                let mut size = size_of_val(&value) as u32;
                let to = Some(value.as_mut_ptr().cast());
                if RegGetValueW(key, PCWSTR(wide(&command).as_ptr()), None, RRF_RT_REG_SZ, None, to, Some(&mut size)).is_ok() {
                    let value = String::from_utf16_lossy(&value[..(size as usize / 2).saturating_sub(1)]).to_lowercase();
                    let path = value.trim().strip_prefix('"').and_then(|rest| rest.split('"').next()).unwrap_or(value.trim());
                    out.push(path.to_string());
                }
            }
            let _ = RegCloseKey(key);
        }
    }
    out
}

/// What a program file says about itself.
fn file_names(path: &str) -> FileNames {
    let read = || {
        let file = wide(path);
        // SAFETY: the block is as large as Windows asked for, and what it points to is read while it lives.
        unsafe {
            let size = GetFileVersionInfoSizeW(PCWSTR(file.as_ptr()), None);
            if size == 0 {
                return None;
            }
            let mut block = vec![0u8; size as usize];
            GetFileVersionInfoW(PCWSTR(file.as_ptr()), None, size, block.as_mut_ptr().cast()).ok()?;
            let mut at = std::ptr::null_mut();
            let mut length = 0;
            let languages = VerQueryValueW(block.as_ptr().cast(), w!("\\VarFileInfo\\Translation"), &mut at, &mut length);
            let mut tables = vec![(0x409u16, 0x4b0u16), (0x409, 0x4e4), (0, 0x4b0)];
            if languages.as_bool() && length >= 4 {
                let first = std::slice::from_raw_parts(at.cast::<u16>(), 2);
                tables.insert(0, (first[0], first[1]));
            }
            let read = |name: &str| {
                tables.iter().find_map(|(language, page)| {
                    let what = wide(&format!("\\StringFileInfo\\{language:04x}{page:04x}\\{name}"));
                    let (mut at, mut length) = (std::ptr::null_mut(), 0);
                    if !VerQueryValueW(block.as_ptr().cast(), PCWSTR(what.as_ptr()), &mut at, &mut length).as_bool()
                        || length == 0
                    {
                        return None;
                    }
                    let text = String::from_utf16_lossy(std::slice::from_raw_parts(at.cast::<u16>(), length as usize));
                    Some(text.trim_matches(['\0', ' ']).to_string()).filter(|text| !text.is_empty())
                })
            };
            Some(FileNames {
                description: read("FileDescription"),
                product: read("ProductName"),
                original: read("OriginalFilename"),
            })
        }
    };
    read().unwrap_or_default()
}

pub fn class_of(window: Hwnd) -> String {
    let mut buffer = [0u16; 256];
    // SAFETY: the buffer brings its length.
    let length = unsafe { GetClassNameW(window.raw(), &mut buffer) };
    String::from_utf16_lossy(&buffer[..length.max(0) as usize])
}

/// The title as Windows keeps it: a program that hangs is not asked.
pub fn title_of(window: Hwnd) -> String {
    let mut buffer = [0u16; 512];
    // SAFETY: the buffer brings its length.
    let length = unsafe { InternalGetWindowText(window.raw(), &mut buffer) };
    String::from_utf16_lossy(&buffer[..length.max(0) as usize])
}

pub fn pid_of(window: Hwnd) -> u32 {
    let mut pid = 0;
    // SAFETY: a plain query.
    unsafe { GetWindowThreadProcessId(window.raw(), Some(&mut pid)) };
    pid
}

pub fn exists(window: Hwnd) -> bool {
    // SAFETY: a plain query.
    unsafe { IsWindow(Some(window.raw())) }.as_bool()
}

/// Whether the user works in this window right now, or in one that belongs to it.
pub fn is_front(window: Hwnd) -> bool {
    // SAFETY: plain queries.
    let front = unsafe { GetForegroundWindow() };
    let owner = unsafe { GetAncestor(front, GA_ROOTOWNER) };
    [front, owner].into_iter().any(|front| !front.is_invalid() && Hwnd::from(front) == window)
}

pub fn is_minimized(window: Hwnd) -> bool {
    // SAFETY: a plain query.
    unsafe { IsIconic(window.raw()) }.as_bool()
}

pub fn rect_of(window: Hwnd) -> Option<Rect> {
    let mut rect = RECT::default();
    // SAFETY: a plain query.
    unsafe { GetWindowRect(window.raw(), &mut rect) }.ok()?;
    Some(rect.into())
}

/// Whether the program takes messages: everything else that asks a window would wait for one that hangs.
pub fn responds(window: Hwnd) -> bool {
    // SAFETY: an empty message with a limit.
    unsafe {
        !IsHungAppWindow(window.raw()).as_bool()
            && SendMessageTimeoutW(window.raw(), WM_NULL, Default::default(), Default::default(), SMTO_ABORTIFHUNG, 1500, None).0
                != 0
    }
}

fn is_cloaked(window: Hwnd) -> bool {
    let mut cloaked = 0u32;
    // SAFETY: the attribute is a DWORD.
    let read = unsafe { DwmGetWindowAttribute(window.raw(), DWMWA_CLOAKED, (&raw mut cloaked).cast(), 4) };
    read.is_ok() && cloaked != 0
}

unsafe extern "system" fn collect(window: HWND, out: LPARAM) -> BOOL {
    // SAFETY: `out` is the vector of the caller, which waits for the enumeration.
    unsafe { (*(out.0 as *mut Vec<Hwnd>)).push(window.into()) };
    BOOL(1)
}

/// The visible windows of the desktop of this process, from front to back.
pub fn windows() -> Vec<Hwnd> {
    let mut all: Vec<Hwnd> = Vec::new();
    // SAFETY: the callback only runs during the call.
    unsafe {
        let _ = EnumWindows(Some(collect), LPARAM(&raw mut all as isize));
    }
    all.retain(|window| is_showing(*window));
    all
}

/// Visible, and on the virtual desktop of the user.
pub fn is_showing(window: Hwnd) -> bool {
    // SAFETY: a plain query.
    unsafe { IsWindowVisible(window.raw()) }.as_bool() && !is_cloaked(window)
}

/// Whether a window is one the user would name, and no tip, menu or helper of a program.
pub fn is_main(window: Hwnd) -> bool {
    // SAFETY: a plain query.
    let style = unsafe { GetWindowLongW(window.raw(), GWL_EXSTYLE) } as u32;
    let is_tool = style & WS_EX_TOOLWINDOW.0 != 0 && style & WS_EX_APPWINDOW.0 == 0;
    !is_tool
        && !matches!(class_of(window).as_str(), "#32768" | "Progman" | "WorkerW")
        && rect_of(window).is_some_and(|rect| !rect.is_empty())
}

/// Whether a window takes input: one behind an open question does not.
pub fn is_enabled(window: Hwnd) -> bool {
    // SAFETY: a plain query.
    let style = unsafe { GetWindowLongW(window.raw(), GWL_STYLE) } as u32;
    style & WS_DISABLED.0 == 0
}

/// How many windows are inside of a window.
pub fn parts_of(window: Hwnd) -> usize {
    children_of(window).len()
}

fn core_window(frame: Hwnd) -> Option<Hwnd> {
    children_of(frame).into_iter().find(|child| class_of(*child) == APP_CORE)
}

/// Another process that draws inside of a window.
pub struct Guest {
    pub pid: u32,
    /// Where it is on the screen, as far as it lies in the window.
    pub place: Rect,
    /// It takes messages. One that does not is left out by UI Automation, without a word.
    pub responds: bool,
}

/// The visible windows of other processes or other threads inside of a window. Windows itself is asked, and no program.
pub fn guests_of(window: Hwnd) -> Vec<Guest> {
    let thread = |window: Hwnd| {
        let mut pid = 0;
        // SAFETY: a plain query.
        (unsafe { GetWindowThreadProcessId(window.raw(), Some(&mut pid)) }, pid)
    };
    let whole = rect_of(window).unwrap_or_default();
    let mut threads: HashMap<u32, bool> = HashMap::from([(thread(window).0, true)]);
    let mut guests = Vec::new();
    for child in children_of(window) {
        let (thread, pid) = thread(child);
        let place = rect_of(child).unwrap_or_default().within(whole);
        // SAFETY: a plain query.
        if threads.get(&thread) == Some(&true) && pid == pid_of(window)
            || place.is_empty()
            || !unsafe { IsWindowVisible(child.raw()) }.as_bool()
        {
            continue;
        }
        let responds = *threads.entry(thread).or_insert_with(|| responds(child));
        guests.push(Guest { pid, place, responds });
    }
    guests
}

/// Whether the app that started this helper is the same program, and the process the first line names. Anybody could start the
/// file with the flag and talk to it, without any of the questions the app asks.
pub fn is_started_by_app(app: u32) -> bool {
    let own = std::process::id();
    let path = |pid| Process::open(pid).and_then(|process| process.path()).map(|path| path.to_lowercase());
    let is_older = started_at(app).zip(started_at(own)).is_some_and(|(app, own)| app <= own);
    parents().get(&own) == Some(&app) && is_older && path(app).is_some() && path(app) == path(own)
}

fn children_of(window: Hwnd) -> Vec<Hwnd> {
    let mut children: Vec<Hwnd> = Vec::new();
    // SAFETY: the callback only runs during the call.
    unsafe {
        let _ = EnumChildWindows(Some(window.raw()), Some(collect), LPARAM(&raw mut children as isize));
    }
    children
}

/// Whether nobody can be at the computer: the user locked it, is signed out or on another one, or a screen saver runs. What
/// Windows does not say counts as locked.
pub fn is_locked() -> bool {
    !is_present(session()) || has_screen_saver()
}

/// What Windows says about the session: who uses it, and whether it is locked.
type SessionSaid = Option<(WTS_CONNECTSTATE_CLASS, u32)>;

fn is_present(said: SessionSaid) -> bool {
    said == Some((WTSActive, WTS_SESSIONSTATE_UNLOCK))
}

fn has_screen_saver() -> bool {
    let mut runs = BOOL(0);
    // SAFETY: Windows writes one BOOL there.
    let read = unsafe {
        SystemParametersInfoW(SPI_GETSCREENSAVERRUNNING, 0, Some((&raw mut runs).cast()), SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0))
    };
    read.is_err() || runs.as_bool()
}

fn session() -> SessionSaid {
    // SAFETY: the block is read while it lives and freed after.
    unsafe {
        let mut block = PWSTR::null();
        let mut length = 0;
        if WTSQuerySessionInformationW(None, WTS_CURRENT_SESSION, WTSSessionInfoEx, &mut block, &mut length).is_err() {
            return None;
        }
        let said = (length as usize >= size_of::<WTSINFOEXW>()).then(|| &*block.0.cast::<WTSINFOEXW>());
        let said = said.filter(|info| info.Level == 1).map(|info| {
            let level = info.Data.WTSInfoExLevel1;
            (level.SessionState, level.SessionFlags as u32)
        });
        WTSFreeMemory(block.0.cast());
        said
    }
}

#[cfg(test)]
mod tests {
    use windows::Win32::System::RemoteDesktop::{WTS_SESSIONSTATE_LOCK, WTSConnected, WTSDisconnected};

    use super::*;

    #[test]
    fn only_a_session_somebody_uses_is_no_locked_one() {
        assert!(is_present(Some((WTSActive, WTS_SESSIONSTATE_UNLOCK))));
        for said in [
            None,
            Some((WTSActive, WTS_SESSIONSTATE_LOCK)),
            // `WTS_SESSIONSTATE_UNKNOWN`.
            Some((WTSActive, u32::MAX)),
            Some((WTSDisconnected, WTS_SESSIONSTATE_UNLOCK)),
            Some((WTSConnected, WTS_SESSIONSTATE_UNLOCK)),
        ] {
            assert!(!is_present(said), "{said:?}");
        }
    }
}
