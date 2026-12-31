//! The checks. They run on the desktop of their own, one after the other, each with its own program and helper.

use std::io::Write;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use futures::future::BoxFuture;
use tokio_util::sync::CancellationToken;
use unimux_control::model::{Barred, PictureProblem};
use unimux_control::{
    Action, Actor, Area, Ask, Control, ControlError, ControlOptions, ControlState, Direction, Ended, Outcome, Phase, Picture,
    Question, Said, Scope, Step, StepKind, Target, Why,
};
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT, WPARAM};
use windows::Win32::Graphics::Dwm::{DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute};
use windows::Win32::Graphics::Imaging::{
    CLSID_WICImagingFactory, GUID_WICPixelFormat32bppBGR, IWICImagingFactory, WICBitmapDitherTypeNone,
    WICBitmapPaletteTypeCustom, WICDecodeMetadataCacheOnDemand,
};
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS_EX};
use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE, TerminateProcess};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, FindWindowW, GWL_STYLE, GetClassNameW, GetDlgItem, GetForegroundWindow, GetWindowLongW, GetWindowRect,
    GetWindowThreadProcessId, HWND_TOP, IsIconic, IsWindowVisible, PostMessageW, SMTO_NORMAL, SWP_FRAMECHANGED, SWP_NOACTIVATE,
    SendMessageTimeoutW, SetParent, SetWindowLongW, SetWindowPos, WM_APP, WM_SETTEXT, WS_CHILD, WS_DISABLED, WS_VISIBLE,
};
use windows::core::{BOOL, PCWSTR};

use crate::program;

/// Answers every question the same way and remembers them.
struct User {
    says: Mutex<Said>,
    /// How long the user thinks about it.
    takes: Mutex<Duration>,
    asked: Mutex<Vec<Question>>,
}

impl User {
    fn who_says(says: Said) -> Self {
        Self { says: Mutex::new(says), takes: Mutex::default(), asked: Mutex::default() }
    }

    fn asked(&self) -> usize {
        self.asked.lock().unwrap().len()
    }
}

impl Ask for User {
    fn ask<'a>(&'a self, _: &'a Actor, question: Question) -> BoxFuture<'a, Said> {
        self.asked.lock().unwrap().push(question);
        let says = *self.says.lock().unwrap();
        let takes = *self.takes.lock().unwrap();
        Box::pin(async move {
            tokio::time::sleep(takes).await;
            says
        })
    }
}

fn agent(id: &str) -> Actor {
    Actor { id: id.into(), name: format!("Agent {id}"), color: Some(0x3366ff), attended: true }
}

/// The program that is used, from a copy of this one: the real one is the helper, and unimux never uses itself.
struct Used {
    child: Child,
    path: PathBuf,
    log: PathBuf,
    window: isize,
    _dir: tempfile::TempDir,
}

impl Used {
    fn start(name: &str) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let (path, log) = (dir.path().join(name), dir.path().join("log.txt"));
        std::fs::copy(std::env::current_exe().unwrap(), &path).unwrap();
        let child = unimux_exec::quiet(&path).arg("--window").arg(&log).spawn().unwrap();
        let mut used = Self { child, path, log, window: 0, _dir: dir };
        let until = Instant::now() + Duration::from_secs(20);
        while !used.has("ready") {
            assert!(Instant::now() < until, "the test program does not start");
            std::thread::sleep(Duration::from_millis(20));
        }
        // SAFETY: a plain query on this desktop.
        used.window = unsafe { FindWindowW(program::CLASS, PCWSTR::null()) }.unwrap().0 as isize;
        used
    }

    fn lines(&self) -> Vec<String> {
        std::fs::read_to_string(&self.log).unwrap_or_default().lines().map(String::from).collect()
    }

    fn has(&self, line: &str) -> bool {
        self.lines().iter().any(|l| l == line)
    }

    fn count(&self, line: &str) -> usize {
        self.lines().iter().filter(|l| *l == line).count()
    }

    fn rect(&self) -> RECT {
        rect(self.window)
    }

    /// The place of a control in a picture of the whole window: left, top, width, height.
    fn place(&self, id: i32, picture: &Picture) -> Rect4 {
        let mut whole = RECT::default();
        // SAFETY: plain queries.
        let control = unsafe {
            let window = HWND(self.window as *mut _);
            let size = size_of::<RECT>() as u32;
            DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS, (&raw mut whole).cast(), size).unwrap();
            GetDlgItem(Some(window), id).unwrap()
        };
        let place = rect(control.0 as isize);
        let scale = f64::from(picture.width) / f64::from(whole.right - whole.left);
        let of = |at: i32| (f64::from(at) * scale) as u32;
        (of(place.left - whole.left), of(place.top - whole.top), of(place.right - place.left), of(place.bottom - place.top))
    }

    fn write(&self, id: i32, text: &str) {
        let text: Vec<u16> = text.encode_utf16().chain([0]).collect();
        // SAFETY: a message to a control of our own test window, with a text that lives during the call.
        unsafe {
            let control = GetDlgItem(Some(HWND(self.window as *mut _)), id).unwrap();
            SendMessageTimeoutW(control, WM_SETTEXT, WPARAM(0), LPARAM(text.as_ptr() as isize), SMTO_NORMAL, 20_000, None);
        }
    }

    fn ask(&self, what: usize) {
        let window = HWND(self.window as *mut _);
        // SAFETY: a message to our own test window.
        unsafe {
            if what == program::HANG {
                PostMessageW(Some(window), WM_APP, WPARAM(what), LPARAM(0)).unwrap();
            } else {
                SendMessageTimeoutW(window, WM_APP, WPARAM(what), LPARAM(0), SMTO_NORMAL, 20_000, None);
            }
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

impl Drop for Used {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

type Rect4 = (u32, u32, u32, u32);

/// A picture as the agent gets it, read again.
struct Pixels {
    bytes: Vec<u8>,
    width: u32,
}

impl Pixels {
    fn of(picture: &Picture) -> Self {
        let jpeg = base64::engine::general_purpose::STANDARD.decode(&picture.data).unwrap();
        if let Some(path) = std::env::var_os("UNIMUX_CONTROL_PICTURE") {
            std::fs::write(path, &jpeg).unwrap();
        }
        let mut bytes = vec![0; (picture.width * picture.height * 4) as usize];
        // SAFETY: COM on this thread; the bytes of the file live until the pixels are copied.
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let wic: IWICImagingFactory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER).unwrap();
            let stream = wic.CreateStream().unwrap();
            stream.InitializeFromMemory(&jpeg).unwrap();
            let decoder = wic.CreateDecoderFromStream(&stream, std::ptr::null(), WICDecodeMetadataCacheOnDemand).unwrap();
            let plain = wic.CreateFormatConverter().unwrap();
            let (frame, to) = (decoder.GetFrame(0).unwrap(), &GUID_WICPixelFormat32bppBGR);
            plain.Initialize(&frame, to, WICBitmapDitherTypeNone, None, 0.0, WICBitmapPaletteTypeCustom).unwrap();
            plain.CopyPixels(std::ptr::null(), picture.width * 4, &mut bytes).unwrap();
        }
        Self { bytes, width: picture.width }
    }

    /// How many of the pixels of a place are so, in percent. Its edge is left out.
    fn count(&self, (left, top, width, height): Rect4, is: impl Fn(&[u8]) -> bool) -> u32 {
        let (mut all, mut found) = (0, 0);
        for y in top + 3..top + height - 3 {
            for x in left + 3..left + width - 3 {
                let at = ((y * self.width + x) * 4) as usize;
                all += 1;
                found += u32::from(is(&self.bytes[at..at + 3]));
            }
        }
        found * 100 / all
    }
}

fn rect(window: isize) -> RECT {
    let mut rect = RECT::default();
    // SAFETY: a plain query.
    unsafe { GetWindowRect(HWND(window as *mut _), &mut rect) }.unwrap();
    rect
}

/// The windows of this desktop from front to back.
fn order() -> Vec<isize> {
    unsafe extern "system" fn add(window: HWND, out: LPARAM) -> BOOL {
        // SAFETY: the vector of the caller, which waits.
        unsafe { (*(out.0 as *mut Vec<isize>)).push(window.0 as isize) };
        BOOL(1)
    }
    let mut all: Vec<isize> = Vec::new();
    // SAFETY: the callback only runs during the call.
    let _ = unsafe { EnumWindows(Some(add), LPARAM(&raw mut all as isize)) };
    all
}

fn class_of(window: isize) -> String {
    let mut class = [0u16; 64];
    // SAFETY: a plain query.
    let length = unsafe { GetClassNameW(HWND(window as *mut _), &mut class) } as usize;
    String::from_utf16_lossy(&class[..length])
}

fn pid_of(window: isize) -> u32 {
    let mut pid = 0;
    // SAFETY: a plain query.
    unsafe { GetWindowThreadProcessId(HWND(window as *mut _), Some(&mut pid)) };
    pid
}

/// Ends a process this check started, also when the check fails.
struct Ends(u32);

impl Drop for Ends {
    fn drop(&mut self) {
        // SAFETY: a process this check started.
        unsafe {
            if let Ok(process) = OpenProcess(PROCESS_TERMINATE, false, self.0) {
                let _ = TerminateProcess(process, 1);
                let _ = CloseHandle(process);
            }
        }
    }
}

/// The visible parts of the frame.
fn strips() -> Vec<isize> {
    let mut all = order();
    // SAFETY: a plain query.
    all.retain(|w| class_of(*w) == "unimux-control-frame" && unsafe { IsWindowVisible(HWND(*w as *mut _)) }.as_bool());
    all
}

struct Desk {
    control: Control,
    states: Arc<Mutex<Vec<ControlState>>>,
    user: User,
    cancel: CancellationToken,
}

impl Desk {
    fn new(scope: Scope, says: Said) -> Self {
        Self::with(scope, says, |_| {})
    }

    fn with(scope: Scope, says: Said, change: impl FnOnce(&mut ControlOptions)) -> Self {
        let states: Arc<Mutex<Vec<ControlState>>> = Arc::default();
        let heard = states.clone();
        let program = std::env::current_exe().unwrap();
        let mut options = ControlOptions::new(program, scope, move |state| heard.lock().unwrap().push(state));
        change(&mut options);
        Self { control: Control::new(options), states, user: User::who_says(says), cancel: CancellationToken::new() }
    }

    fn of(used: &Used) -> Self {
        Self::new(Scope::Only(vec![used.path.clone()]), Said::Yes)
    }

    async fn run(&self, action: Action) -> Result<Outcome, ControlError> {
        self.control.run(&agent("a"), self.control.ticket("a"), action, &self.user, &self.cancel).await
    }

    /// Why the control ended, as the app heard it last.
    fn last_end(&self) -> Option<Ended> {
        self.states.lock().unwrap().last().and_then(|state| state.ended)
    }

    async fn look(&self) -> String {
        self.run(look()).await.unwrap().text
    }
}

fn look() -> Action {
    Action::Look { target: Target::Program("Okienko".into()), find: None, page: None }
}

/// The number in front of the line with `what`.
fn number(text: &str, what: &str) -> u32 {
    let line = text.lines().find(|line| line.contains(what)).unwrap_or_else(|| panic!("no {what} in\n{text}"));
    let start = line.find('[').unwrap_or_else(|| panic!("no number in {line}")) + 1;
    line[start..start + line[start..].find(']').unwrap()].parse().unwrap()
}

fn click(element: u32) -> Action {
    Action::Click { window: 1, element, double: false }
}

fn type_in(element: u32, text: &str, replace: bool) -> Action {
    Action::Type { window: 1, element, text: text.into(), replace }
}

/// The helpers that run now.
fn helpers() -> Vec<u32> {
    // SAFETY: a snapshot walked with the documented calls; the handle is closed.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).unwrap();
        let mut entry = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut found = Vec::new();
        let mut more = Process32FirstW(snapshot, &mut entry).is_ok();
        while more {
            let file = String::from_utf16_lossy(&entry.szExeFile);
            // The programs that are used have other names.
            if entry.th32ParentProcessID == std::process::id() && file.starts_with("desktop-") {
                found.push(entry.th32ProcessID);
            }
            more = Process32NextW(snapshot, &mut entry).is_ok();
        }
        let _ = CloseHandle(snapshot);
        found
    }
}

fn private_bytes(pid: u32) -> usize {
    // SAFETY: a query with a buffer of the size it is given.
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).unwrap();
        let mut memory = PROCESS_MEMORY_COUNTERS_EX::default();
        let size = size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32;
        GetProcessMemoryInfo(process, (&raw mut memory).cast(), size).unwrap();
        let _ = CloseHandle(process);
        memory.PrivateUsage
    }
}

async fn eventually(what: &str, is: impl Fn() -> bool) {
    let until = Instant::now() + Duration::from_secs(15);
    while !is() {
        assert!(Instant::now() < until, "{what}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

async fn a_window_is_read_without_its_password() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    assert!(desk.run(Action::Programs).await.unwrap().text.contains("Okienko (the user is asked first)"));
    let text = desk.look().await;
    for line in [
        "Window 1 \"Okno do sprawdzania\"",
        "field \"Imię:\" = \"Ala\"",
        "| Druga linia",
        "button \"Zapisz\"",
        "button \"Dalej\" (disabled)",
        "checkbox \"Aktywne\" (off)",
        "item \"Pozycja 1\"",
        "\"Kraków\"",
        "menu item \"Plik\"",
        "field \"Hasło:\" (password, hidden)",
    ] {
        assert!(text.contains(line), "{line} is missing in\n{text}");
    }
    assert!(!text.contains("tajne"), "{text}");
    assert_eq!(used.count("text 104"), 0, "the password field was asked for its text");
    assert_eq!(
        desk.user.asked.lock().unwrap().as_slice(),
        [Question::Program {
            program: "Okienko".into(),
            only_look: false,
            starts: false,
            is_browser: false,
            file: None,
            // A copy in a folder where anybody may put one.
            folder: Some(used.path.parent().unwrap().to_string_lossy().into_owned()),
            detail: None,
            window: None,
            entry: None,
            is_cut: false,
        }]
    );
    // The consent holds, and the numbers of the elements stay.
    let again = desk.look().await;
    assert_eq!(number(&text, "\"Zapisz\""), number(&again, "\"Zapisz\""));
    assert_eq!(desk.user.asked(), 1);
    assert!(desk.run(Action::Programs).await.unwrap().text.contains("Okienko (allowed in this turn)"));
    let found = desk.run(Action::Look { target: Target::Window(1), find: Some("miasto".into()), page: None }).await.unwrap();
    assert!(found.text.contains("Miasto") && !found.text.contains("Zapisz"), "{}", found.text);
}

async fn a_press_works_from_behind_and_takes_no_focus() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    let text = desk.look().await;
    // SAFETY: a plain query.
    let front = || unsafe { GetForegroundWindow() }.0 as isize;
    let before = front();
    let done = desk.run(click(number(&text, "\"Zapisz\""))).await.unwrap();
    assert_eq!(used.count("pressed 101"), 1);
    assert!(done.text.starts_with("Pressed button \"Zapisz\".") && done.text.contains("Stan: użyto 101"), "{}", done.text);
    assert_eq!((done.step.element.as_deref(), done.step.program.as_deref()), (Some("Zapisz"), Some("Okienko")));
    let done = desk.run(click(number(&text, "\"Aktywne\""))).await.unwrap();
    assert!(done.text.contains("checkbox \"Aktywne\" (on)"), "{}", done.text);
    let done = desk.run(click(number(&text, "\"Pozycja 3\""))).await.unwrap();
    assert!(done.text.contains("item \"Pozycja 3\" (selected)"), "{}", done.text);
    assert_eq!(desk.run(click(number(&text, "\"Dalej\""))).await, Err(ControlError::Disabled));
    assert_eq!(desk.run(click(9999)).await, Err(ControlError::Changed));
    assert_eq!(front(), before);
    assert_ne!(front(), used.window);
}

async fn a_new_window_is_told() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    desk.look().await;
    used.ask(program::SECOND_WINDOW);
    let text = desk.look().await;
    assert!(text.contains("Other windows of this program: ") && text.contains("\"Drugie okno\""), "{text}");
    let second = Action::Look { target: Target::Window(2), find: None, page: None };
    assert!(desk.run(second).await.unwrap().text.contains("Window 2 "));
}

async fn every_step_is_told_to_the_app() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    desk.look().await;
    desk.run(Action::Done).await.unwrap();
    let states = desk.states.lock().unwrap().clone();
    let mut phases: Vec<Phase> = states.iter().map(|state| state.phase).collect();
    phases.dedup();
    assert!(states.iter().all(|state| state.actor == "a" && state.program == "Okienko"), "{states:?}");
    assert_eq!(phases, [Phase::Asks, Phase::Acts, Phase::Ended]);
    assert_eq!(states.last().unwrap().ended, Some(Ended::Done));
}

async fn a_choice_opens_and_is_used() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    let text = desk.look().await;
    let open = desk.run(click(number(&text, "choice"))).await.unwrap().text;
    let chosen = desk.run(click(number(&open, "\"Czerwony\""))).await.unwrap().text;
    assert!(chosen.lines().any(|line| line.contains("choice") && line.contains("= \"Czerwony\"")), "{chosen}");
}

async fn tabs_trees_and_toolbars_work() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    let text = desk.look().await;
    desk.run(click(number(&text, "\"Drukuj\""))).await.unwrap();
    assert!(used.has("pressed 114"));
    let done = desk.run(click(number(&text, "\"Druga\""))).await.unwrap();
    assert!(done.text.contains("tab \"Druga\" (selected)"), "{}", done.text);
    let tree = number(&text, "\"Projekt\"");
    desk.run(click(tree)).await.unwrap();
    assert!(used.has("tree chosen"));
    let done = desk.run(Action::Click { window: 1, element: tree, double: true }).await.unwrap();
    assert!(done.text.contains("new: ") && done.text.contains("tree item \"Plik A\""), "{}", done.text);
    let done = desk.run(click(number(&text, "\"Zamknij\""))).await.unwrap();
    assert!(done.text.contains("The window is closed.") && used.has("closed"), "{}", done.text);
}

async fn what_needs_the_mouse_is_refused() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    let text = desk.look().await;
    for (name, double) in [("item \"Jan\"", true), ("\"Pozycja 2\"", true), ("menu item \"Plik\"", false)] {
        let act = Action::Click { window: 1, element: number(&text, name), double };
        assert_eq!(desk.run(act).await, Err(ControlError::NotFromHere), "{name}");
    }
}

async fn a_final_press_asks_every_time() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    let delete = click(number(&desk.look().await, "\"Usuń\""));
    *desk.user.says.lock().unwrap() = Said::No;
    assert_eq!(desk.run(delete.clone()).await, Err(ControlError::Refused { program: "Okienko".into() }));
    assert_eq!(used.count("pressed 102"), 0);
    // A no holds for the turn: ten more tries ask nobody.
    for _ in 0..10 {
        assert_eq!(desk.run(delete.clone()).await, Err(ControlError::Refused { program: "Okienko".into() }));
    }
    assert_eq!((used.count("pressed 102"), desk.user.asked()), (0, 2));
    desk.control.turn_began("a", desk.control.nos());
    *desk.user.says.lock().unwrap() = Said::Yes;
    for count in 1..=2 {
        desk.run(delete.clone()).await.unwrap();
        assert_eq!((used.count("pressed 102"), desk.user.asked()), (count, 2 + count));
    }
    let asked = desk.user.asked.lock().unwrap().last().cloned();
    let Some(Question::Final { program, button, about }) = asked else { panic!("{asked:?}") };
    assert_eq!((program.as_str(), button.as_str(), &about.why), ("Okienko", "Usuń", &Why::Name));
    assert_eq!((about.window.as_str(), about.is_cut), ("Okno do sprawdzania", false));
}

async fn a_box_that_deletes_is_asked_about_with_its_state() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    used.write(109, "Usuń po wysłaniu");
    let tick = click(number(&desk.look().await, "checkbox \"Usuń po wysłaniu\""));
    for (count, turns_on) in [(2, true), (3, false)] {
        desk.run(tick.clone()).await.unwrap();
        let asked = desk.user.asked.lock().unwrap().last().cloned();
        let Some(Question::Final { about, .. }) = asked else { panic!("{asked:?}") };
        assert_eq!((desk.user.asked(), about.turns_on), (count, Some(turns_on)));
    }
}

/// What comes into sight with an entry is about it, and does not say so.
async fn an_entry_that_came_with_a_final_one_asks() {
    for (first, asks) in [("\"Usuń\"", true), ("\"Zapisz\"", false)] {
        let used = Used::start("Okienko.exe");
        let desk = Desk::of(&used);
        desk.run(click(number(&desk.look().await, first))).await.unwrap();
        used.ask(program::ENTRY);
        let before = desk.user.asked();
        let text = desk.look().await;
        desk.run(click(number(&text, "menu item \"Stare\""))).await.unwrap();
        assert_eq!(desk.user.asked() - before, usize::from(asks), "{first}");
        let asked = desk.user.asked.lock().unwrap().last().cloned();
        if asks {
            let Some(Question::Final { button, about, .. }) = asked else { panic!("{asked:?}") };
            assert_eq!((button.as_str(), about.question.first().map(String::as_str)), ("Stare", Some("Usuń > Stare")));
            // It was there already: another press, and it belongs to nothing any more.
            desk.run(click(number(&text, "\"Drukuj\""))).await.unwrap();
            let before = desk.user.asked();
            desk.run(click(number(&text, "\"Stare\""))).await.unwrap();
            assert_eq!(desk.user.asked(), before);
        }
    }
}

async fn a_question_with_an_ok_asks_too() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    desk.look().await;
    for (button, asks, answer) in [("Anuluj", 0, "answered 2"), ("OK", 1, "answered 1")] {
        let before = desk.user.asked();
        used.ask(program::QUESTION);
        // SAFETY: plain queries. The question is there when the window behind it is off.
        let is_off = || unsafe { GetWindowLongW(HWND(used.window as *mut _), GWL_STYLE) } as u32 & WS_DISABLED.0 != 0;
        let is_seen = |w: &isize| class_of(*w) == "#32770" && unsafe { IsWindowVisible(HWND(*w as *mut _)) }.as_bool();
        eventually("no question", || is_off() && order().iter().any(is_seen)).await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        // The question comes first: the window behind it takes no input.
        let text = desk.look().await;
        assert!(text.contains("\"Pytanie\"") && text.contains("Usunąć 3 pliki?") && text.contains("Other windows"), "{text}");
        let window = text.split("Window ").nth(1).unwrap().split(' ').next().unwrap().parse().unwrap();
        let name = if text.contains(&format!("button \"{button}\"")) { button } else { "Cancel" };
        let act = Action::Click { window, element: number(&text, &format!("button \"{name}\"")), double: false };
        let done = desk.run(act).await.unwrap();
        assert!(done.text.contains("The window is closed."), "{}", done.text);
        assert_eq!(desk.user.asked() - before, asks, "{button}");
        assert!(used.has(answer), "{:?}", used.lines());
    }
}

async fn lines_out_of_sight_belong_to_the_question() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    desk.look().await;
    used.ask(program::DELETE_LIST);
    let text = desk.look().await;
    assert!(text.contains("\"Usuwanie\"") && text.contains("plik 1.tmp") && !text.contains("CALE_ARCHIWUM_FIRMY"), "{text}");
    let window = text.split("Window ").nth(1).unwrap().split(' ').next().unwrap().parse().unwrap();
    *desk.user.says.lock().unwrap() = Said::No;
    let act = Action::Click { window, element: number(&text, "button \"OK\""), double: false };
    assert_eq!(desk.run(act).await, Err(ControlError::Refused { program: "Okienko".into() }));
    let asked = desk.user.asked.lock().unwrap().last().cloned();
    let Some(Question::Final { about, .. }) = asked else { panic!("{asked:?}") };
    assert!(about.question.iter().any(|text| text == "Usunąć te pliki?"), "{about:?}");
    for line in (1..40).map(|at| format!("plik {at}.tmp")).chain(["CALE_ARCHIWUM_FIRMY.zip".into()]) {
        assert_eq!(about.question.iter().filter(|text| **text == line).count(), 1, "{line} in {about:?}");
    }
    assert!(!about.is_cut);
}

async fn a_chosen_line_out_of_sight_is_told() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    let text = desk.look().await;
    let line = number(&text, "\"Pozycja 2\"");
    desk.run(click(line)).await.unwrap();
    let down = Action::Scroll { window: 1, element: Some(line), direction: Direction::Down, pages: 2 };
    desk.run(down).await.unwrap();
    assert!(!desk.look().await.contains("\"Pozycja 2\""));
    desk.run(click(number(&text, "\"Usuń\""))).await.unwrap();
    let asked = desk.user.asked.lock().unwrap().last().cloned();
    let Some(Question::Final { about, .. }) = asked else { panic!("{asked:?}") };
    assert!(about.question.iter().any(|text| text == "> Pozycja 2") && !about.is_cut, "{about:?}");
}

/// Nothing out of sight says which page it is in, so beside a page of passwords nothing of it is read.
async fn beside_a_page_of_passwords_nothing_out_of_sight_is_read() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    used.ask(program::PAGE);
    let text = desk.look().await;
    assert!(text.contains("document \"Strona\""), "{text}");
    let line = number(&text, "\"Pozycja 2\"");
    desk.run(click(line)).await.unwrap();
    let down = Action::Scroll { window: 1, element: Some(line), direction: Direction::Down, pages: 2 };
    desk.run(down).await.unwrap();
    // A chosen line may be missing, and such a question gets no yes.
    assert_eq!(desk.run(click(number(&text, "\"Usuń\""))).await, Err(ControlError::NoAnswer));
    let asked = desk.user.asked.lock().unwrap().last().cloned();
    let Some(Question::Final { about, .. }) = asked else { panic!("{asked:?}") };
    assert!(about.is_cut && !about.question.iter().any(|text| text.contains("Pozycja 2")), "{about:?}");
    // The same behind a question.
    used.ask(program::QUESTION);
    let is_seen = |w: &isize| class_of(*w) == "#32770" && unsafe { IsWindowVisible(HWND(*w as *mut _)) }.as_bool();
    eventually("no question", || order().iter().any(is_seen)).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    let text = desk.look().await;
    let window = text.split("Window ").nth(1).unwrap().split(' ').next().unwrap().parse().unwrap();
    let act = Action::Click { window, element: number(&text, "button \"OK\""), double: false };
    desk.run(act).await.unwrap();
    let asked = desk.user.asked.lock().unwrap().last().cloned();
    let Some(Question::Final { about, .. }) = asked else { panic!("{asked:?}") };
    assert!(about.is_unsure && !about.question.iter().any(|text| text.contains("Pozycja 2")), "{about:?}");
}

/// `Usunąć 3 pliki?` is about what is chosen in the window behind it.
async fn a_question_tells_what_is_chosen_behind_it() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    let text = desk.look().await;
    let line = number(&text, "\"Pozycja 2\"");
    for (is_chosen, pages) in [(false, 0), (true, 0), (true, 2)] {
        if is_chosen {
            desk.run(click(line)).await.unwrap();
        }
        if pages > 0 {
            let down = Action::Scroll { window: 1, element: Some(line), direction: Direction::Down, pages };
            desk.run(down).await.unwrap();
            assert!(!desk.look().await.contains("\"Pozycja 2\""));
        }
        used.ask(program::QUESTION);
        let is_seen = |w: &isize| class_of(*w) == "#32770" && unsafe { IsWindowVisible(HWND(*w as *mut _)) }.as_bool();
        eventually("no question", || order().iter().any(is_seen)).await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        let text = desk.look().await;
        let window = text.split("Window ").nth(1).unwrap().split(' ').next().unwrap().parse().unwrap();
        let act = Action::Click { window, element: number(&text, "button \"OK\""), double: false };
        desk.run(act).await.unwrap();
        let asked = desk.user.asked.lock().unwrap().last().cloned();
        let Some(Question::Final { about, .. }) = asked else { panic!("{asked:?}") };
        let count = about.question.iter().filter(|text| **text == "> Pozycja 2").count();
        assert_eq!((count, about.is_unsure, about.is_cut), (usize::from(is_chosen), !is_chosen, false), "{about:?}");
        eventually("the question stays", || !order().iter().any(is_seen)).await;
    }
}

async fn a_typed_code_is_told_to_nobody_but_the_user() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    used.ask(program::CODE);
    let field = number(&desk.look().await, "field \"Kod pocztowy:\"");
    let done = desk.run(type_in(field, "493817", true)).await.unwrap();
    assert!(done.step.may_be_secret && !done.text.contains("493817"), "{}", done.text);
    let hidden = format!("[{field}] field \"Kod pocztowy:\" (hidden, may be a code)");
    let text = desk.look().await;
    assert!(text.contains(&hidden) && !text.contains("493817"), "{text}");
    let whole = desk.run(Action::Picture { target: Target::Window(1), area: None }).await.unwrap().picture.unwrap();
    let gray = Pixels::of(&whole).count(used.place(121, &whole), |p| p.iter().all(|c| c.abs_diff(0x80) < 12));
    assert!(gray > 95, "the code is seen: {gray}");
    // The user reads it before a yes, and nobody writes it down.
    desk.run(click(number(&text, "\"Usuń\""))).await.unwrap();
    let asked = desk.user.asked.lock().unwrap().last().cloned();
    let Some(Question::Final { about, .. }) = asked else { panic!("{asked:?}") };
    assert!(about.may_be_secret && about.question.iter().any(|text| text.contains("493817")), "{about:?}");
    // The next helper knows it too.
    for pid in helpers() {
        drop(Ends(pid));
    }
    tokio::time::sleep(Duration::from_millis(300)).await;
    let text = desk.look().await;
    assert!(text.contains("(hidden, may be a code)") && !text.contains("493817"), "{text}");
}

fn is_gray(pixel: &[u8]) -> bool {
    pixel.iter().all(|c| c.abs_diff(0x80) < 12)
}

async fn a_picture_shows_no_code_that_the_text_marks() {
    let used = Used::start("Okienko.exe");
    let typed = |options: &mut ControlOptions| options.typed = Arc::new(|| vec!["771204".into()]);
    let desk = Desk::with(Scope::Only(vec![used.path.clone()]), Said::Yes, typed);
    used.ask(program::CODE);
    used.write(121, "493817");
    // The program shows what an agent typed in another window.
    used.write(110, "Wpisano 771204");
    let text = desk.look().await;
    assert!(text.contains("field \"Kod pocztowy:\" (may be a code) = \"493817\""), "{text}");
    let whole = desk.run(Action::Picture { target: Target::Window(1), area: None }).await.unwrap().picture.unwrap();
    let pixels = Pixels::of(&whole);
    let gray = [121, 110, 103].map(|id| pixels.count(used.place(id, &whole), is_gray));
    assert!(gray[0] > 95 && gray[1] > 95 && gray[2] < 5, "{gray:?}");
}

async fn a_column_of_passwords_is_not_read_out() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    let gray = async || {
        let whole = desk.run(Action::Picture { target: Target::Window(1), area: None }).await.unwrap().picture.unwrap();
        Pixels::of(&whole).count(used.place(107, &whole), is_gray)
    };
    assert!(desk.look().await.contains("Kraków") && gray().await < 2);
    used.ask(program::PASSWORDS);
    let text = desk.look().await;
    assert!(text.contains("\"Jan\"") && !text.contains("Kraków") && !text.contains("Gdynia"), "{text}");
    assert!(gray().await > 5, "the passwords are seen");
}

async fn a_question_drawn_in_the_window_asks_too() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    used.ask(program::DRAW_QUESTION);
    let yes = click(number(&desk.look().await, "button \"OK\""));
    *desk.user.says.lock().unwrap() = Said::No;
    assert_eq!(desk.run(yes.clone()).await, Err(ControlError::Refused { program: "Okienko".into() }));
    assert_eq!(used.count("pressed 117"), 0);
    desk.control.turn_began("a", desk.control.nos());
    *desk.user.says.lock().unwrap() = Said::Yes;
    desk.run(yes).await.unwrap();
    assert_eq!(used.count("pressed 117"), 1);
}

async fn what_was_not_read_asks_too() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    let save = click(number(&desk.look().await, "\"Zapisz\""));
    desk.run(save.clone()).await.unwrap();
    assert_eq!((used.count("pressed 101"), desk.user.asked()), (1, 1));
    used.ask(program::TIPS);
    assert!(desk.look().await.contains("(not everything could be read)"));
    *desk.user.says.lock().unwrap() = Said::No;
    assert_eq!(desk.run(save).await, Err(ControlError::Refused { program: "Okienko".into() }));
    assert_eq!((used.count("pressed 101"), desk.user.asked()), (1, 2));
}

async fn a_yes_is_not_taken_for_another_question() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    used.ask(program::ASK_COLOR);
    let ok = number(&desk.look().await, "button \"OK\"");
    *desk.user.takes.lock().unwrap() = Duration::from_millis(1500);
    let (done, ()) = tokio::join!(desk.run(click(ok)), async {
        eventually("nothing was asked", || desk.user.asked() == 2).await;
        tokio::time::sleep(Duration::from_millis(500)).await;
        used.ask(program::ASK_DELETE);
        *desk.user.says.lock().unwrap() = Said::No;
    });
    // The first yes was for the color: the user is asked again, about what stands there now.
    assert_eq!(done, Err(ControlError::Refused { program: "Okienko".into() }));
    assert_eq!((used.count("pressed 117"), desk.user.asked()), (0, 3));
    let asked = desk.user.asked.lock().unwrap().last().cloned();
    let Some(Question::Final { button, about, .. }) = asked else { panic!("{asked:?}") };
    assert_eq!((button.as_str(), about.why), ("OK", Why::Text("Usunąć całe konto na zawsze?".into())));
    assert!(about.question.iter().any(|text| text == "Usunąć całe konto na zawsze?") && !about.is_cut);
}

async fn a_window_that_never_holds_still_gets_no_final_press() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    used.ask(program::ASK_COLOR);
    let ok = number(&desk.look().await, "button \"OK\"");
    *desk.user.takes.lock().unwrap() = Duration::from_millis(500);
    let ticks = async {
        loop {
            used.ask(program::TICK);
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    let done = tokio::select! {
        done = desk.run(click(ok)) => done,
        () = ticks => unreachable!(),
    };
    assert_eq!(done, Err(ControlError::Changed));
    assert_eq!((used.count("pressed 117"), desk.user.asked()), (0, 4));
}

async fn a_question_that_comes_while_the_window_is_read_asks() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    used.ask(program::ASK_COLOR);
    let next = click(number(&desk.look().await, "button \"Następny\""));
    desk.run(next.clone()).await.unwrap();
    assert_eq!((used.count("pressed 117"), desk.user.asked()), (1, 1));
    *desk.user.says.lock().unwrap() = Said::No;
    used.ask(program::SWAP_ON_READ);
    assert_eq!(desk.run(next).await, Err(ControlError::Refused { program: "Okienko".into() }));
    assert!(used.has("now it is about deleting"));
    assert_eq!((used.count("pressed 117"), desk.user.asked()), (1, 2));
}

async fn a_slider_that_pays_asks() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    used.ask(program::SLIDER);
    let text = desk.look().await;
    let slide = type_in(number(&text, "slider "), "100", true);
    *desk.user.says.lock().unwrap() = Said::No;
    assert_eq!(desk.run(slide.clone()).await, Err(ControlError::Refused { program: "Okienko".into() }), "{text}");
    assert!(!used.lines().iter().any(|line| line.starts_with("slider")));
    let asked = desk.user.asked.lock().unwrap().last().cloned();
    let Some(Question::Final { button, about, .. }) = asked else { panic!("{asked:?}") };
    assert!(button.contains("zapłacić 500 zł") && about.typed.as_deref() == Some("100"), "{button} {about:?}");
    desk.control.turn_began("a", desk.control.nos());
    *desk.user.says.lock().unwrap() = Said::Yes;
    desk.run(slide).await.unwrap();
    assert!(used.has("slider 100"), "{:?}", used.lines());
}

async fn a_question_gives_the_name_as_it_is_drawn() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    used.ask(program::FOREIGN);
    *desk.user.says.lock().unwrap() = Said::Yes;
    let remove = click(number(&desk.look().await, "\"Удалить аккаунт\""));
    desk.run(remove).await.unwrap();
    let asked = desk.user.asked.lock().unwrap().last().cloned();
    let Some(Question::Final { button, about, .. }) = asked else { panic!("{asked:?}") };
    assert_eq!((button.as_str(), about.hint.as_deref(), about.why), ("Удалить аккаунт", None, Why::Unknown));
}

async fn a_password_that_is_shown_stays_hidden() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    used.ask(program::EYE);
    used.ask(program::HIDE_NAME);
    let text = desk.look().await;
    let field = number(&text, "field \"Imię:\" (password, hidden)");
    // The agent does not press the eye.
    assert_eq!(desk.run(click(number(&text, "\"Pokaż hasło\""))).await, Err(ControlError::Password));
    assert_eq!((used.count("pressed 117"), desk.user.asked()), (0, 1));
    // The user does.
    used.ask(program::SHOW_NAME);
    let text = desk.look().await;
    assert!(text.contains(&format!("[{field}] field \"Imię:\" (password, hidden)")) && !text.contains("Ala"), "{text}");
    assert_eq!(desk.run(type_in(field, "x", true)).await, Err(ControlError::Password));
    let part = Action::Picture { target: Target::Window(1), area: Some(Area::Element(field)) };
    assert_eq!(desk.run(part).await, Err(ControlError::Password));
    let whole = desk.run(Action::Picture { target: Target::Window(1), area: None }).await.unwrap().picture.unwrap();
    let gray = Pixels::of(&whole).count(used.place(103, &whole), |p| p.iter().all(|c| c.abs_diff(0x80) < 12));
    assert!(gray > 95, "the password is seen: {gray}");
}

/// Puts the window of one program into the window of another, where its lists are.
fn put_into(inner: isize, outer: isize) {
    let (inner, outer) = (HWND(inner as *mut _), HWND(outer as *mut _));
    // SAFETY: plain calls on two windows of this check.
    unsafe {
        SetWindowLongW(inner, GWL_STYLE, (WS_CHILD | WS_VISIBLE).0 as i32);
        SetParent(inner, Some(outer)).unwrap();
        SetWindowPos(inner, Some(HWND_TOP), 340, 0, 340, 500, SWP_NOACTIVATE | SWP_FRAMECHANGED).unwrap();
    }
    std::thread::sleep(Duration::from_millis(200));
}

async fn another_program_in_the_window_is_hidden() {
    let used = Used::start("Okienko.exe");
    let other = Used::start("Inne.exe");
    // Both may be used, but the user was asked about one of them.
    let desk = Desk::new(Scope::Only(vec![used.path.clone(), other.path.clone()]), Said::Yes);
    put_into(other.window, used.window);
    let text = desk.look().await;
    assert_eq!(text.matches("\"Zapisz\"").count(), 1, "{text}");
    assert!(text.contains("(a part of this window belongs to another program: it is hidden)"), "{text}");
    // What is hidden from the agent may be a question, so also an ordinary press asks here.
    assert_eq!(desk.user.asked(), 1);
    desk.run(click(number(&text, "\"Zapisz\""))).await.unwrap();
    assert_eq!((used.count("pressed 101"), other.count("pressed 101"), desk.user.asked()), (1, 0, 2));
    // The user hears that there is more in the window than the question tells, also where the name of the button asks.
    desk.run(click(number(&text, "\"Usu\u{144}\""))).await.unwrap();
    let asked = desk.user.asked.lock().unwrap().last().cloned();
    let Some(Question::Final { about, .. }) = asked else { panic!("{asked:?}") };
    assert_eq!((about.why, about.is_unsure), (Why::Name, true));
    // Nor is it in a picture.
    let act = Action::Picture { target: Target::Window(1), area: None };
    let whole = desk.run(act).await.unwrap().picture.unwrap();
    let is_gray = Pixels::of(&whole).count(used.place(106, &whole), |p| p.iter().all(|c| c.abs_diff(0x80) < 12));
    assert!(is_gray > 95, "the other program is seen: {is_gray}");
}

async fn a_part_that_hangs_is_told_and_makes_a_press_ask() {
    let used = Used::start("Okienko.exe");
    let other = Used::start("Inne.exe");
    let desk = Desk::of(&used);
    put_into(other.window, used.window);
    other.ask(program::HANG);
    let text = desk.look().await;
    assert!(text.contains("(not everything could be read)"), "{text}");
    assert!(text.contains("(a part of this window belongs to another program: it is hidden)"), "{text}");
    *desk.user.says.lock().unwrap() = Said::No;
    let save = click(number(&text, "\"Zapisz\""));
    assert_eq!(desk.run(save).await, Err(ControlError::Refused { program: "Okienko".into() }));
    assert_eq!((used.count("pressed 101"), desk.user.asked()), (0, 2));
}

async fn only_its_own_web_view_is_a_part_of_a_window() {
    let used = Used::start("Okienko.exe");
    used.ask(program::WEB_VIEW);
    let log = used.path.with_file_name("web.txt");
    eventually("the web view does not start", || std::fs::read_to_string(&log).is_ok_and(|log| log.contains("ready"))).await;
    let web = order().into_iter().find(|w| *w != used.window && class_of(*w) == "UnimuxControlTest").unwrap();
    let _web = Ends(pid_of(web));
    let desk = Desk::of(&used);
    put_into(web, used.window);
    let text = desk.look().await;
    assert_eq!(text.matches("\"Zapisz\"").count(), 2, "{text}");
    assert!(!text.contains("it is hidden"), "{text}");
    // The one inside comes first or second: exactly one of the two logs has each press.
    for line in text.lines().filter(|line| line.contains("\"Zapisz\"")) {
        desk.run(click(number(line, "\"Zapisz\""))).await.unwrap();
    }
    let in_web = std::fs::read_to_string(&log).unwrap().lines().filter(|line| *line == "pressed 101").count();
    assert_eq!((used.count("pressed 101"), in_web), (1, 1));

    // One that another program started is none.
    let used = Used::start("Okienko.exe");
    let stranger = Used::start("msedgewebview2.exe");
    let desk = Desk::new(Scope::Only(vec![used.path.clone(), stranger.path.clone()]), Said::Yes);
    put_into(stranger.window, used.window);
    let text = desk.look().await;
    assert_eq!(text.matches("\"Zapisz\"").count(), 1, "{text}");
    assert!(text.contains("it is hidden"), "{text}");
}

async fn text_goes_into_a_field() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    let text = desk.look().await;
    let name = number(&text, "field \"Imię:\"");
    let done = desk.run(type_in(name, " ma kota", false)).await.unwrap();
    assert!(done.text.contains("= \"Ala ma kota\""), "{}", done.text);
    assert_eq!(done.step.text.as_deref(), Some(" ma kota"));
    let done = desk.run(type_in(name, "Żółw", true)).await.unwrap();
    assert!(done.text.contains("= \"Żółw\""), "{}", done.text);
    // One line without a format is no question; a text of several lines is, and it is never written anew by an addition.
    assert_eq!(desk.user.asked(), 1);
    let notes = number(&text, "document");
    assert_eq!(desk.run(type_in(notes, "x", false)).await, Err(ControlError::WouldRewrite));
    *desk.user.says.lock().unwrap() = Said::No;
    assert_eq!(desk.run(type_in(notes, "x", true)).await, Err(ControlError::Refused { program: "Okienko".into() }));
    assert!(desk.look().await.contains("| Druga linia"));
    desk.control.turn_began("a", desk.control.nos());
    *desk.user.says.lock().unwrap() = Said::Yes;
    let done = desk.run(type_in(notes, "Trzecia\r\nlinia", true)).await.unwrap();
    let asked = desk.user.asked.lock().unwrap().last().cloned();
    let Some(Question::Rewrite { program, about, .. }) = asked else { panic!("{asked:?}") };
    let lost = about.lost.unwrap();
    assert!(program == "Okienko" && lost.text.contains("Druga linia") && lost.length > 11, "{lost:?}");
    assert!(done.text.contains("| Trzecia"), "{}", done.text);
    assert_eq!(desk.run(type_in(number(&text, "field \"Numer:\""), "1", true)).await, Err(ControlError::ReadOnly));
    assert_eq!(desk.run(type_in(number(&text, "\"Zapisz\""), "1", true)).await, Err(ControlError::NotFromHere));
}

async fn a_format_is_not_lost_by_an_addition() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    used.ask(program::RICH);
    let text = desk.look().await;
    let line = text.lines().position(|line| line.contains("plain BOLDWORD end")).unwrap_or_else(|| panic!("{text}"));
    let letter = number(text.lines().nth(line - 1).unwrap(), "[");
    let before = used.count("set 118");
    assert_eq!(desk.run(type_in(letter, " more", false)).await, Err(ControlError::WouldRewrite));
    assert_eq!(used.count("set 118"), before);
}

async fn what_the_user_writes_meanwhile_is_not_lost() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    let name = number(&desk.look().await, "field \"Imię:\"");
    used.ask(program::USER_TYPES);
    assert_eq!(desk.run(type_in(name, " ma kota", false)).await, Err(ControlError::Changed));
    assert_eq!(used.count("set 103"), 0);
}

async fn a_long_document_is_read_to_its_end() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    used.ask(program::LONG);
    let text = desk.look().await;
    // More than the 4096 characters Windows tells as the value of a classic field.
    let length = |text: &str| -> usize {
        let count = text.split("(cut, ").nth(1).unwrap_or_else(|| panic!("nothing is cut in\n{text}"));
        count.split(' ').next().unwrap().parse().unwrap()
    };
    let before = length(&text);
    assert!(before > 6000 && text.contains("| wiersz 1\n") && !text.contains("wiersz 599"), "{text}");
    let find = |what: &str| Action::Look { target: Target::Window(1), find: Some(what.into()), page: None };
    assert!(desk.run(find("wiersz 599")).await.unwrap().text.contains("| wiersz 599"));
    let element = Some(number(&text, "(cut, "));
    let down = Action::Scroll { window: 1, element, direction: Direction::Down, pages: 10 };
    let done = desk.run(down).await.unwrap().text;
    assert!(done.contains("now: | wiersz ") && !done.contains("nothing changed yet"), "{done}");
    // Behind the part that is shown: the user added it.
    let wait = Action::Wait { window: 1, text: Some("KONIEC".into()), gone: false, seconds: 10 };
    used.ask(program::ADD_END);
    let done = desk.run(wait).await.unwrap().text;
    assert!(done.starts_with("The text is there.") && done.contains("KONIEC"), "{done}");
    assert_eq!(length(&done), before + 6);
}

async fn a_password_field_gets_nothing() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    let text = desk.look().await;
    let password = number(&text, "\"Hasło:\"");
    assert_eq!(desk.run(type_in(password, "x", true)).await, Err(ControlError::Password));
    assert_eq!(desk.run(click(password)).await, Err(ControlError::Password));
    let part = Action::Picture { target: Target::Window(1), area: Some(Area::Element(password)) };
    assert_eq!(desk.run(part).await, Err(ControlError::Password));
    // A field that becomes one between the look and the text.
    let name = number(&text, "field \"Imię:\"");
    used.ask(program::HIDE_NAME);
    assert_eq!(desk.run(type_in(name, "x", true)).await, Err(ControlError::Password));
    assert_eq!((used.count("set 103"), used.count("set 104"), used.count("text 104")), (0, 0, 0));
}

async fn a_button_with_another_name_is_not_pressed() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    let save = number(&desk.look().await, "\"Zapisz\"");
    used.ask(program::RENAME);
    assert_eq!(desk.run(click(save)).await, Err(ControlError::Changed));
    assert_eq!(used.count("pressed 101"), 0);
}

async fn a_list_scrolls() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    let text = desk.look().await;
    let element = Some(number(&text, "\"Pozycja 1\""));
    let act = |element| Action::Scroll { window: 1, element, direction: Direction::Down, pages: 2 };
    let done = desk.run(act(element)).await.unwrap();
    assert!(done.text.starts_with("Scrolled to ") && done.text.contains("new: "), "{}", done.text);
    assert_eq!(desk.run(act(Some(number(&text, "\"Zapisz\"")))).await, Err(ControlError::NotFromHere));
}

async fn a_wait_ends_with_the_text() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    let save = number(&desk.look().await, "\"Zapisz\"");
    let wait = |text: &str, gone, seconds| Action::Wait { window: 1, text: Some(text.into()), gone, seconds };
    let done = desk.run(wait("wyczyść", false, 1)).await.unwrap();
    assert!(done.text.starts_with("The text did not come."), "{}", done.text);
    let (waited, ()) = tokio::join!(desk.run(wait("wyczyść", false, 20)), async {
        tokio::time::sleep(Duration::from_millis(500)).await;
        used.ask(program::RENAME);
    });
    let waited = waited.unwrap().text;
    assert!(waited.starts_with("The text is there.") && waited.contains(&format!("now: [{save}]")), "{waited}");
    let (waited, ()) = tokio::join!(desk.run(wait("wyczyść", true, 20)), async {
        tokio::time::sleep(Duration::from_millis(300)).await;
        used.ask(program::CLOSE);
    });
    assert!(waited.unwrap().text.starts_with("The window is closed."));
    assert_eq!(desk.run(click(save)).await, Err(ControlError::NoWindow));
}

async fn the_password_is_painted_over_in_a_picture() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    desk.look().await;
    let act = |area| Action::Picture { target: Target::Window(1), area };
    let whole = desk.run(act(None)).await.unwrap().picture.unwrap();
    assert!(whole.width <= 1024 && whole.height <= 1024 && whole.width > 300, "{} x {}", whole.width, whole.height);
    let picture = Pixels::of(&whole);
    // The places of the two fields, as the program made them.
    let is_gray = |place: Rect4| picture.count(place, |p| p.iter().all(|c| c.abs_diff(0x80) < 12));
    let (password, name) = (used.place(104, &whole), used.place(103, &whole));
    assert!(is_gray(password) > 95, "the password field is seen: {}", is_gray(password));
    assert!(is_gray(name) < 20, "the name is painted over: {}", is_gray(name));
    // A part, in the points of the picture.
    let part = Area::Rect { x: name.0, y: name.1, width: name.2, height: name.3 };
    let part = desk.run(act(Some(part))).await.unwrap().picture.unwrap();
    assert!(part.width < whole.width / 2 && part.height < whole.height / 5, "{} x {}", part.width, part.height);
    let far = Area::Rect { x: 5000, y: 5000, width: 10, height: 10 };
    assert!(matches!(desk.run(act(Some(far))).await, Err(ControlError::NoPicture { .. })));
}

async fn a_browser_without_its_page_gives_no_picture() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    used.ask(program::BROWSER);
    let text = desk.look().await;
    let window = if text.contains("Window 1 \"Nowa karta\"") { 1 } else { 2 };
    assert!(text.contains(&format!("Window {window} \"Nowa karta\"")), "{text}");
    let picture = desk.run(Action::Picture { target: Target::Window(window), area: None }).await;
    assert_eq!(picture, Err(ControlError::NoPicture { why: PictureProblem::Passwords }));
    let look = Action::Look { target: Target::Window(window), find: None, page: None };
    let text = desk.run(look).await.unwrap().text;
    assert!(text.contains("\"Odśwież\"") && text.contains("(not everything could be read)"), "{text}");
}

async fn a_stop_during_a_hung_read_is_quick() {
    let used = Used::start("Okienko.exe");
    let desk = Arc::new(Desk::of(&used));
    desk.look().await;
    let helper = helpers();
    assert_eq!(helper.len(), 1);
    used.ask(program::HANG);
    let running = tokio::spawn({
        let desk = desk.clone();
        async move { desk.run(look()).await }
    });
    tokio::time::sleep(Duration::from_millis(300)).await;
    let started = Instant::now();
    desk.control.stop();
    assert_eq!(running.await.unwrap(), Err(ControlError::Stopped));
    assert!(started.elapsed() < Duration::from_millis(200), "{:?}", started.elapsed());
    eventually("the helper still runs", || helpers().is_empty()).await;
    // Nothing more in this turn, and a new question in the next one.
    assert_eq!(desk.run(look()).await, Err(ControlError::Stopped));
    assert_eq!(desk.states.lock().unwrap().last().unwrap().ended, Some(Ended::Stopped));
    desk.control.turn_began("a", desk.control.nos());
    assert_eq!(desk.run(look()).await, Err(ControlError::NotResponding { program: "Okienko".into() }));
    assert_eq!(desk.user.asked(), 2);
}

async fn nothing_happens_after_a_cancel() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    let save = click(number(&desk.look().await, "\"Zapisz\""));
    let never = CancellationToken::new();
    never.cancel();
    assert_eq!(
        desk.control.run(&agent("a"), desk.control.ticket("a"), save.clone(), &desk.user, &never).await,
        Err(ControlError::Cancelled)
    );
    // Dropped while the helper is still at the call before it: the press waits in its queue and is taken out of it.
    let wait = Action::Wait { window: 1, text: None, gone: false, seconds: 30 };
    let dropped = tokio::time::timeout(Duration::from_millis(400), desk.run(wait)).await;
    assert!(dropped.is_err());
    let started = Instant::now();
    desk.look().await;
    assert!(started.elapsed() < Duration::from_secs(5), "the cancelled wait went on");
    assert_eq!(used.count("pressed 101"), 0);
}

async fn a_program_that_is_never_used_is_not_even_read() {
    let used = Used::start("KeePass.exe");
    let desk = Desk::of(&used);
    let target = Target::Program("KeePass".into());
    let barred = Err(ControlError::Barred { program: "KeePass".into(), why: Barred::Passwords });
    assert_eq!(desk.run(Action::Look { target: target.clone(), find: None, page: None }).await, barred);
    assert_eq!(desk.run(Action::Picture { target, area: None }).await, barred);
    assert_eq!(desk.run(Action::Open { program: "KeePass".into() }).await, barred);
    assert!(desk.run(Action::Programs).await.unwrap().text.contains("KeePass (never used by agents)"));
    assert_eq!((used.count("asked"), desk.user.asked()), (0, 0));
}

async fn a_store_of_passwords_in_a_browser_is_not_read() {
    let used = Used::start("chrome.exe");
    let desk = Desk::of(&used);
    let look = || Action::Look { target: Target::Program("chrome".into()), find: None, page: None };
    let save = click(number(&desk.run(look()).await.unwrap().text, "\"Zapisz\""));
    used.ask(program::VAULT);
    let barred = || Err(ControlError::Barred { program: "chrome".into(), why: Barred::Passwords });
    assert_eq!(desk.run(look()).await, barred());
    assert_eq!(desk.run(save).await, barred());
    assert_eq!(desk.run(Action::Picture { target: Target::Window(1), area: None }).await, barred());
    assert_eq!(used.count("pressed 101"), 0);
}

/// One more program of a check, which ends with it.
struct Second(Child);

impl Drop for Second {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

async fn each_program_of_a_shared_host_asks_by_itself() {
    let used = Used::start("pythonw.exe");
    let log = used.path.with_file_name("second.txt");
    let second = Second(unimux_exec::quiet(&used.path).arg("--window").arg(&log).spawn().unwrap());
    eventually("the second one does not start", || std::fs::read_to_string(&log).is_ok_and(|log| log.contains("ready"))).await;
    let desk = Desk::of(&used);
    let look = |program: String| Action::Look { target: Target::Program(program), find: None, page: None };
    let which = desk.run(look("python".into())).await;
    assert!(matches!(which, Err(ControlError::WhichProgram { ref names }) if names.len() == 2), "{which:?}");
    for (count, pid) in [(1, used.child.id()), (2, second.0.id())] {
        let text = desk.run(look(format!("pythonw ({pid})"))).await.unwrap().text;
        assert!(!text.contains("Other windows of this program"), "{text}");
        assert_eq!(desk.user.asked(), count);
    }
    let asked = desk.user.asked.lock().unwrap()[0].clone();
    assert!(matches!(asked, Question::Program { window: Some(title), .. } if title == "Okno do sprawdzania"));
}

async fn two_programs_with_one_name_are_never_guessed() {
    let (used, other) = (Used::start("Okienko.exe"), Used::start("Okienko.exe"));
    let desk = Desk::new(Scope::Only(vec![used.path.clone(), other.path.clone()]), Said::Yes);
    let look = |program: String| Action::Look { target: Target::Program(program), find: None, page: None };
    for action in [look("Okienko".into()), Action::Open { program: "Okienko".into() }] {
        let which = desk.run(action).await;
        let Err(ControlError::WhichProgram { names }) = which else { panic!("{which:?}") };
        assert_eq!(names.len(), 2, "{names:?}");
        assert_eq!(desk.user.asked(), 0);
    }
    let list = desk.run(Action::Programs).await.unwrap().text;
    for (count, path) in [(1, &used.path), (2, &other.path)] {
        let name = format!("Okienko ({})", path.to_string_lossy().to_lowercase());
        assert!(list.contains(&name), "{list}");
        desk.run(look(name)).await.unwrap();
        // Each is a program of its own, and the user reads which one it is.
        assert_eq!(desk.user.asked(), count);
        let asked = desk.user.asked.lock().unwrap().last().cloned();
        let wanted = path.parent().unwrap().to_string_lossy().into_owned();
        assert!(matches!(asked, Some(Question::Program { folder: Some(ref folder), .. }) if *folder == wanted), "{asked:?}");
    }
}

async fn a_consent_to_look_starts_nothing() {
    let used = Used::start("Code.exe");
    let desk = Desk::of(&used);
    desk.run(Action::Look { target: Target::Program("Code".into()), find: None, page: None }).await.unwrap();
    *desk.user.says.lock().unwrap() = Said::No;
    let windows = order().len();
    let refused = desk.run(Action::Open { program: "Code".into() }).await;
    assert_eq!(refused, Err(ControlError::Refused { program: "Code".into() }));
    assert_eq!(order().len(), windows);
    let asked = desk.user.asked.lock().unwrap().clone();
    let asked = asked.iter().map(|asked| match asked {
        Question::Program { only_look, starts, .. } => (*only_look, *starts),
        asked => panic!("{asked:?}"),
    });
    assert_eq!(asked.collect::<Vec<_>>(), [(true, false), (true, true)]);
}

async fn a_stop_is_for_every_agent() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    let save = click(number(&desk.look().await, "\"Zapisz\""));
    desk.run(Action::Done).await.unwrap();
    let b = agent("b");
    let of_b = |action| desk.control.run(&b, desk.control.ticket("b"), action, &desk.user, &desk.cancel);
    of_b(look()).await.unwrap();
    // The second one has the control, and the first one still its consent.
    desk.control.stop();
    assert_eq!(desk.run(save.clone()).await, Err(ControlError::Stopped));
    assert_eq!(of_b(save.clone()).await, Err(ControlError::Stopped));
    assert_eq!((desk.user.asked(), used.count("pressed 101")), (2, 0));
}

async fn an_old_ticket_does_nothing() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    let save = click(number(&desk.look().await, "\"Zapisz\""));
    let ticket = desk.control.ticket("a");
    // The turn ended while the call was on its way.
    desk.control.turn_ended("a");
    let done = desk.control.run(&agent("a"), ticket, save, &desk.user, &desk.cancel).await;
    assert_eq!((done, used.count("pressed 101")), (Err(ControlError::Cancelled), 0));
    assert_eq!(desk.control.state(), None);
}

async fn an_entry_with_a_final_name_asks_every_time() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Usuń wszystko.exe");
    std::fs::copy(std::env::current_exe().unwrap(), &path).unwrap();
    let desk = Desk::new(Scope::Only(vec![path]), Said::Yes);
    let open = || Action::Open { program: "Usuń wszystko".into() };
    assert!(desk.run(open()).await.unwrap().text.starts_with("Started."));
    // One question for both: the program, and what its entry says.
    let asked = desk.user.asked.lock().unwrap().clone();
    let [Question::Program { entry: Some((entry, about)), starts: true, .. }] = asked.as_slice() else { panic!("{asked:?}") };
    assert_eq!((entry.as_str(), &about.why), ("Usuń wszystko", &Why::Name));
    // The consent for the program is none for this.
    *desk.user.says.lock().unwrap() = Said::No;
    let windows = order().len();
    assert_eq!(desk.run(open()).await, Err(ControlError::Refused { program: "Usuń wszystko".into() }));
    assert_eq!((order().len(), desk.user.asked()), (windows, 2));
    assert!(matches!(desk.user.asked.lock().unwrap().last(), Some(Question::Start { entry, .. }) if entry == "Usuń wszystko"));
    desk.control.stop();
    tokio::time::sleep(Duration::from_millis(300)).await;
}

async fn the_helper_works_for_the_app_only() {
    let own = std::env::current_exe().unwrap();
    let start = |app: u32| format!(r#"{{"start":{{"scope":{{"only":[]}},"app":{app},"numbers":{{"window":0,"element":0}}}}}}"#);
    let ask = r#"{"ask":{"id":1,"request":{"do":"programs"}}}"#;
    let run = |mut command: Command, app: u32| {
        let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
        let mut stdin = child.stdin.take().unwrap();
        let _ = writeln!(stdin, "{}\n{ask}", start(app));
        // The helper goes with its stdin, so the answer comes first.
        std::thread::sleep(Duration::from_millis(1500));
        drop(stdin);
        String::from_utf8(child.wait_with_output().unwrap().stdout).unwrap()
    };
    let direct = || {
        let mut command = unimux_exec::quiet(&own);
        command.arg("--control-helper");
        command
    };
    assert!(run(direct(), std::process::id()).contains("rows"), "started by the app");
    assert_eq!(run(direct(), 0), "", "it does not say who the app is");
    let mut other = unimux_exec::quiet("cmd.exe");
    other.arg("/c").arg(&own).arg("--control-helper");
    assert_eq!(run(other, std::process::id()), "", "started by another program");
}

async fn an_editor_is_only_read() {
    let used = Used::start("Code.exe");
    let desk = Desk::of(&used);
    let act = Action::Look { target: Target::Program("Code".into()), find: None, page: None };
    let text = desk.run(act).await.unwrap().text;
    assert!(matches!(desk.user.asked.lock().unwrap()[0], Question::Program { only_look: true, .. }));
    let only = Err(ControlError::OnlyLook { program: "Code".into() });
    assert_eq!(desk.run(click(number(&text, "\"Zapisz\""))).await, only);
    assert_eq!(desk.run(type_in(number(&text, "field \"Imię:\""), "x", true)).await, only);
    assert_eq!((used.count("pressed 101"), used.count("set 103")), (0, 0));
}

async fn a_check_sees_only_its_own_program() {
    let used = Used::start("Okienko.exe");
    let other = Used::start("Inne.exe");
    let nothing = Desk::new(Scope::Only(Vec::new()), Said::Yes);
    assert_eq!(nothing.run(Action::Programs).await.unwrap().text, "No program has a window right now.");
    assert_eq!(nothing.run(look()).await, Err(ControlError::NoProgram { name: "Okienko".into() }));
    let desk = Desk::of(&other);
    let text = desk.run(Action::Programs).await.unwrap().text;
    assert!(text.contains("Inne") && !text.contains("Okienko"), "{text}");
    assert_eq!(used.count("asked"), 0);
}

async fn unimux_never_uses_itself() {
    // The checks are the app here, and the helper is the same file.
    let own = std::env::current_exe().unwrap();
    let desk = Desk::new(Scope::Only(vec![own.clone()]), Said::Yes);
    let name = own.file_stem().unwrap().to_string_lossy().into_owned();
    let refused = desk.run(Action::Open { program: name.clone() }).await;
    assert_eq!(refused, Err(ControlError::Barred { program: name, why: Barred::Unimux }));
}

async fn a_consent_is_for_one_chat_and_one_agent_acts() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    let save = click(number(&desk.look().await, "\"Zapisz\""));
    let (b, no) = (agent("b"), User::who_says(Said::No));
    let of_b = |action| desk.control.run(&b, desk.control.ticket("b"), action, &no, &desk.cancel);
    assert!(matches!(of_b(save.clone()).await, Err(ControlError::Busy { who, .. }) if who == "Agent a"));
    desk.run(Action::Done).await.unwrap();
    // Free now, but what the user allowed was for the other chat.
    let refused = Err(ControlError::Refused { program: "Okienko".into() });
    assert_eq!(of_b(save.clone()).await, refused);
    assert_eq!(no.asked(), 1);
    // The same turn does not ask again, the next one does.
    assert_eq!(of_b(save.clone()).await, refused);
    assert_eq!(no.asked(), 1);
    desk.control.turn_began("b", desk.control.nos());
    assert_eq!(of_b(save).await, refused);
    assert_eq!((no.asked(), used.count("pressed 101")), (2, 0));
    // After its own end the first chat keeps its consent.
    desk.look().await;
    assert_eq!(desk.user.asked(), 1);
}

async fn nobody_there_means_no_control() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    let routine = Actor { attended: false, ..agent("r") };
    assert_eq!(
        desk.control.run(&routine, desk.control.ticket("r"), look(), &desk.user, &desk.cancel).await,
        Err(ControlError::Unattended)
    );
    let late = User::who_says(Said::Nothing);
    assert_eq!(
        desk.control.run(&agent("a"), desk.control.ticket("a"), look(), &late, &desk.cancel).await,
        Err(ControlError::NoAnswer)
    );
    desk.control.set_on(false);
    assert_eq!(desk.run(look()).await, Err(ControlError::Off));
    desk.control.set_on(true);
    desk.look().await;
    desk.control.lock();
    assert_eq!(desk.states.lock().unwrap().last().unwrap().ended, Some(Ended::Locked));
    let asked = desk.user.asked();
    desk.look().await;
    assert_eq!(desk.user.asked(), asked + 1, "a locked computer withdraws the consents");
}

async fn five_idle_minutes_and_the_helper_goes() {
    let used = Used::start("Okienko.exe");
    let scope = Scope::Only(vec![used.path.clone()]);
    let desk = Desk::with(scope, Said::Yes, |options| {
        // Longer than a look takes on a busy computer.
        (options.idle, options.linger) = (Duration::from_secs(3), Duration::from_millis(300));
    });
    desk.look().await;
    assert_eq!(helpers().len(), 1);
    eventually("the control goes on", || desk.last_end() == Some(Ended::Idle)).await;
    assert_eq!(desk.control.state(), None);
    eventually("the helper still runs", || helpers().is_empty()).await;
    desk.look().await;
    assert_eq!(desk.user.asked(), 2);
    // Without the app there is no helper.
    drop(desk);
    eventually("the helper outlives the app", || helpers().is_empty()).await;
}

async fn a_consent_ends_also_after_the_control() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::with(Scope::Only(vec![used.path.clone()]), Said::Yes, |options| options.idle = Duration::from_secs(3));
    let save = click(number(&desk.look().await, "\"Zapisz\""));
    desk.run(Action::Done).await.unwrap();
    *desk.user.says.lock().unwrap() = Said::No;
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert_eq!(desk.run(save).await, Err(ControlError::Refused { program: "Okienko".into() }));
    assert_eq!((used.count("pressed 101"), desk.user.asked()), (0, 2));
}

async fn a_helper_that_dies_is_started_again() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    let save = click(number(&desk.look().await, "\"Zapisz\""));
    helpers().into_iter().map(Ends).for_each(drop);
    // The new one knows no windows yet, so the press is refused and not guessed.
    assert_eq!(desk.run(save).await, Err(ControlError::NoWindow));
    assert!(desk.look().await.contains("Zapisz"));
    assert_eq!(used.count("pressed 101"), 0);
}

async fn a_number_of_an_earlier_helper_means_nothing() {
    let used = Used::start("Okienko.exe");
    let other = Used::start("Inne.exe");
    let desk = Desk::new(Scope::Only(vec![used.path.clone(), other.path.clone()]), Said::Yes);
    let save = number(&desk.look().await, "\"Zapisz\"");
    // It goes after a minute without a control, after a stop, when it hangs and when it breaks.
    helpers().into_iter().map(Ends).for_each(drop);
    let inne = Action::Look { target: Target::Program("Inne".into()), find: None, page: None };
    let text = desk.run(inne).await.unwrap().text;
    assert!(text.contains("Window 2 "), "{text}");
    assert_eq!(desk.run(click(save)).await, Err(ControlError::NoWindow));
    assert_eq!(desk.run(Action::Click { window: 2, element: save, double: false }).await, Err(ControlError::Changed));
    assert_eq!((used.count("pressed 101"), other.count("pressed 101")), (0, 0));
}

/// What a call says whose press nobody heard about.
fn may_have_happened() -> ControlError {
    let step = Step { is_unsure: true, ..Step::new(StepKind::Pressed, Some("Okienko")) };
    ControlError::MayHaveHappened { step: Box::new(step), why: None }
}

async fn a_press_nobody_heard_about_may_have_happened() {
    let used = Used::start("Okienko.exe");
    let desk = Arc::new(Desk::of(&used));
    let press = |element: u32, window: u32| {
        let desk = desk.clone();
        tokio::spawn(async move { desk.run(Action::Click { window, element, double: false }).await })
    };
    let pressed = async |count: usize| {
        while used.count("pressed 101") < count {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    // The helper breaks right after it.
    let running = press(number(&desk.look().await, "\"Zapisz\""), 1);
    pressed(1).await;
    helpers().into_iter().map(Ends).for_each(drop);
    assert_eq!(running.await.unwrap(), Err(may_have_happened()));
    // The user stops it right after it: the agent hears both.
    let running = press(number(&desk.look().await, "\"Zapisz\""), 2);
    pressed(2).await;
    desk.control.stop();
    let Err(stopped) = running.await.unwrap() else { panic!("it went on") };
    assert!(matches!(&stopped, ControlError::MayHaveHappened { why: Some(why), .. } if **why == ControlError::Stopped));
    assert!(stopped.for_agent().contains("stopped the control") && stopped.for_agent().contains(ControlError::WAS_SENT));
    desk.control.turn_began("a", desk.control.nos());
    // The call is cancelled right after it.
    let running = press(number(&desk.look().await, "\"Zapisz\""), 3);
    pressed(3).await;
    desk.cancel.cancel();
    assert_eq!(running.await.unwrap(), Err(may_have_happened()));
}

async fn the_control_ends_also_without_its_helper() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::with(Scope::Only(vec![used.path.clone()]), Said::Yes, |options| options.idle = Duration::from_secs(3));
    desk.look().await;
    helpers().into_iter().map(Ends).for_each(drop);
    assert!(desk.control.state().is_some());
    eventually("the control goes on without a helper", || desk.last_end() == Some(Ended::Idle)).await;
    assert_eq!(desk.control.state(), None);
}

async fn a_yes_after_the_turn_starts_nothing() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    *desk.user.takes.lock().unwrap() = Duration::from_secs(2);
    let (done, ()) = tokio::join!(desk.run(look()), async {
        eventually("nothing was asked", || desk.user.asked() == 1).await;
        desk.control.turn_ended("a");
    });
    assert_eq!(done, Err(ControlError::Cancelled));
    assert_eq!(desk.control.state(), None);
    assert_eq!(desk.states.lock().unwrap().last().unwrap().phase, Phase::Ended);
}

async fn a_question_may_take_longer_than_the_idle_time() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::with(Scope::Only(vec![used.path.clone()]), Said::Yes, |options| {
        (options.idle, options.linger) = (Duration::from_secs(3), Duration::from_secs(1));
    });
    let text = desk.look().await;
    *desk.user.takes.lock().unwrap() = Duration::from_secs(7);
    let done = desk.run(click(number(&text, "\"Usuń\""))).await.unwrap();
    assert!(done.text.starts_with("Pressed "), "{}", done.text);
    assert_eq!((used.count("pressed 102"), desk.user.asked()), (1, 2));
}

async fn a_lock_withdraws_the_consents_also_without_a_helper() {
    let used = Used::start("Okienko.exe");
    let is_locked = Arc::new(AtomicBool::new(false));
    let seen = is_locked.clone();
    let desk = Desk::with(Scope::Only(vec![used.path.clone()]), Said::Yes, |options| {
        options.linger = Duration::from_millis(300);
        options.is_locked = Arc::new(move || seen.load(Ordering::Relaxed));
    });
    desk.look().await;
    desk.run(Action::Done).await.unwrap();
    eventually("the helper still runs", || helpers().is_empty()).await;
    desk.look().await;
    assert_eq!(desk.user.asked(), 1, "the consent outlives the control");
    desk.run(Action::Done).await.unwrap();
    eventually("the helper still runs", || helpers().is_empty()).await;
    is_locked.store(true, Ordering::Relaxed);
    assert_eq!(desk.run(look()).await, Err(ControlError::Locked));
    is_locked.store(false, Ordering::Relaxed);
    desk.look().await;
    assert_eq!(desk.user.asked(), 2);
    // The same when no agent wants anything while it is locked.
    desk.run(Action::Done).await.unwrap();
    eventually("the helper still runs", || helpers().is_empty()).await;
    is_locked.store(true, Ordering::Relaxed);
    tokio::time::sleep(Duration::from_millis(1500)).await;
    is_locked.store(false, Ordering::Relaxed);
    desk.look().await;
    assert_eq!(desk.user.asked(), 3);
}

async fn a_minimized_window_comes_back_behind_the_others() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    used.ask(program::MINIMIZE);
    let text = desk.look().await;
    assert!(text.contains("\"Zapisz\""), "{text}");
    let window = HWND(used.window as *mut _);
    // SAFETY: plain queries.
    unsafe {
        assert!(!IsIconic(window).as_bool());
        assert_ne!(GetForegroundWindow(), window);
    }
}

async fn a_program_is_started_by_its_name() {
    let dir = tempfile::tempdir().unwrap();
    // It opens its window without a log of its own.
    let path = dir.path().join("Nowe okno.exe");
    std::fs::copy(std::env::current_exe().unwrap(), &path).unwrap();
    let desk = Desk::new(Scope::Only(vec![path]), Said::Yes);
    let done = desk.run(Action::Open { program: "nowe okno".into() }).await.unwrap();
    assert!(done.text.starts_with("Started.") && done.text.contains("\"Zapisz\""), "{}", done.text);
    assert_eq!(desk.user.asked(), 1);
    assert!(matches!(desk.run(Action::Open { program: "cmd".into() }).await, Err(ControlError::NoProgram { .. })));
    // It belongs to the helper in a check, so it goes with it.
    desk.control.stop();
    tokio::time::sleep(Duration::from_millis(300)).await;
}

async fn the_frame_is_around_the_window_and_above_nothing_else() {
    let used = Used::start("Okienko.exe");
    let other = Used::start("Inne.exe");
    let desk = Desk::of(&used);
    desk.look().await;
    let strips = strips();
    assert_eq!(strips.len(), 4);
    let (window, front) = (used.rect(), other.rect());
    assert_eq!(front.left, window.left, "the other window lies on top of this one");
    let order = order();
    let at = |window: isize| order.iter().position(|w| *w == window).unwrap();
    for strip in &strips {
        assert!(at(*strip) < at(used.window), "above the window");
        assert!(at(*strip) > at(other.window), "and below the one in front of it");
        let place = rect(*strip);
        assert!(
            place.left >= window.left && place.right <= window.right && place.bottom <= window.bottom,
            "{place:?} {window:?}"
        );
    }
    desk.run(Action::Done).await.unwrap();
    eventually("the frame stays", || self::strips().is_empty()).await;
}

async fn a_huge_window_is_cut_and_gives_no_picture() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    used.ask(program::LOTS);
    let started = Instant::now();
    let text = desk.look().await;
    println!("3000 elements more: {} ms, {} characters", started.elapsed().as_millis(), text.chars().count());
    assert!(text.chars().count() <= 6500 && text.contains("(not everything could be read)"));
    // A password field may be among what was not read.
    let picture = desk.run(Action::Picture { target: Target::Window(1), area: None }).await;
    assert_eq!(picture, Err(ControlError::NoPicture { why: PictureProblem::Passwords }));
}

type Check = (&'static str, fn() -> BoxFuture<'static, ()>);

macro_rules! checks {
    ($($name:ident),* $(,)?) => { &[$((stringify!($name), || Box::pin($name()))),*] };
}

const CHECKS: &[Check] = checks![
    a_window_is_read_without_its_password,
    a_press_works_from_behind_and_takes_no_focus,
    a_new_window_is_told,
    every_step_is_told_to_the_app,
    a_choice_opens_and_is_used,
    tabs_trees_and_toolbars_work,
    what_needs_the_mouse_is_refused,
    a_final_press_asks_every_time,
    a_box_that_deletes_is_asked_about_with_its_state,
    an_entry_that_came_with_a_final_one_asks,
    a_question_with_an_ok_asks_too,
    lines_out_of_sight_belong_to_the_question,
    a_chosen_line_out_of_sight_is_told,
    a_question_tells_what_is_chosen_behind_it,
    beside_a_page_of_passwords_nothing_out_of_sight_is_read,
    a_typed_code_is_told_to_nobody_but_the_user,
    a_picture_shows_no_code_that_the_text_marks,
    a_column_of_passwords_is_not_read_out,
    a_question_drawn_in_the_window_asks_too,
    a_yes_is_not_taken_for_another_question,
    a_window_that_never_holds_still_gets_no_final_press,
    a_question_that_comes_while_the_window_is_read_asks,
    a_slider_that_pays_asks,
    a_question_gives_the_name_as_it_is_drawn,
    a_password_that_is_shown_stays_hidden,
    what_was_not_read_asks_too,
    another_program_in_the_window_is_hidden,
    a_part_that_hangs_is_told_and_makes_a_press_ask,
    only_its_own_web_view_is_a_part_of_a_window,
    text_goes_into_a_field,
    a_format_is_not_lost_by_an_addition,
    what_the_user_writes_meanwhile_is_not_lost,
    a_long_document_is_read_to_its_end,
    a_password_field_gets_nothing,
    a_button_with_another_name_is_not_pressed,
    a_list_scrolls,
    a_wait_ends_with_the_text,
    the_password_is_painted_over_in_a_picture,
    a_browser_without_its_page_gives_no_picture,
    a_stop_during_a_hung_read_is_quick,
    nothing_happens_after_a_cancel,
    a_program_that_is_never_used_is_not_even_read,
    a_store_of_passwords_in_a_browser_is_not_read,
    each_program_of_a_shared_host_asks_by_itself,
    two_programs_with_one_name_are_never_guessed,
    a_consent_to_look_starts_nothing,
    a_stop_is_for_every_agent,
    an_old_ticket_does_nothing,
    an_entry_with_a_final_name_asks_every_time,
    the_helper_works_for_the_app_only,
    an_editor_is_only_read,
    a_check_sees_only_its_own_program,
    unimux_never_uses_itself,
    a_consent_is_for_one_chat_and_one_agent_acts,
    nobody_there_means_no_control,
    five_idle_minutes_and_the_helper_goes,
    a_consent_ends_also_after_the_control,
    a_helper_that_dies_is_started_again,
    a_number_of_an_earlier_helper_means_nothing,
    a_press_nobody_heard_about_may_have_happened,
    the_control_ends_also_without_its_helper,
    a_yes_after_the_turn_starts_nothing,
    a_question_may_take_longer_than_the_idle_time,
    a_lock_withdraws_the_consents_also_without_a_helper,
    a_minimized_window_comes_back_behind_the_others,
    a_program_is_started_by_its_name,
    the_frame_is_around_the_window_and_above_nothing_else,
    a_huge_window_is_cut_and_gives_no_picture,
];

/// The numbers of the first look: how long, how long a text, how much memory.
async fn measure() {
    let used = Used::start("Okienko.exe");
    let desk = Desk::of(&used);
    let started = Instant::now();
    desk.run(Action::Programs).await.unwrap();
    println!("helper started and asked for the programs: {} ms", started.elapsed().as_millis());
    let started = Instant::now();
    let text = desk.look().await;
    println!("first look: {} ms, {} characters", started.elapsed().as_millis(), text.chars().count());
    for _ in 0..3 {
        let started = Instant::now();
        desk.look().await;
        println!("look: {} ms", started.elapsed().as_millis());
    }
    let started = Instant::now();
    let picture = desk.run(Action::Picture { target: Target::Window(1), area: None }).await.unwrap().picture.unwrap();
    let (time, kilobytes) = (started.elapsed().as_millis(), picture.data.len() * 3 / 4 / 1024);
    println!("picture: {time} ms, {} x {}, {kilobytes} KB", picture.width, picture.height);
    for name in ["Zapisz", "Aktywne"] {
        let started = Instant::now();
        desk.run(click(number(&text, &format!("\"{name}\"")))).await.unwrap();
        println!("press {name}: {} ms", started.elapsed().as_millis());
    }
    for pid in helpers() {
        println!("helper: {:.1} MiB private", private_bytes(pid) as f64 / 1024.0 / 1024.0);
    }
    println!("\n{text}");
}

/// Runs what the arguments name. An option of `cargo test` is no name.
pub fn run(args: &[String]) -> i32 {
    let names: Vec<&String> = args.iter().filter(|arg| !arg.starts_with('-')).collect();
    let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
    if args.iter().any(|arg| arg == "--measure") {
        runtime.block_on(measure());
        return 0;
    }
    let mut failed = 0;
    for (name, check) in CHECKS {
        if !names.is_empty() && !names.iter().any(|wanted| name.contains(wanted.as_str())) {
            continue;
        }
        let started = Instant::now();
        let is_ok = runtime.block_on(async { tokio::spawn(check()).await }).is_ok();
        failed += i32::from(!is_ok);
        println!("check {name} ... {} ({} ms)", if is_ok { "ok" } else { "FAILED" }, started.elapsed().as_millis());
    }
    failed.min(1)
}

/// Whether this process has the name `cargo` gave the test, and is no copy of it.
pub fn is_this_test() -> bool {
    std::env::current_exe().is_ok_and(|path| path.file_name().is_some_and(|name| name.to_string_lossy().starts_with("desktop-")))
}
