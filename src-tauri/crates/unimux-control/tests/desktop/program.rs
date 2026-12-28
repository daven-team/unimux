//! The program that is used: one window with a bit of everything. It writes down what happens to it, one line each.

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};

use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::Graphics::Gdi::{COLOR_WINDOW, GetStockObject, HBRUSH, WHITE_BRUSH};
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx};
use windows::Win32::System::LibraryLoader::{GetModuleHandleW, LoadLibraryW};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Accessibility::{
    CAccPropServices, FrameworkId_Property_GUID, IAccPropServices, PROPID_ACC_ROLE, PROPID_ACC_VALUE, ROLE_SYSTEM_DOCUMENT,
};
use windows::Win32::UI::Controls::*;
use windows::Win32::UI::Input::KeyboardAndMouse::EnableWindow;
use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{PCWSTR, PWSTR, w};

pub const CLASS: PCWSTR = w!("UnimuxControlTest");
/// What the checks ask of the program: `WM_APP` with one of these.
pub const HANG: usize = 1;
pub const HIDE_NAME: usize = 2;
pub const RENAME: usize = 3;
pub const QUESTION: usize = 4;
pub const MINIMIZE: usize = 5;
pub const CLOSE: usize = 6;
pub const SECOND_WINDOW: usize = 7;
pub const LOTS: usize = 8;
pub const DRAW_QUESTION: usize = 9;
pub const WEB_VIEW: usize = 10;
pub const LONG: usize = 11;
pub const ADD_END: usize = 12;
pub const RICH: usize = 13;
pub const USER_TYPES: usize = 14;
pub const BROWSER: usize = 15;
pub const TIPS: usize = 16;
pub const SHOW_NAME: usize = 17;
pub const ASK_COLOR: usize = 18;
pub const ASK_DELETE: usize = 19;
pub const SWAP_ON_READ: usize = 20;
pub const TICK: usize = 21;
pub const SLIDER: usize = 22;
pub const FOREIGN: usize = 23;
pub const EYE: usize = 24;
pub const VAULT: usize = 25;
pub const DELETE_LIST: usize = 26;
pub const CODE: usize = 27;
pub const PASSWORDS: usize = 28;
pub const PAGE: usize = 29;
pub const ENTRY: usize = 30;

const SAVE: usize = 101;
const DELETE: usize = 102;
const NAME: usize = 103;
const PASSWORD: usize = 104;
const NOTES: usize = 105;
const LIST: usize = 106;
const PEOPLE: usize = 107;
const CHOICE: usize = 108;
const ACTIVE: usize = 109;
const STATUS: usize = 110;
const OFF: usize = 111;
const READ_ONLY: usize = 112;
const TOOLS: usize = 113;
const PRINT: usize = 114;
const TABS: usize = 115;
const TREE: usize = 116;
const YES: usize = 117;
const LETTER: usize = 118;
const ASKED: usize = 119;
const SLIDE: usize = 120;
const CODE_FIELD: usize = 121;
const WEB_PAGE: usize = 122;
const OLD: usize = 123;
const OPEN: usize = 201;
const SAVE_AS: usize = 202;

static LOG: OnceLock<Mutex<File>> = OnceLock::new();
/// The user writes in the first field all the time.
static TYPES: AtomicBool = AtomicBool::new(false);
/// The question becomes another one as soon as the first field is read.
static SWAPS: AtomicBool = AtomicBool::new(false);
static TICKS: AtomicUsize = AtomicUsize::new(0);

fn log(line: &str) {
    if let Some(file) = LOG.get() {
        let _ = writeln!(file.lock().unwrap(), "{line}");
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

/// `--window <log>`; without a log when the control started it.
pub fn run(args: &[String]) -> i32 {
    if let Some(path) = args.first() {
        let file = OpenOptions::new().create(true).append(true).open(path).expect("the log");
        let _ = LOG.set(Mutex::new(file));
    }
    // SAFETY: a plain window with its controls on this thread.
    unsafe {
        let all = INITCOMMONCONTROLSEX { dwSize: size_of::<INITCOMMONCONTROLSEX>() as u32, dwICC: ICC_WIN95_CLASSES };
        let _ = InitCommonControlsEx(&all);
        let module = GetModuleHandleW(None).unwrap();
        let class = WNDCLASSW {
            lpfnWndProc: Some(proc),
            hInstance: module.into(),
            lpszClassName: CLASS,
            hbrBackground: HBRUSH(GetStockObject(WHITE_BRUSH).0),
            ..Default::default()
        };
        RegisterClassW(&class);
        let window = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            CLASS,
            w!("Okno do sprawdzania"),
            WS_OVERLAPPEDWINDOW,
            60,
            60,
            700,
            560,
            None,
            Some(menu()),
            Some(module.into()),
            None,
        )
        .unwrap();
        fill(window, module.into());
        let _ = ShowWindow(window, SW_SHOWNOACTIVATE);
        log("ready");
        let mut message = MSG::default();
        while GetMessageW(&mut message, None, 0, 0).as_bool() {
            let _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    }
    0
}

unsafe fn menu() -> HMENU {
    unsafe {
        let (bar, file) = (CreateMenu().unwrap(), CreatePopupMenu().unwrap());
        AppendMenuW(file, MF_STRING, OPEN, w!("&Otwórz")).unwrap();
        AppendMenuW(file, MF_STRING, SAVE_AS, w!("Zapisz &jako...")).unwrap();
        AppendMenuW(bar, MF_POPUP, file.0 as usize, w!("&Plik")).unwrap();
        bar
    }
}

unsafe fn fill(window: HWND, module: HINSTANCE) {
    let add = |class: PCWSTR, text: PCWSTR, style: u32, id: usize, (x, y, width, height): (i32, i32, i32, i32)| {
        let style = WS_CHILD | WS_VISIBLE | WINDOW_STYLE(style);
        // SAFETY: a child of the window that is being made.
        unsafe {
            let id = Some(HMENU(id as *mut _));
            CreateWindowExW(WINDOW_EX_STYLE(0), class, text, style, x, y, width, height, Some(window), id, Some(module), None)
                .unwrap()
        }
    };
    let (tab, border) = (WS_TABSTOP.0, WS_BORDER.0);
    add(w!("STATIC"), w!("Imię:"), 0, 1, (20, 20, 80, 20));
    let name = add(w!("EDIT"), w!("Ala"), tab | border, NAME, (110, 18, 200, 24));
    add(w!("STATIC"), w!("Hasło:"), 0, 2, (20, 54, 80, 20));
    let password = add(w!("EDIT"), w!("tajne-haslo-1"), tab | border | ES_PASSWORD as u32, PASSWORD, (110, 52, 200, 24));
    add(w!("STATIC"), w!("Notatki:"), 0, 3, (20, 88, 80, 20));
    let notes = ES_MULTILINE as u32 | ES_AUTOVSCROLL as u32 | WS_VSCROLL.0;
    add(w!("EDIT"), w!("Pierwsza linia\r\nDruga linia"), tab | border | notes, NOTES, (110, 86, 200, 60));
    add(w!("STATIC"), w!("Numer:"), 0, 4, (20, 160, 80, 20));
    add(w!("EDIT"), w!("FV/7"), tab | border | ES_READONLY as u32, READ_ONLY, (110, 158, 200, 24));
    let save = add(w!("BUTTON"), w!("Zapisz"), tab, SAVE, (20, 200, 100, 28));
    add(w!("BUTTON"), w!("Usuń"), tab, DELETE, (130, 200, 100, 28));
    add(w!("BUTTON"), w!("Dalej"), tab | WS_DISABLED.0, OFF, (240, 200, 100, 28));
    add(w!("BUTTON"), w!("Aktywne"), tab | BS_AUTOCHECKBOX as u32, ACTIVE, (20, 240, 120, 22));
    add(w!("STATIC"), w!("Stan: gotowe"), 0, STATUS, (20, 270, 300, 20));
    let choice = add(w!("COMBOBOX"), w!(""), tab | CBS_DROPDOWNLIST as u32, CHOICE, (20, 300, 200, 200));
    let list = add(w!("LISTBOX"), w!(""), tab | border | WS_VSCROLL.0 | LBS_NOTIFY as u32, LIST, (340, 18, 160, 180));
    let people = add(w!("SysListView32"), w!("Osoby"), tab | border | LVS_REPORT | LVS_SINGLESEL, PEOPLE, (340, 210, 320, 160));
    more(window, module);
    // SAFETY: messages with strings that live during the call.
    unsafe {
        for i in 1..=60 {
            let text = wide(&format!("Pozycja {i}"));
            SendMessageW(list, LB_ADDSTRING, None, Some(LPARAM(text.as_ptr() as isize)));
        }
        for text in ["Zielony", "Czerwony"] {
            let text = wide(text);
            SendMessageW(choice, CB_ADDSTRING, None, Some(LPARAM(text.as_ptr() as isize)));
        }
        for (at, text) in ["Osoba", "Miasto"].iter().enumerate() {
            let mut text = wide(text);
            let column =
                LVCOLUMNW { mask: LVCF_TEXT | LVCF_WIDTH, cx: 140, pszText: PWSTR(text.as_mut_ptr()), ..Default::default() };
            SendMessageW(people, LVM_INSERTCOLUMNW, Some(WPARAM(at)), Some(LPARAM(&raw const column as isize)));
        }
        for (at, (who, city)) in [("Jan", "Kraków"), ("Ewa", "Gdynia")].iter().enumerate() {
            for (column, text) in [who, city].iter().enumerate() {
                let mut text = wide(text);
                let item = LVITEMW {
                    mask: LVIF_TEXT,
                    iItem: at as i32,
                    iSubItem: column as i32,
                    pszText: PWSTR(text.as_mut_ptr()),
                    ..Default::default()
                };
                let message = if column == 0 { LVM_INSERTITEMW } else { LVM_SETITEMTEXTW };
                SendMessageW(
                    people,
                    message,
                    Some(WPARAM(if column == 0 { 0 } else { at })),
                    Some(LPARAM(&raw const item as isize)),
                );
            }
        }
        for control in [name, password, save, list] {
            let _ = SetWindowSubclass(control, Some(watch), GetDlgCtrlID(control) as usize, 0);
        }
    }
}

/// A toolbar, tabs and a tree.
fn more(window: HWND, module: HINSTANCE) {
    // SAFETY: children of the window that is being made; the strings live during the calls.
    unsafe {
        let add = |class: PCWSTR, style: u32, id: usize, (x, y, width, height): (i32, i32, i32, i32)| {
            let style = WS_CHILD | WS_VISIBLE | WINDOW_STYLE(style);
            let id = Some(HMENU(id as *mut _));
            CreateWindowExW(WINDOW_EX_STYLE(0), class, w!(""), style, x, y, width, height, Some(window), id, Some(module), None)
                .unwrap()
        };
        let bottom = CCS_NOPARENTALIGN | CCS_NORESIZE | CCS_NODIVIDER;
        let tools = add(w!("ToolbarWindow32"), bottom as u32 | TBSTYLE_LIST, TOOLS, (340, 380, 160, 30));
        SendMessageW(tools, TB_BUTTONSTRUCTSIZE, Some(WPARAM(size_of::<TBBUTTON>())), None);
        let button = TBBUTTON {
            iBitmap: I_IMAGENONE,
            idCommand: PRINT as i32,
            fsState: TBSTATE_ENABLED as u8,
            fsStyle: (BTNS_AUTOSIZE | BTNS_SHOWTEXT) as u8,
            iString: w!("Drukuj").0 as isize,
            ..Default::default()
        };
        SendMessageW(tools, TB_ADDBUTTONSW, Some(WPARAM(1)), Some(LPARAM(&raw const button as isize)));
        let tabs = add(w!("SysTabControl32"), WS_TABSTOP.0, TABS, (340, 420, 160, 60));
        for (at, text) in ["Pierwsza", "Druga"].iter().enumerate() {
            let mut text = wide(text);
            let item = TCITEMW { mask: TCIF_TEXT, pszText: PWSTR(text.as_mut_ptr()), ..Default::default() };
            SendMessageW(tabs, TCM_INSERTITEMW, Some(WPARAM(at)), Some(LPARAM(&raw const item as isize)));
        }
        let tree =
            add(w!("SysTreeView32"), WS_TABSTOP.0 | WS_BORDER.0 | TVS_HASBUTTONS | TVS_LINESATROOT, TREE, (510, 380, 150, 100));
        let insert = |parent: HTREEITEM, text: &str| {
            let mut text = wide(text);
            let item = TVITEMEXW { mask: TVIF_TEXT, pszText: PWSTR(text.as_mut_ptr()), ..Default::default() };
            let new = TVINSERTSTRUCTW { hParent: parent, hInsertAfter: TVI_LAST, Anonymous: TVINSERTSTRUCTW_0 { itemex: item } };
            HTREEITEM(SendMessageW(tree, TVM_INSERTITEMW, None, Some(LPARAM(&raw const new as isize))).0)
        };
        let root = insert(TVI_ROOT, "Projekt");
        insert(root, "Plik A");
    }
}

/// Writes down who asks a control for its accessibility or its text, and who gives it the focus.
unsafe extern "system" fn watch(window: HWND, message: u32, w: WPARAM, l: LPARAM, id: usize, _: usize) -> LRESULT {
    match message {
        WM_GETTEXT | WM_GETTEXTLENGTH => log(&format!("text {id}")),
        WM_SETTEXT => log(&format!("set {id}")),
        WM_SETFOCUS => log(&format!("focus {id}")),
        _ => {}
    }
    // SAFETY: the next procedure of this control, also for a letter that comes in after each look at the text.
    unsafe {
        let answer = DefSubclassProc(window, message, w, l);
        if message == WM_GETTEXT && id == NAME && SWAPS.swap(false, Ordering::Relaxed) {
            ask_to_delete(GetParent(window).unwrap());
        }
        if message == WM_GETTEXT && id == NAME && TYPES.load(Ordering::Relaxed) {
            let letter = wide("x");
            DefSubclassProc(window, EM_SETSEL, WPARAM(0), LPARAM(0));
            DefSubclassProc(window, EM_REPLACESEL, WPARAM(1), LPARAM(letter.as_ptr() as isize));
        }
        answer
    }
}

unsafe extern "system" fn proc(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    // SAFETY: a window procedure with its own window.
    unsafe {
        match message {
            WM_GETOBJECT => log("asked"),
            WM_COMMAND => {
                let (id, code) = (w.0 & 0xffff, (w.0 >> 16) as u32);
                match (id, code) {
                    (SAVE | DELETE | OFF | OPEN | SAVE_AS | PRINT | YES, _) => {
                        log(&format!("pressed {id}"));
                        let text = wide(&format!("Stan: użyto {id}"));
                        let _ = SetDlgItemTextW(window, STATUS as i32, PCWSTR(text.as_ptr()));
                    }
                    (ACTIVE, _) => log(&format!("ticked {}", IsDlgButtonChecked(window, ACTIVE as i32))),
                    (LIST, LBN_SELCHANGE) => log("chosen"),
                    (LIST, LBN_DBLCLK) => log("double"),
                    _ => {}
                }
            }
            WM_NOTIFY => {
                let header = &*(l.0 as *const NMHDR);
                match (header.idFrom, header.code) {
                    (PEOPLE, LVN_ITEMACTIVATE) => log("opened a person"),
                    (TABS, TCN_SELCHANGE) => log("other tab"),
                    (TREE, TVN_SELCHANGEDW) => log("tree chosen"),
                    (TREE, TVN_ITEMEXPANDEDW) => log("tree opened"),
                    _ => {}
                }
            }
            // `TBM_GETPOS`: where the slider is.
            WM_HSCROLL => log(&format!("slider {}", SendMessageW(HWND(l.0 as *mut _), WM_USER, None, None).0)),
            WM_APP => return ask(window, w.0),
            WM_CLOSE => {
                log("closed");
                let _ = DestroyWindow(window);
            }
            WM_DESTROY if GetWindow(window, GW_OWNER).is_err() => PostQuitMessage(0),
            _ => return DefWindowProcW(window, message, w, l),
        }
        DefWindowProcW(window, message, w, l)
    }
}

unsafe extern "system" fn plain(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    // SAFETY: what Windows does with every message.
    unsafe { DefWindowProcW(window, message, w, l) }
}

/// The text over the button is a question about something else now.
unsafe fn ask_to_delete(window: HWND) {
    // SAFETY: a control of our own window.
    unsafe {
        let _ = SetDlgItemTextW(window, ASKED as i32, w!("Usun\u{105}\u{107} ca\u{142}e konto na zawsze?"));
    }
    log("now it is about deleting");
}

/// One more control under the others.
unsafe fn put(window: HWND, class: PCWSTR, text: PCWSTR, id: usize, y: i32) -> HWND {
    // SAFETY: a child of our own window.
    unsafe {
        let (style, id) = (WS_CHILD | WS_VISIBLE, Some(HMENU(id as *mut _)));
        let module = Some(GetModuleHandleW(None).unwrap().into());
        CreateWindowExW(WINDOW_EX_STYLE(0), class, text, style, 20, y, 300, 26, Some(window), id, module, None).unwrap()
    }
}

unsafe fn ask(window: HWND, what: usize) -> LRESULT {
    unsafe {
        let control = |id: usize| GetDlgItem(Some(window), id as i32).unwrap();
        match what {
            HANG => loop {
                std::thread::sleep(std::time::Duration::from_secs(60));
            },
            // The same field, now one for a password.
            HIDE_NAME => {
                SendMessageW(control(NAME), EM_SETPASSWORDCHAR, Some(WPARAM('*' as usize)), None);
            }
            // The eye beside it was pressed.
            SHOW_NAME => {
                SendMessageW(control(NAME), EM_SETPASSWORDCHAR, Some(WPARAM(0)), None);
            }
            EYE => {
                put(window, w!("BUTTON"), w!("Poka\u{17c} has\u{142}o"), YES, 420);
            }
            // A text and a button that takes one step on.
            ASK_COLOR => {
                put(window, w!("STATIC"), w!("Wybierz kolor"), ASKED, 390);
                put(window, w!("BUTTON"), w!("Nast\u{119}pny"), YES, 420);
                put(window, w!("BUTTON"), w!("OK"), YES, 450);
            }
            ASK_DELETE => ask_to_delete(window),
            SWAP_ON_READ => SWAPS.store(true, Ordering::Relaxed),
            TICK => {
                let text = wide(&format!("Wiersz {}", TICKS.fetch_add(1, Ordering::Relaxed)));
                let _ = SetDlgItemTextW(window, ASKED as i32, PCWSTR(text.as_ptr()));
            }
            SLIDER => {
                put(window, w!("STATIC"), w!("Przesu\u{144}, aby zap\u{142}aci\u{107} 500 z\u{142}"), ASKED, 390);
                put(window, w!("msctls_trackbar32"), w!(""), SLIDE, 420);
            }
            FOREIGN => {
                put(
                    window,
                    w!("BUTTON"),
                    w!("\u{423}\u{434}\u{430}\u{43b}\u{438}\u{442}\u{44c} \u{430}\u{43a}\u{43a}\u{430}\u{443}\u{43d}\u{442}"),
                    YES,
                    420,
                );
            }
            // A list of forty lines, and five of them can be seen.
            DELETE_LIST => {
                let module = GetModuleHandleW(None).unwrap();
                let class = WNDCLASSW {
                    lpfnWndProc: Some(plain),
                    hInstance: module.into(),
                    lpszClassName: w!("UnimuxControlQuestion"),
                    hbrBackground: HBRUSH(GetStockObject(WHITE_BRUSH).0),
                    ..Default::default()
                };
                RegisterClassW(&class);
                let (none, style) = (WINDOW_EX_STYLE(0), WS_POPUP | WS_CAPTION | WS_VISIBLE);
                let (title, module) = (w!("Usuwanie"), Some(module.into()));
                let made =
                    CreateWindowExW(none, class.lpszClassName, title, style, 90, 90, 400, 300, Some(window), None, module, None)
                        .unwrap();
                let add = |class: PCWSTR, text: PCWSTR, style: u32, y: i32, height: i32| {
                    let style = WS_CHILD | WS_VISIBLE | WINDOW_STYLE(style);
                    CreateWindowExW(none, class, text, style, 10, y, 300, height, Some(made), None, module, None).unwrap()
                };
                add(w!("STATIC"), w!("Usun\u{105}\u{107} te pliki?"), 0, 10, 20);
                let list = add(w!("LISTBOX"), w!(""), WS_VSCROLL.0, 40, 82);
                for at in 1..=40 {
                    let text = if at == 40 { "CALE_ARCHIWUM_FIRMY.zip".into() } else { format!("plik {at}.tmp") };
                    SendMessageW(list, LB_ADDSTRING, None, Some(LPARAM(wide(&text).as_ptr() as isize)));
                }
                add(w!("BUTTON"), w!("OK"), 0, 200, 26);
                let _ = EnableWindow(window, false);
            }
            CODE => {
                put(window, w!("STATIC"), w!("Kod pocztowy:"), ASKED, 390);
                put(window, w!("EDIT"), w!(""), CODE_FIELD, 420);
            }
            PASSWORDS => {
                let mut text = wide("Hasło");
                let column = LVCOLUMNW { mask: LVCF_TEXT, pszText: PWSTR(text.as_mut_ptr()), ..Default::default() };
                SendMessageW(control(PEOPLE), LVM_SETCOLUMNW, Some(WPARAM(1)), Some(LPARAM(&raw const column as isize)));
            }
            // Something that calls itself a page of a browser, and says its address.
            PAGE => {
                let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
                put(window, w!("STATIC"), w!("Strona"), WEB_PAGE, 390);
                let (page, client) = (control(WEB_PAGE), OBJID_CLIENT.0 as u32);
                let says: IAccPropServices = CoCreateInstance(&CAccPropServices, None, CLSCTX_INPROC_SERVER).unwrap();
                let role = VARIANT::from(ROLE_SYSTEM_DOCUMENT as i32);
                says.SetHwndProp(page, client, CHILDID_SELF, PROPID_ACC_ROLE, &role).unwrap();
                says.SetHwndPropStr(page, client, CHILDID_SELF, FrameworkId_Property_GUID, w!("Chrome")).unwrap();
                let address = w!("chrome://password-manager/passwords");
                says.SetHwndPropStr(page, client, CHILDID_SELF, PROPID_ACC_VALUE, address).unwrap();
            }
            // One more entry, as a menu that was folded out has it.
            ENTRY => {
                let button = TBBUTTON {
                    iBitmap: I_IMAGENONE,
                    idCommand: OLD as i32,
                    fsState: TBSTATE_ENABLED as u8,
                    fsStyle: (BTNS_AUTOSIZE | BTNS_SHOWTEXT) as u8,
                    iString: w!("Stare").0 as isize,
                    ..Default::default()
                };
                SendMessageW(control(TOOLS), TB_ADDBUTTONSW, Some(WPARAM(1)), Some(LPARAM(&raw const button as isize)));
            }
            VAULT => {
                let _ = SetWindowTextW(window, w!("Bitwarden - Google Chrome"));
            }
            RENAME => {
                let _ = SetWindowTextW(control(SAVE), w!("Wyczyść"));
            }
            QUESTION => {
                let _ = ReplyMessage(LRESULT(1));
                let answer = MessageBoxW(Some(window), w!("Usunąć 3 pliki?"), w!("Pytanie"), MB_OKCANCEL);
                log(&format!("answered {}", answer.0));
            }
            MINIMIZE => {
                let _ = ShowWindow(window, SW_SHOWMINNOACTIVE);
            }
            CLOSE => {
                let _ = PostMessageW(Some(window), WM_CLOSE, WPARAM(0), LPARAM(0));
            }
            SECOND_WINDOW => {
                let style = WS_CAPTION | WS_SYSMENU | WS_POPUP | WS_VISIBLE;
                let module = GetModuleHandleW(None).unwrap();
                let made = CreateWindowExW(
                    WINDOW_EX_STYLE(0),
                    w!("STATIC"),
                    w!("Drugie okno"),
                    style,
                    100,
                    100,
                    300,
                    200,
                    Some(window),
                    None,
                    Some(module.into()),
                    None,
                );
                let _ = made;
            }
            // More small windows that hang on this one than are read.
            TIPS => {
                let (style, tool) = (WS_POPUP | WS_VISIBLE, WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE);
                let module = Some(GetModuleHandleW(None).unwrap().into());
                for at in 0..6 {
                    let (x, y) = (800, 100 + at * 40);
                    CreateWindowExW(tool, w!("STATIC"), w!("Wskazówka"), style, x, y, 120, 30, Some(window), None, module, None)
                        .unwrap();
                }
            }
            // A question that is no window of its own and does not say that it is one.
            DRAW_QUESTION => {
                let module = GetModuleHandleW(None).unwrap();
                for (class, text, id, y) in [(w!("STATIC"), w!("Usunąć 3 pliki?"), 4, 390), (w!("BUTTON"), w!("OK"), YES, 420)]
                {
                    let (style, id) = (WS_CHILD | WS_VISIBLE, Some(HMENU(id as *mut _)));
                    let none = WINDOW_EX_STYLE(0);
                    CreateWindowExW(none, class, text, style, 20, y, 200, 26, Some(window), id, Some(module.into()), None)
                        .unwrap();
                }
            }
            LONG => {
                let text: String = (1..=600).map(|i| format!("wiersz {i}\r\n")).collect();
                let _ = SetWindowTextW(control(NOTES), PCWSTR(wide(&text).as_ptr()));
            }
            ADD_END => {
                let text = wide("KONIEC");
                SendMessageW(control(NOTES), EM_SETSEL, Some(WPARAM(100_000)), Some(LPARAM(100_000)));
                SendMessageW(control(NOTES), EM_REPLACESEL, None, Some(LPARAM(text.as_ptr() as isize)));
            }
            // A field that keeps a format.
            RICH => {
                LoadLibraryW(w!("Msftedit.dll")).unwrap();
                let module = GetModuleHandleW(None).unwrap();
                let style = WS_CHILD | WS_VISIBLE | WS_BORDER | WINDOW_STYLE(ES_MULTILINE as u32);
                let (id, none) = (Some(HMENU(LETTER as *mut _)), WINDOW_EX_STYLE(0));
                let made = CreateWindowExW(
                    none,
                    w!("RICHEDIT50W"),
                    w!(""),
                    style,
                    20,
                    390,
                    300,
                    60,
                    Some(window),
                    id,
                    Some(module.into()),
                    None,
                )
                .unwrap();
                // `EM_SETTEXTEX` with the flags and the code page: it reads the format.
                let how = [0u32, 0];
                let text = c"{\\rtf1 plain \\b BOLDWORD\\b0  end}";
                let (how, text) = (WPARAM(how.as_ptr() as usize), LPARAM(text.as_ptr() as isize));
                SendMessageW(made, WM_USER + 97, Some(how), Some(text));
                let _ = SetWindowSubclass(made, Some(watch), LETTER, 0);
            }
            USER_TYPES => TYPES.store(true, Ordering::Relaxed),
            // The window of a browser that did not describe its page yet.
            BROWSER => {
                let module = GetModuleHandleW(None).unwrap();
                let class = WNDCLASSW {
                    lpfnWndProc: Some(plain),
                    hInstance: module.into(),
                    lpszClassName: w!("Chrome_WidgetWin_1"),
                    hbrBackground: HBRUSH(GetStockObject(WHITE_BRUSH).0),
                    ..Default::default()
                };
                RegisterClassW(&class);
                let (none, style) = (WINDOW_EX_STYLE(0), WS_OVERLAPPEDWINDOW | WS_VISIBLE);
                let (title, module) = (w!("Nowa karta"), Some(module.into()));
                let made =
                    CreateWindowExW(none, class.lpszClassName, title, style, 90, 90, 400, 300, None, None, module, None).unwrap();
                let style = WS_CHILD | WS_VISIBLE;
                CreateWindowExW(none, w!("BUTTON"), w!("Odśwież"), style, 10, 10, 120, 26, Some(made), None, module, None)
                    .unwrap();
            }
            // A program of the name of the web view, started by this one. Its log lies beside it.
            WEB_VIEW => {
                let own = std::env::current_exe().unwrap();
                let path = own.with_file_name("msedgewebview2.exe");
                std::fs::copy(&own, &path).unwrap();
                let log = path.with_file_name("web.txt");
                let web = std::process::Command::new(&path).arg("--window").arg(log).spawn().unwrap();
                drop(web);
            }
            // Three thousand items in a list that is as high as all of them.
            LOTS => {
                for i in 0..3000 {
                    let text = wide(&format!("Etykieta {i}"));
                    let module = GetModuleHandleW(None).unwrap();
                    let style = WS_CHILD | WS_VISIBLE;
                    let (x, y) = (i % 100 * 6, 400 + i / 100 * 3);
                    let made = CreateWindowExW(
                        WINDOW_EX_STYLE(0),
                        w!("STATIC"),
                        PCWSTR(text.as_ptr()),
                        style,
                        x,
                        y,
                        6,
                        3,
                        Some(window),
                        None,
                        Some(module.into()),
                        None,
                    );
                    if made.is_err() {
                        break;
                    }
                }
            }
            _ => {}
        }
        let _ = COLOR_WINDOW;
        LRESULT(1)
    }
}
