//! Which programs an agent may use, which buttons ask every time, and which fields are secret. Pure rules in code: neither a
//! setting nor an agent can make the lists shorter.
//!
//! A program is told by the path of its process and by what its file says about itself, never by the title of a window.

use serde::{Deserialize, Serialize};

use crate::model::Barred;

/// What an agent may do with a program after the user allowed it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Group {
    /// Refused without a question, not even read.
    Never(Barred),
    OnlyLook,
    MayUse,
}

/// What is known about the process behind a window.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Facts {
    /// The full path of the program; None when Windows does not tell it.
    pub path: Option<String>,
    /// The package family of an app of the Store (`Name_publisher`).
    pub package: Option<String>,
    /// The description, the product and the original name in the program file.
    pub description: Option<String>,
    pub product: Option<String>,
    pub original: Option<String>,
    /// The class of the window; empty for a program that has none yet.
    pub class: String,
    /// It has more rights than a program the user starts by a click.
    pub is_elevated: bool,
    /// It belongs to unimux.
    pub is_own: bool,
}

impl Facts {
    /// What names the program in a consent: its package, so that an update does not ask again, or its path.
    pub fn key(&self) -> Option<String> {
        match &self.package {
            Some(package) => Some(format!("package:{}", package.to_lowercase())),
            None => self.path.as_ref().map(|path| path.replace('/', "\\").to_lowercase()),
        }
    }

    /// The name the user knows: the description of the file, or the file.
    pub fn name(&self) -> String {
        let said = self.description.as_deref().map(str::trim).filter(|name| !name.is_empty() && name.chars().count() <= 60);
        said.map_or_else(|| self.path.as_deref().map(file_stem).unwrap_or_default().to_string(), String::from)
    }

    /// The part of a program that draws web pages in it. Its elements belong to the window of that program.
    pub fn is_embedded_browser(&self) -> bool {
        self.path.as_deref().is_some_and(|path| file_stem(path).eq_ignore_ascii_case("msedgewebview2"))
    }

    /// Every name the program goes by, in small letters without `.exe`.
    fn names(&self) -> Vec<String> {
        let files = [self.path.as_deref().map(file_stem), self.original.as_deref().map(file_stem)];
        let said = [self.description.as_deref(), self.product.as_deref()];
        let package = self.package.as_deref().map(|package| package.split('_').next().unwrap_or(package));
        let all = files.into_iter().chain(said).chain([package]).flatten();
        all.map(|name| name.trim().to_lowercase()).filter(|name| !name.is_empty()).collect()
    }
}

/// `C:\x\Notepad.exe` -> `Notepad`.
pub fn file_stem(path: &str) -> &str {
    let file = path.rsplit(['\\', '/']).next().unwrap_or(path);
    let is_program =
        file.len() > 4 && file.is_char_boundary(file.len() - 4) && file[file.len() - 4..].eq_ignore_ascii_case(".exe");
    if is_program { &file[..file.len() - 4] } else { file }
}

/// Names of a list: `x` is the whole name, `x*` its beginning, `*x*` a part of it.
fn is_listed(list: &[&str], names: &[String]) -> bool {
    names.iter().any(|name| {
        list.iter().any(|entry| match (entry.strip_prefix('*'), entry.strip_suffix('*')) {
            (Some(rest), _) => name.contains(rest.trim_end_matches('*')),
            (None, Some(start)) => name.starts_with(start),
            (None, None) => name == entry,
        })
    })
}

const UNIMUX: &[&str] = &["unimux", "unimux-*", "unimux *"];

const PASSWORDS: &[&str] = &[
    "1password*",
    "*bitwarden*",
    "keepass*",
    "*keepassxc*",
    "lastpass*",
    "dashlane*",
    "nordpass*",
    "keeper",
    "keeper password*",
    "keeperpasswordmanager",
    "enpass*",
    "roboform*",
    "*proton pass*",
    "protonpass*",
    "sticky password*",
    "stpass",
    "pwsafe*",
    "password safe*",
    "passwordsafe*",
    "*password manager*",
    "buttercup*",
    "padloc*",
    "authy*",
    "winauth*",
    "ente auth*",
    "*authenticator*",
    "gpa",
    "kleopatra*",
    "exodus",
    "electrum*",
    "ledger live*",
    "ledger wallet*",
    "trezor suite*",
    "bitcoin-qt",
    "stickypassword*",
    "*keeweb*",
    "password depot*",
    "passworddepot*",
    "pwdepot*",
    "*safeincloud*",
    "safe in cloud*",
    "*passbolt*",
    "*psono*",
    "*vaultwarden*",
    "*password vault*",
    "*passwort-manager*",
    "*zoho vault*",
    "passwarden*",
    "logmeonce*",
    "heylogin*",
    "msecure*",
    "truekey*",
    "true key*",
    "kpm",
    "norton password*",
    "passky*",
    "strongbox*",
    "elpass*",
    "atomic wallet*",
    "atomicwallet*",
    "wasabi wallet*",
    "wassabee*",
    "sparrow wallet*",
    "monero*",
];

const SYSTEM: &[&str] = &[
    "consent",
    "credentialuibroker",
    "logonui",
    "lockapp",
    "winlogon",
    "sechealthui",
    "securityhealthhost",
    "securityhealthsystray",
    "microsoft.sechealthui",
    "microsoft.windows.sechealthui",
    "windows security*",
    "smartscreen",
    "useraccountcontrolsettings",
    "regedit",
    "regedt32",
    "registry editor",
    "taskmgr",
    "task manager",
    "mmc",
    "msconfig",
    "gpedit*",
    "secpol*",
    "control",
    "rundll32",
    "dllhost",
    "msiexec",
    "netplwiz",
    "optionalfeatures",
    "systempropertiesadvanced",
    "certmgr*",
    "procexp*",
    "procmon*",
    "processhacker*",
    "process hacker*",
    "systeminformer*",
    "system informer*",
    "autoruns*",
    "textinputhost",
    "osk",
];

const COMMANDS: &[&str] = &[
    "cmd",
    "conhost",
    "openconsole",
    "windowsterminal*",
    "windows terminal*",
    "microsoft.windowsterminal*",
    "wt",
    "powershell*",
    "windows powershell*",
    "pwsh*",
    "mintty*",
    "git-bash",
    "git-cmd",
    "bash",
    "sh",
    "zsh",
    "wsl*",
    "windows subsystem for linux*",
    "ubuntu*",
    "debian",
    "kali*",
    "msys2*",
    "mingw*",
    "ucrt64",
    "clang64",
    "cygwin*",
    "alacritty*",
    "wezterm*",
    "kitty*",
    "hyper",
    "tabby*",
    "conemu*",
    "cmder*",
    "warp",
    "warp terminal*",
    "ghostty*",
    "rio",
    "rio terminal*",
    "waveterm*",
    "wave terminal*",
    "fluentterminal*",
    "termius*",
    "plink",
    "mobaxterm*",
    "securecrt*",
    "xshell*",
    "bitvise*",
    "mshta",
    "wscript",
    "cscript",
    // Start menus and launchers: what is typed there starts programs.
    "searchhost",
    "searchapp",
    "searchui",
    "startmenuexperiencehost",
    "shellexperiencehost",
    "startmenu*",
    "open-shell*",
    "powertoys*",
    "powerlauncher*",
    "microsoft.cmdpal*",
    "microsoft.powertoys*",
    "command palette*",
    "everything",
    "flow.launcher*",
    "flow launcher*",
    "wox*",
    "listary*",
    "raycast*",
    "keypirinha*",
    "launchy*",
    "autohotkey*",
    "powerautomate*",
    "pad.*",
    "power automate*",
    "*putty*",
    "kitty_portable*",
    "pageant*",
    "ttermpro*",
    "*tera term*",
    "teraterm*",
    "electerm*",
    "windterm*",
    "finalshell*",
    "nxshell*",
    "smartty*",
    "extraterm*",
    "zoc",
    "zoc7*",
    "zoc8*",
    "zoc terminal*",
    "poderosa*",
    "hyperterm*",
    "hypertrm*",
    "absolutetelnet*",
    "rlogin",
    "terminator*",
    "contour",
    "console2",
    "consolez",
];

const REMOTE: &[&str] = &[
    "mstsc",
    "msrdc*",
    "remote desktop*",
    "windowsapp",
    "microsoft.remotedesktop*",
    "vmconnect",
    "vmware*",
    "*virtualbox*",
    "qemu*",
    "virt-viewer*",
    "remote-viewer*",
    "windowssandbox*",
    "windows sandbox*",
    "hvsi*",
    "teamviewer*",
    "anydesk*",
    "rustdesk*",
    "parsec*",
    "*vnc*",
    "tvn*",
    "splashtop*",
    "logmein*",
    "chrome remote desktop*",
    "remoting_*",
    "citrix*",
    "wfica*",
    "wfcrun*",
    "moonlight*",
    "mremoteng*",
    "mremote*",
    "*royal ts*",
    "royalts*",
    "nxplayer*",
    "nxclient*",
    "nomachine*",
    "*ultraviewer*",
    "remotedesktopmanager*",
    "devolutions*",
    "*supremo*",
    "aeroadmin*",
    "ammyy*",
    "aa_v3*",
    "getscreen*",
    "dwagent*",
    "dwservice*",
    "iperius*",
    "zohoassist*",
    "zoho assist*",
    "screenconnect*",
    "connectwise*",
    "*bomgar*",
    "beyondtrust*",
    "gotomypc*",
    "quickassist*",
    "quick assist*",
    "microsoftcorporationii.quickassist*",
    "hoptodesk*",
    "*todesk*",
    "sunlogin*",
    "awesun*",
    "radmin*",
    "dameware*",
    "dcvviewer*",
    "nice dcv*",
    "horizon client*",
    "omnissa*",
    "amazon workspaces*",
    "workspacesclient*",
    "x2go*",
    "xming*",
    "vcxsrv*",
    "jumpdesktop*",
    "jump desktop*",
    "litemanager*",
    "romserver*",
    "romviewer*",
    "alpemix*",
    "thinlinc*",
    "steamlink*",
    "steam link*",
];

/// Windows a console draws, whoever they belong to: Windows names the program in the console as their owner.
const CONSOLE_CLASSES: &[&str] = &[
    "consolewindowclass",
    "pseudoconsolewindow",
    "cascadia_hosting_window_class",
    "mintty",
    "putty",
    "puttyconfigbox",
    // Tera Term: its terminal and its graphics.
    "vtwin32",
    "tekwin32",
    "kitty",
    "virtualconsoleclass",
    "conemu",
    "alacritty",
    "org.wezfurlong.wezterm",
];

/// File Explorer, Settings, editors with a terminal inside and file managers with a command line.
const ONLY_LOOK: &[&str] = &[
    "systemsettings",
    "windows.immersivecontrolpanel",
    "code",
    "code - *",
    "visual studio code*",
    "vscodium*",
    "codium*",
    "cursor*",
    "windsurf*",
    "trae*",
    "kiro*",
    "antigravity*",
    "void",
    "positron*",
    "zed",
    "zed *",
    "devenv*",
    "microsoft visual studio*",
    "visual studio*",
    "idea*",
    "intellij*",
    "pycharm*",
    "webstorm*",
    "phpstorm*",
    "goland*",
    "clion*",
    "rider*",
    "jetbrains*",
    "rubymine*",
    "rustrover*",
    "datagrip*",
    "dataspell*",
    "aqua*",
    "fleet",
    "studio",
    "studio64",
    "android studio*",
    "eclipse*",
    "netbeans*",
    "sublime_text*",
    "sublime text*",
    "notepad++*",
    "emacs*",
    "runemacs*",
    "gvim*",
    "neovide*",
    "nvim*",
    "rstudio*",
    "spyder*",
    "jupyterlab*",
    "matlab*",
    "totalcmd*",
    "total commander*",
    "doublecmd*",
    "double commander*",
    "freecommander*",
    "dopus*",
    "directory opus*",
    "xyplorer*",
    "q-dir*",
    "multicommander*",
    "far",
    "far manager*",
    "files",
    "files.app*",
    "winscp*",
];

/// The windows of File Explorer that show files. Everything else of it (the taskbar, the desktop, `Run`) starts programs.
const EXPLORER_CLASSES: &[&str] = &["cabinetwclass", "explorewclass"];

const BROWSERS: &[&str] = &[
    "chrome",
    "google chrome*",
    "chrome_proxy",
    "chromium*",
    "msedge",
    "msedge_proxy",
    "microsoft edge*",
    "firefox*",
    "brave*",
    "opera*",
    "vivaldi*",
    "arc",
    "zen",
    "zen browser*",
    "librewolf*",
    "waterfox*",
    "floorp*",
    "palemoon*",
    "pale moon*",
    "tor browser*",
    "duckduckgo*",
    "thorium*",
    "comet",
    "dia",
    "iexplore",
    "internet explorer*",
    "seamonkey*",
    "maxthon*",
    "yandex*",
    "browser",
];

/// The group of a program, or of one of its windows when `facts` has the class of one.
pub fn group(facts: &Facts) -> Group {
    if facts.is_own {
        return Group::Never(Barred::Unimux);
    }
    let class = facts.class.to_lowercase();
    if CONSOLE_CLASSES.contains(&class.as_str()) {
        return Group::Never(Barred::Commands);
    }
    if facts.path.as_deref().is_none_or(|path| path.trim().is_empty()) {
        return Group::Never(Barred::Unknown);
    }
    // The browser inside of another program: a window of its own is one of its tools.
    if facts.is_embedded_browser() {
        return Group::Never(Barred::Unknown);
    }
    let names = facts.names();
    let never = [
        (UNIMUX, Barred::Unimux),
        (PASSWORDS, Barred::Passwords),
        (SYSTEM, Barred::System),
        (COMMANDS, Barred::Commands),
        (REMOTE, Barred::Remote),
    ];
    if let Some((_, why)) = never.iter().find(|(list, _)| is_listed(list, &names)) {
        return Group::Never(*why);
    }
    if facts.is_elevated {
        return Group::Never(Barred::Administrator);
    }
    if facts.path.as_deref().map(file_stem).is_some_and(|stem| stem.eq_ignore_ascii_case("explorer")) {
        let shows_files = class.is_empty() || EXPLORER_CLASSES.contains(&class.as_str());
        return if shows_files { Group::OnlyLook } else { Group::Never(Barred::Commands) };
    }
    if is_listed(ONLY_LOOK, &names) { Group::OnlyLook } else { Group::MayUse }
}

/// A browser: the agent acts on pages where the user is signed in, so the question says it.
pub fn is_browser(facts: &Facts) -> bool {
    is_listed(BROWSERS, &facts.names())
}

/// Characters nobody sees: a program could hide a word from the rules with them, or turn the order of the rest around.
pub fn is_invisible(c: char) -> bool {
    matches!(c,
        '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{17b4}' | '\u{17b5}' | '\u{180b}'..='\u{180f}'
        | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{3164}'
        | '\u{fe00}'..='\u{fe0f}' | '\u{feff}' | '\u{ffa0}' | '\u{fff0}'..='\u{fffb}'
        | '\u{1bca0}'..='\u{1bca3}' | '\u{1d173}'..='\u{1d17a}' | '\u{e0000}'..='\u{e0fff}')
}

/// What is drawn over the letter before it: `o` and two dots are an `ö`. It belongs to a name the user reads, not to the
/// words the rules compare.
fn is_mark(c: char) -> bool {
    matches!(c,
        '\u{300}'..='\u{36f}' | '\u{483}'..='\u{489}' | '\u{1ab0}'..='\u{1aff}' | '\u{1dc0}'..='\u{1dff}'
        | '\u{20d0}'..='\u{20ff}' | '\u{fe20}'..='\u{fe2f}')
}

/// `text` in small letters without accents, as words.
pub fn words(text: &str) -> Vec<String> {
    let mut plain = String::with_capacity(text.len());
    for c in text.chars().flat_map(char::to_lowercase) {
        match c {
            'ą' | 'á' | 'à' | 'â' | 'ä' | 'ã' | 'å' | 'ă' | 'ā' => plain.push('a'),
            'ć' | 'ç' | 'č' | 'ċ' => plain.push('c'),
            'ď' | 'đ' => plain.push('d'),
            'ę' | 'é' | 'è' | 'ê' | 'ë' | 'ě' | 'ē' | 'ė' => plain.push('e'),
            'ğ' | 'ģ' | 'ġ' => plain.push('g'),
            'í' | 'ì' | 'î' | 'ï' | 'ı' | 'ī' | 'į' => plain.push('i'),
            'ķ' => plain.push('k'),
            'ł' | 'ĺ' | 'ľ' | 'ļ' => plain.push('l'),
            'ń' | 'ñ' | 'ň' | 'ņ' => plain.push('n'),
            'ó' | 'ò' | 'ô' | 'ö' | 'õ' | 'ő' | 'ø' | 'ō' => plain.push('o'),
            'ŕ' | 'ř' => plain.push('r'),
            'ś' | 'š' | 'ş' | 'ș' => plain.push('s'),
            'ß' => plain.push_str("ss"),
            'ť' | 'ţ' | 'ț' => plain.push('t'),
            'ú' | 'ù' | 'û' | 'ü' | 'ů' | 'ű' | 'ū' | 'ų' => plain.push('u'),
            'ý' | 'ÿ' => plain.push('y'),
            'ź' | 'ż' | 'ž' => plain.push('z'),
            'œ' => plain.push_str("oe"),
            'æ' => plain.push_str("ae"),
            // The mark of the key of a menu (`&Delete`) stands inside of a word, like what nobody sees.
            c if c == '&' || is_invisible(c) || is_mark(c) => {}
            c => plain.push(c),
        }
    }
    plain.split(|c: char| !c.is_alphanumeric()).filter(|word| !word.is_empty()).map(String::from).collect()
}

/// The words of a name in both ways it can be read. What stands inside of a word and is no letter belongs to it (`De&lete`),
/// or it is the gap between two (`Pay&Send`, `Pay_now`): the rules look at both. `S e n d` is one word as well.
fn readings(name: &str) -> [Vec<String>; 2] {
    let glued = words(&name.replace('_', ""));
    let mut whole: Vec<String> = Vec::with_capacity(glued.len());
    for letters in glued.chunk_by(|a, b| a.chars().count() == 1 && b.chars().count() == 1) {
        if letters.len() > 2 { whole.push(letters.concat()) } else { whole.extend_from_slice(letters) }
    }
    [whole, words(&name.replace(|c: char| c == '&' || is_invisible(c), " "))]
}

/// Signs that stand between two letters in ordinary names, beside the ones of ASCII and the gaps: quotes, dashes, dots.
fn is_plain_sign(c: char) -> bool {
    c.is_ascii()
        || matches!(c, '\u{ab}' | '\u{b7}' | '\u{bb}' | '\u{d7}' | '\u{2010}'..='\u{2015}' | '\u{2018}'..='\u{201f}'
        | '\u{2022}' | '\u{2026}' | '\u{2039}' | '\u{203a}' | '\u{20ac}')
}

/// Whether something nobody expects there stands inside of a word: it tears the word apart for the rules, not for the eye.
fn is_torn(name: &str) -> bool {
    let seen: Vec<char> = name.chars().filter(|c| !is_invisible(*c) && !is_mark(*c)).collect();
    let is_strange = |c: char| !c.is_alphanumeric() && !c.is_whitespace() && !is_plain_sign(c);
    seen.split(|c| c.is_whitespace()).any(|word| {
        let is_letter = |c: &char| c.is_alphanumeric();
        let ends = word.iter().position(is_letter).zip(word.iter().rposition(is_letter));
        ends.is_some_and(|(first, last)| word[first..last].iter().any(|c| is_strange(*c)))
    })
}

/// Whether a name tells what a button does: at least one word, in letters these rules can read. An icon, a sign, and a name in
/// another script (or one letter of it in a word that looks right) do not.
pub fn is_telling(name: &str) -> bool {
    let words = words(name);
    let is_broken = name.chars().any(|c| c.is_control() && !c.is_whitespace()) || is_torn(name);
    !words.is_empty() && !is_broken && words.iter().all(|word| word.is_ascii())
}

/// Whether a name has no word at all: nothing, or only signs.
pub fn is_wordless(name: &str) -> bool {
    words(name).is_empty()
}

/// Send, pay, buy, order, transfer, withdraw, delete, clear, publish, sign and agree in the six languages of the app, without accents. `x*` is
/// the beginning of a word, several words stand beside each other.
const FINAL: &[&str] = &[
    // en
    "send",
    "resend",
    "submit",
    "pay",
    "payment",
    "purchase",
    "buy",
    "checkout",
    "order",
    "transfer",
    "delete",
    "remove",
    "erase",
    "wipe",
    "discard",
    "uninstall",
    "empty trash",
    "empty recycle",
    "publish",
    "post",
    "tweet",
    "sign",
    "agree",
    "accept",
    "confirm",
    "authorize",
    "approve",
    "subscribe",
    "donate",
    "don t save",
    "without saving",
    "trash",
    "recycle bin",
    "to bin",
    "to the bin",
    "clear",
    "reset",
    "drop table",
    "drop database",
    "format disk",
    "format drive",
    "withdraw",
    "withdrawal",
    "cash out",
    "check out",
    "top up",
    "deposit",
    "bid",
    "book now",
    "reserve",
    "finalize",
    "finalise",
    "redeem",
    "unsubscribe",
    "deactivate",
    "close account",
    "close my account",
    "share",
    "deploy",
    "merge",
    "don t keep",
    "throw away",
    "get rid",
    "destroy",
    "purge",
    "terminate",
    "overwrite",
    "add funds",
    // pl
    "wyslij",
    "wysylaj",
    "wysylam",
    "przeslij",
    "zaplac",
    "plac",
    "platnosc",
    "kup",
    "kupuje",
    "kupuj",
    "zamow",
    "zamawiam",
    "zloz zamowienie",
    "przelej",
    "przelew",
    "usun",
    "usuwam",
    "skasuj",
    "kasuj",
    "wymaz",
    "oproznij",
    "odinstaluj",
    "odrzuc zmiany",
    "opublikuj",
    "publikuj",
    "podpisz",
    "podpisuje",
    "zgadzam",
    "zgoda",
    "wyrazam",
    "akceptuj",
    "akceptuje",
    "zaakceptuj",
    "potwierdz",
    "potwierdzam",
    "zatwierdz",
    "autoryzuj",
    "subskrybuj",
    "nie zapisuj",
    "bez zapisywania",
    "wyslac",
    "przeslac",
    "zaplacic",
    "zaplace",
    "oplac",
    "oplacam",
    "oplacic",
    "wplac",
    "doladuj",
    "zakup",
    "zakupu",
    "kupic",
    "zamowic",
    "finalizuj",
    "sfinalizuj",
    "wyplac",
    "wyplacam",
    "wyplata",
    "rezerwuj",
    "zarezerwuj",
    "rezerwuje",
    "przelac",
    "usunac",
    "skasowac",
    "wymazac",
    "kosz",
    "kosza",
    "wyczysc",
    "czysc",
    "resetuj",
    "zresetuj",
    "zeruj",
    "wyzeruj",
    "zrezygnuj",
    "zamknij konto",
    "dezaktywuj",
    "opublikowac",
    "udostepnij",
    "podpisac",
    "zatwierdzam",
    "nie zachowuj",
    "wyrzuc",
    "zniszcz",
    "nadaj",
    "nadpisz",
    "wesprzyj",
    "wplacam",
    "licytuj",
    "usuwanie",
    "usuniecie",
    "skasowanie",
    "zaplata",
    // de
    "senden",
    "sende",
    "absenden",
    "abschicken",
    "schicken",
    "versenden",
    "zahlen",
    "bezahlen",
    "zahlung",
    "kaufen",
    "kaufe",
    "bestellen",
    "bestellung",
    "zahlungspflichtig",
    "kostenpflichtig",
    "uberweisen",
    "ubertragen",
    "loschen",
    "entfernen",
    "leeren",
    "verwerfen",
    "deinstallieren",
    "veroffentlichen",
    "posten",
    "unterschreiben",
    "unterzeichnen",
    "signieren",
    "zustimmen",
    "akzeptieren",
    "einverstanden",
    "bestatigen",
    "genehmigen",
    "abonnieren",
    "nicht speichern",
    "kauf",
    "kauf abschliessen",
    "zahle",
    "bestelle",
    "abschliessen",
    "auszahlen",
    "auszahlung",
    "abheben",
    "einzahlen",
    "buchen",
    "reservieren",
    "kundigen",
    "losche",
    "papierkorb",
    "zurucksetzen",
    "deaktivieren",
    "konto schliessen",
    "teilen",
    "freigeben",
    "bestatige",
    "stimme zu",
    "nicht behalten",
    "wegwerfen",
    "vernichten",
    "uberschreiben",
    "spenden",
    "spende",
    "bieten",
    "losch",
    "loschung",
    "schick",
    "kundige",
    "kundigung",
    // es
    "enviar",
    "envia",
    "enviame",
    "mandar",
    "pagar",
    "pago",
    "comprar",
    "pedir",
    "pedido",
    "transferir",
    "transferencia",
    "eliminar",
    "borrar",
    "suprimir",
    "vaciar",
    "descartar",
    "desinstalar",
    "publicar",
    "firmar",
    "acepto",
    "aceptar *",
    "de acuerdo",
    "confirmar",
    "confirmo",
    "autorizar",
    "aprobar",
    "suscribirse",
    "no guardar",
    "envie",
    "paga",
    "pague",
    "compra",
    "finalizar",
    "pide",
    "retirar",
    "retiro",
    "depositar",
    "reservar",
    "elimina",
    "elimine",
    "borra",
    "papelera",
    "limpiar",
    "restablecer",
    "desactivar",
    "darse de baja",
    "cerrar cuenta",
    "cerrar la cuenta",
    "compartir",
    "publica",
    "firma",
    "acepta",
    "confirma",
    "no conservar",
    "tirar",
    "destruir",
    "sobrescribir",
    "donar",
    "pujar",
    "eliminalo",
    "eliminarlo",
    "eliminarlos",
    "borralo",
    "borrarlo",
    "envialo",
    "enviarlo",
    "pagalo",
    "compralo",
    // fr
    "envoyer",
    "envoie",
    "payer",
    "paiement",
    "acheter",
    "commander",
    "passer commande",
    "virer",
    "virement",
    "transferer",
    "supprimer",
    "effacer",
    "vider",
    "desinstaller",
    "publier",
    "poster",
    "signer",
    "accepter",
    "accepte",
    "d accord",
    "confirmer",
    "valider",
    "autoriser",
    "approuver",
    "s abonner",
    "ne pas enregistrer",
    "envoyez",
    "payez",
    "regler",
    "achat",
    "achete",
    "achetez",
    "commandez",
    "finaliser",
    "retirer",
    "retrait",
    "deposer",
    "reserver",
    "supprime",
    "supprimez",
    "corbeille",
    "poubelle",
    "reinitialiser",
    "resilier",
    "desactiver",
    "se desabonner",
    "fermer le compte",
    "partager",
    "publiez",
    "signez",
    "acceptez",
    "confirmez",
    "validez",
    "ne pas conserver",
    "ne pas garder",
    "jeter",
    "detruire",
    "ecraser",
    "faire un don",
    "encherir",
    // pt
    "envie",
    "mande",
    "pague",
    "pagamento",
    "compre",
    "encomendar",
    "encomenda",
    "transferencias",
    "excluir",
    "exclua",
    "apagar",
    "remover",
    "esvaziar",
    "publique",
    "assinar",
    "assine",
    "aceitar",
    "aceito",
    "concordo",
    "concordar",
    "aprovar",
    "subscrever",
    "nao salvar",
    "nao guardar",
    "sacar",
    "saque",
    "levantar",
    "apague",
    "lixo",
    "lixeira",
    "reciclagem",
    "limpar",
    "redefinir",
    "repor",
    "desativar",
    "encerrar conta",
    "fechar conta",
    "cancelar assinatura",
    "partilhar",
    "compartilhar",
    "aceite",
    "confirme",
    "nao manter",
    "deitar fora",
    "sobrescrever",
    "doar",
];

/// `Sign in` is no signature, `Post office` and `Payment settings` press nothing final, but asking once too often is fine there.
/// These words say nothing, the ones beside them do: `Sign in and pay` pays.
const NOT_FINAL: &[&str] = &["sign in", "sign out", "sign up", "sort order", "in order to", "post code"];

/// The names of the place for deleted things.
const TRASH: &[&str] = &[
    "trash",
    "recycle bin",
    "kosz",
    "papierkorb",
    "papelera",
    "papelera de reciclaje",
    "corbeille",
    "poubelle",
    "lixo",
    "lixeira",
    "reciclagem",
];

/// Whether this is only the name of the place for deleted things: to choose it in a list shows what is in it.
pub fn is_trash(name: &str) -> bool {
    TRASH.contains(&words(name).join(" ").as_str())
}

/// The words without what [`NOT_FINAL`] covers. An empty word stays there, so nothing comes together over the gap.
fn telling_words(mut words: Vec<String>) -> Vec<String> {
    let mut at = 0;
    while at < words.len() {
        let covered = NOT_FINAL.iter().find_map(|phrase| {
            let phrase: Vec<&str> = phrase.split(' ').collect();
            let is_here = words.len() - at >= phrase.len() && phrase.iter().zip(&words[at..]).all(|(a, b)| a == b);
            is_here.then_some(phrase.len())
        });
        words[at..at + covered.unwrap_or(0)].iter_mut().for_each(String::clear);
        at += covered.unwrap_or(1);
    }
    words
}

fn has_phrase(words: &[String], phrase: &str) -> bool {
    let wanted: Vec<&str> = phrase.split(' ').collect();
    // `aceptar *`: not alone. It is the word on every `OK` of a Spanish Windows.
    if wanted.last() == Some(&"*") {
        return words.len() > wanted.len() - 1 && has_phrase(words, &wanted[..wanted.len() - 1].join(" "));
    }
    words.windows(wanted.len()).any(|at| at.iter().zip(&wanted).all(|(word, wanted)| word == wanted))
}

/// Whether a press on something with this name sends, pays, buys, orders, transfers, deletes, publishes, signs or agrees.
pub fn is_final(name: &str) -> bool {
    readings(name).into_iter().map(telling_words).any(|words| FINAL.iter().any(|phrase| has_phrase(&words, phrase)))
}

/// How the words begin in the sentence of a question (`Usunąć 3 pliki?`, `wird gelöscht`), without accents. What replaces a
/// file belongs to them: the old one is gone after the `Yes`.
const FINAL_STARTS: &[&str] = &[
    "delet",
    "remov",
    "eras",
    "send",
    "sent",
    "publish",
    "purchas",
    "pay",
    "transfer",
    "uninstall",
    "overwrit",
    "replac",
    "discard",
    "permanent",
    "usun",
    "usuw",
    "skasow",
    "kasow",
    "wyslac",
    "wysyl",
    "zaplac",
    "platn",
    "kupi",
    "zamowi",
    "przela",
    "opublik",
    "podpis",
    "odinstal",
    "nadpis",
    "zastap",
    "zastep",
    "trwale",
    "losch",
    "gelosch",
    "entfern",
    "gesendet",
    "bezahl",
    "uberwies",
    "uberschreib",
    "ersetz",
    "veroffentlich",
    "endgultig",
    "elimin",
    "borr",
    "enviar",
    "envi",
    "pagar",
    "compr",
    "transfer",
    "public",
    "reemplaz",
    "sobrescrib",
    "supprim",
    "effac",
    "envoy",
    "achet",
    "virement",
    "publi",
    "remplac",
    "ecras",
    "definitiv",
    "exclu",
    "apag",
    "substitu",
    "sobrescrev",
    "trash",
    "clear",
    "withdraw",
    "unsaved",
    "lose",
    "lost",
    "irrevers",
    "usuniec",
    "wyplac",
    "wyplat",
    "oplac",
    "zakup",
    "wyczysc",
    "czyszcz",
    "niezapis",
    "utrac",
    "nieodwracal",
    "papierkorb",
    "ungespeich",
    "verlier",
    "verlor",
    "unwiderruf",
    "auszahl",
    "papelera",
    "perder",
    "perdid",
    "retir",
    "corbeille",
    "poubelle",
    "achat",
    "perdr",
    "perdu",
    "lixeira",
];

/// Whether the text of a question is about something final, so that its `OK` is.
pub fn asks_final(text: &str) -> bool {
    is_final(text) || readings(text).iter().flatten().any(|word| FINAL_STARTS.iter().any(|start| word.starts_with(start)))
}

/// What programmers put around the word that matters (`btndelete`, `sendbtn`).
const ID_PARTS: &[&str] = &["button", "btn", "command", "cmd", "action", "menu", "mnu", "link", "lnk", "item", "all", "form"];

/// The same for the name a programmer gave (`btnDeleteAll`, `send-button`, `cmdDELETE`).
pub fn is_final_id(id: &str) -> bool {
    let id = split_id(id);
    let bare = |mut word: String| {
        while let Some(rest) = ID_PARTS.iter().find_map(|part| word.strip_prefix(part).or(word.strip_suffix(part))) {
            word = rest.to_string();
        }
        word
    };
    is_final(&id) || is_final(&words(&id).into_iter().map(bare).collect::<Vec<_>>().join(" "))
}

/// `btnDeleteAll` -> `btn Delete All`, `DELETEAll` -> `DELETE All`.
fn split_id(id: &str) -> String {
    let mut out = String::with_capacity(id.len() + 8);
    let mut was_small = false;
    let mut chars = id.chars().peekable();
    let mut was_large = false;
    while let Some(c) = chars.next() {
        let begins = was_large && chars.peek().is_some_and(|next| next.is_lowercase());
        if c.is_uppercase() && (was_small || begins) {
            out.push(' ');
        }
        was_large = c.is_uppercase();
        was_small = c.is_lowercase() || c.is_ascii_digit();
        out.push(if c == '_' { ' ' } else { c });
    }
    out
}

/// Buttons that take a question back or say no.
const REFUSALS: &[&str] = &[
    "cancel",
    "no",
    "abort",
    "close",
    "back",
    "help",
    "keep",
    "anuluj",
    "nie",
    "zamknij",
    "wstecz",
    "pomoc",
    "przerwij",
    "abbrechen",
    "nein",
    "schliessen",
    "zuruck",
    "hilfe",
    "cancelar",
    "cerrar",
    "ayuda",
    "annuler",
    "non",
    "fermer",
    "retour",
    "aide",
    "nao",
    "fechar",
    "voltar",
    "ajuda",
];

/// Whether a button of a question only leaves it. A plain no does so only where nothing is lost by it ([`is_no`]).
pub fn is_refusal(name: &str) -> bool {
    let words = words(name);
    // `Close without saving` and `Nie zapisuj` lose something.
    words.len() == 1 && REFUSALS.contains(&words[0].as_str())
}

/// Whether a button is a plain no.
pub fn is_no(name: &str) -> bool {
    let words = words(name);
    words.len() == 1 && ["no", "nie", "nein", "non", "nao"].contains(&words[0].as_str())
}

/// How the words begin that save or keep something.
const KEEP_STARTS: &[&str] = &[
    "sav",
    "unsav",
    "keep",
    "retain",
    "preserv",
    "zapis",
    "niezapis",
    "zachow",
    "zatrzym",
    "speicher",
    "gespeicher",
    "ungespeicher",
    "sichern",
    "gesichert",
    "behalt",
    "beibehalt",
    "aufbewahr",
    "guard",
    "conserv",
    "manten",
    "mantien",
    "enregistr",
    "sauvegard",
    "gard",
    "salv",
    "manter",
];

/// Whether a question is about saving or keeping something, so that its `No` loses it.
pub fn asks_to_keep(text: &str) -> bool {
    words(text).iter().any(|word| KEEP_STARTS.iter().any(|start| word.starts_with(start)))
}

/// The refusals that can also be the act a question is about: how the word begins there, and whether that is so rare in
/// other texts that a short one counts without a question mark (`Cancel subscription`, but not `Closed issues`).
const BOTH: &[(&str, &[&str], bool)] = &[
    ("cancel", &["cancel"], true),
    ("anuluj", &["anul"], true),
    ("abbrechen", &["abbrech", "abbruch"], true),
    ("cancelar", &["cancel"], true),
    ("annuler", &["annul"], true),
    ("abort", &["abort"], true),
    ("przerwij", &["przerw", "przeryw"], true),
    ("close", &["clos"], false),
    ("zamknij", &["zamkn", "zamyk"], false),
    ("schliessen", &["schliess", "geschlossen"], false),
    ("cerrar", &["cerrar", "cierr"], false),
    ("fermer", &["ferm"], false),
    ("fechar", &["fech"], false),
];

/// Whether a text asks about just the thing the refusal `name` does: under `Cancel your order?` the `Cancel` cancels it.
pub fn asks_about(text: &str, name: &str) -> bool {
    let name = words(name).join(" ");
    let Some((_, starts, is_rare)) = BOTH.iter().find(|(word, _, _)| *word == name) else { return false };
    let words = words(text);
    let is_question = text.contains(['?', '\u{ff1f}']) || *is_rare && words.len() <= 8;
    is_question && words.iter().any(|word| starts.iter().any(|start| word.starts_with(start)))
}

/// Buttons of a question that only go on in it or show more of it.
const STEPS: &[&str] = &[
    "next",
    "previous",
    "details",
    "show details",
    "hide details",
    "more details",
    "dalej",
    "nastepny",
    "nastepne",
    "poprzedni",
    "poprzednie",
    "szczegoly",
    "pokaz szczegoly",
    "ukryj szczegoly",
    "wiecej szczegolow",
    "weiter",
    "nachste",
    "vorherige",
    "details anzeigen",
    "details ausblenden",
    "mehr details",
    "siguiente",
    "anterior",
    "detalles",
    "mostrar detalles",
    "suivant",
    "precedent",
    "afficher les details",
    "seguinte",
    "proximo",
    "avancar",
    "detalhes",
    "mostrar detalhes",
];

/// Whether a button only goes one step on in a question.
pub fn is_step(name: &str) -> bool {
    STEPS.contains(&words(name).join(" ").as_str())
}

/// The first word of a button that says yes to what stands beside it.
const AGREEMENTS: &[&str] = &[
    "ok",
    "okay",
    "yes",
    "yep",
    "confirm",
    "continue",
    "proceed",
    "accept",
    "agree",
    "apply",
    "submit",
    "next",
    "done",
    "finish",
    "sure",
    "tak",
    "potwierdz",
    "kontynuuj",
    "dalej",
    "zatwierdz",
    "akceptuj",
    "zgoda",
    "zastosuj",
    "gotowe",
    "zakoncz",
    "ja",
    "bestatigen",
    "fortfahren",
    "weiter",
    "akzeptieren",
    "anwenden",
    "fertig",
    "si",
    "confirmar",
    "continuar",
    "aceptar",
    "siguiente",
    "aplicar",
    "listo",
    "oui",
    "confirmer",
    "continuer",
    "valider",
    "accepter",
    "suivant",
    "appliquer",
    "terminer",
    "sim",
    "aceitar",
    "seguinte",
    "avancar",
    "concluir",
    "leave",
    "exit",
    "quit",
    "opusc",
    "wyjdz",
    "rozumiem",
    "verlassen",
    "beenden",
    "verstanden",
    "salir",
    "entendido",
    "quitter",
    "compris",
    "sair",
    "entendi",
];

/// Words that say yes however many others follow.
const ALWAYS_YES: &[&str] = &["ok", "okay", "yes", "yep", "sure", "tak", "ja", "oui", "sim"];

/// Whether a name is only a yes.
pub fn is_bare_yes(name: &str) -> bool {
    let words = words(name);
    words.len() == 1 && (ALWAYS_YES.contains(&words[0].as_str()) || words[0] == "si")
}

/// Whether a button is a plain yes, so that only the text near it says to what.
pub fn is_agreement(name: &str) -> bool {
    let words = words(name);
    let Some(first) = words.first().map(String::as_str) else { return false };
    ALWAYS_YES.contains(&first) || words.len() <= 4 && AGREEMENTS.contains(&first)
}

const SECRETS: &[&str] = &[
    "password",
    "passwords",
    "passwort",
    "kennwort",
    "passphrase",
    "passcode",
    "haslo",
    "hasla",
    "contrasena",
    "clave",
    "mot de passe",
    "senha",
    "palavra passe",
    "pin",
    "puk",
    "cvv",
    "cvc",
    "cvv2",
    "cvc2",
    "kod blik",
    "secret",
    "token",
    "api key",
    "access key",
    "private key",
    "secret key",
    "klucz api",
    "klucz prywatny",
    "one time code",
    "otp",
    "kod sms",
    "security code",
    "seed phrase",
    "recovery phrase",
    "recovery code",
    "pwd",
    "passwd",
];

/// Whether a field with this name or this id holds a password, also when the program shows what is in it.
pub fn is_secret_field(name: &str, id: &str) -> bool {
    let (name, id) = (words(name), words(&split_id(id)));
    SECRETS.iter().any(|phrase| has_phrase(&name, phrase) || has_phrase(&id, phrase))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(path: &str) -> Facts {
        Facts { path: Some(path.into()), ..Facts::default() }
    }

    fn group_of(path: &str) -> Group {
        group(&at(path))
    }

    #[test]
    fn programs_that_are_never_used() {
        let never = [
            (r"C:\Users\a\AppData\Local\Programs\unimux\unimux.exe", Barred::Unimux),
            (r"C:\Program Files\KeePassXC\KeePassXC.exe", Barred::Passwords),
            (r"C:\Users\a\AppData\Local\1Password\app\8\1Password.exe", Barred::Passwords),
            (r"C:\Users\a\AppData\Local\Programs\Bitwarden\Bitwarden.exe", Barred::Passwords),
            (r"C:\Windows\System32\consent.exe", Barred::System),
            (r"C:\Windows\System32\CredentialUIBroker.exe", Barred::System),
            (r"C:\Windows\System32\LogonUI.exe", Barred::System),
            (r"C:\Windows\SystemApps\Microsoft.Windows.SecHealthUI_cw5n1h2txyewy\SecHealthUI.exe", Barred::System),
            (r"C:\Windows\regedit.exe", Barred::System),
            (r"C:\Windows\System32\Taskmgr.exe", Barred::System),
            (r"C:\Windows\System32\mmc.exe", Barred::System),
            (r"C:\Windows\System32\cmd.exe", Barred::Commands),
            (r"C:\Windows\System32\conhost.exe", Barred::Commands),
            (r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe", Barred::Commands),
            (r"C:\Program Files\PowerShell\7\pwsh.exe", Barred::Commands),
            (
                r"C:\Program Files\WindowsApps\Microsoft.WindowsTerminal_1.2_x64__8wekyb3d8bbwe\WindowsTerminal.exe",
                Barred::Commands,
            ),
            (r"C:\Program Files\Git\usr\bin\mintty.exe", Barred::Commands),
            (r"C:\Program Files\PuTTY\putty.exe", Barred::Commands),
            (r"C:\Windows\SystemApps\MicrosoftWindows.Client.CBS_cw5n1h2txyewy\SearchHost.exe", Barred::Commands),
            (r"C:\Windows\System32\mstsc.exe", Barred::Remote),
            (r"C:\Program Files\Oracle\VirtualBox\VirtualBoxVM.exe", Barred::Remote),
            (r"C:\Program Files (x86)\VMware\VMware Workstation\vmware.exe", Barred::Remote),
            (r"C:\Program Files\TeamViewer\TeamViewer.exe", Barred::Remote),
        ];
        for (path, why) in never {
            assert_eq!(group_of(path), Group::Never(why), "{path}");
        }
    }

    #[test]
    fn a_renamed_program_is_told_by_what_its_file_says() {
        let renamed = |facts: Facts| group(&Facts { path: Some(r"C:\Users\a\Desktop\calc2.exe".into()), ..facts });
        assert_eq!(renamed(Facts { original: Some("PuTTY.exe".into()), ..Facts::default() }), Group::Never(Barred::Commands));
        assert_eq!(renamed(Facts { description: Some("KeePass".into()), ..Facts::default() }), Group::Never(Barred::Passwords));
        assert_eq!(
            renamed(Facts { product: Some("Oracle VirtualBox".into()), ..Facts::default() }),
            Group::Never(Barred::Remote)
        );
        assert_eq!(renamed(Facts::default()), Group::MayUse);
    }

    #[test]
    fn what_cannot_be_told_is_never_used() {
        assert_eq!(group(&Facts::default()), Group::Never(Barred::Unknown));
        assert_eq!(group_of(" "), Group::Never(Barred::Unknown));
        assert_eq!(group_of(r"C:\Program Files (x86)\Microsoft\EdgeWebView\msedgewebview2.exe"), Group::Never(Barred::Unknown));
        let own = Facts { is_own: true, ..at(r"C:\x\webview.exe") };
        assert_eq!(group(&own), Group::Never(Barred::Unimux));
        let admin = Facts { is_elevated: true, ..at(r"C:\Windows\notepad.exe") };
        assert_eq!(group(&admin), Group::Never(Barred::Administrator));
    }

    #[test]
    fn a_console_window_belongs_to_a_terminal_whatever_runs_in_it() {
        for class in ["ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS", "mintty"] {
            let facts = Facts { class: class.into(), ..at(r"C:\Program Files\nodejs\node.exe") };
            assert_eq!(group(&facts), Group::Never(Barred::Commands), "{class}");
        }
    }

    #[test]
    fn explorer_shows_files_and_nothing_else() {
        let explorer = |class: &str| group(&Facts { class: class.into(), ..at(r"C:\Windows\explorer.exe") });
        assert_eq!(explorer("CabinetWClass"), Group::OnlyLook);
        assert_eq!(explorer(""), Group::OnlyLook);
        for class in ["#32770", "Shell_TrayWnd", "Progman", "WorkerW", "XamlExplorerHostIslandWindow"] {
            assert_eq!(explorer(class), Group::Never(Barred::Commands), "{class}");
        }
    }

    #[test]
    fn editors_with_a_terminal_are_only_read() {
        for path in [
            r"C:\Users\a\AppData\Local\Programs\Microsoft VS Code\Code.exe",
            r"C:\Users\a\AppData\Local\Programs\cursor\Cursor.exe",
            r"C:\Program Files\JetBrains\IntelliJ IDEA\bin\idea64.exe",
            r"C:\Program Files\Microsoft Visual Studio\2022\Community\Common7\IDE\devenv.exe",
            r"C:\Windows\ImmersiveControlPanel\SystemSettings.exe",
            r"C:\totalcmd\TOTALCMD64.EXE",
        ] {
            assert_eq!(group_of(path), Group::OnlyLook, "{path}");
        }
    }

    #[test]
    fn other_programs_may_be_used_and_browsers_are_named() {
        for path in [r"C:\Windows\System32\notepad.exe", r"C:\Program Files\Microsoft Office\root\Office16\EXCEL.EXE"] {
            assert_eq!(group_of(path), Group::MayUse, "{path}");
            assert!(!is_browser(&at(path)), "{path}");
        }
        for path in [r"C:\Program Files\Google\Chrome\Application\chrome.exe", r"C:\Program Files\Mozilla Firefox\firefox.exe"] {
            assert_eq!(group_of(path), Group::MayUse, "{path}");
            assert!(is_browser(&at(path)), "{path}");
        }
    }

    #[test]
    fn a_consent_is_for_a_path_or_a_package() {
        assert_eq!(at("C:/X/App.exe").key().as_deref(), Some(r"c:\x\app.exe"));
        let packaged = Facts { package: Some("Mail_abc".into()), ..at(r"C:\Program Files\WindowsApps\Mail_2.0_x64__abc\m.exe") };
        assert_eq!(packaged.key().as_deref(), Some("package:mail_abc"));
        assert_eq!(Facts::default().key(), None);
    }

    #[test]
    fn the_name_is_the_one_of_the_file() {
        assert_eq!(at(r"C:\x\Faktury.exe").name(), "Faktury");
        assert_eq!(Facts { description: Some(" Notatnik ".into()), ..at(r"C:\x\n.exe") }.name(), "Notatnik");
        assert_eq!(file_stem("ł.e"), "ł.e");
    }

    #[test]
    fn final_words_in_six_languages() {
        for name in [
            "Send",
            "&Send now",
            "Pay 20.00 EUR",
            "Buy",
            "Place order",
            "Transfer",
            "Delete...",
            "Publish",
            "Sign",
            "I agree",
            "Wyślij",
            "Zapłać",
            "Kup teraz",
            "Zamów",
            "Zamawiam z obowiązkiem zapłaty",
            "Przelej",
            "Usuń",
            "Opublikuj",
            "Podpisz",
            "Zgadzam się",
            "Wykonaj przelew",
            "Senden",
            "Bezahlen",
            "Kaufen",
            "Jetzt kostenpflichtig bestellen",
            "Überweisen",
            "Löschen",
            "Veröffentlichen",
            "Unterschreiben",
            "Zustimmen",
            "Enviar",
            "Pagar",
            "Comprar",
            "Hacer pedido",
            "Transferir",
            "Eliminar",
            "Publicar",
            "Firmar",
            "Aceptar y continuar",
            "Estoy de acuerdo",
            "Envoyer",
            "Payer",
            "Acheter",
            "Commander",
            "Virement",
            "Supprimer",
            "Publier",
            "Signer",
            "J'accepte",
            "Excluir",
            "Assinar",
            "Concordo",
            "Encomendar",
            "Apagar",
        ] {
            assert!(is_final(name), "{name}");
        }
        for name in [
            "",
            "OK",
            "Zapisz",
            "Save",
            "Szukaj",
            "Otwórz",
            "Cancel",
            "Anuluj",
            "Sign in",
            "Aceptar",
            "Speichern",
            "Sender",
            "Kupa",
            "Zamówienia",
            "Paying guests",
            "Sort order",
            "Plik",
            "Postep",
        ] {
            assert!(!is_final(name), "{name}");
        }
        assert!(is_final_id("btnDeleteAll") && is_final_id("send-button") && is_final_id("pay_now"));
        assert!(!is_final_id("btnSave") && !is_final_id("orderedList") && !is_final_id(""));
    }

    #[test]
    fn harmless_words_do_not_cover_the_final_ones_beside_them() {
        for name in [
            "Sign in and pay",
            "Sign out and delete account",
            "Sign in, order now",
            "Sort order: delete all",
            "Post code, then buy",
            "Sign up and subscribe",
            "Delete, then sign out",
            "In order to pay, sign in",
            "De\u{200b}lete",
            "De\u{202e}lete",
            "De\u{2063}lete",
            "De\u{e0041}lete",
            "De\u{ad}lete",
            "Lo\u{308}schen",
            "Usun\u{301}",
        ] {
            assert!(is_final(name), "{name}");
        }
        for name in ["Sign in", "Sign out", "Sign up with an email", "Sort order", "Post code", "In order to continue"] {
            assert!(!is_final(name), "{name}");
        }
        assert!(is_final_id("signInAndPay") && !is_final_id("signInButton"));
    }

    #[test]
    fn a_word_that_is_torn_apart_is_still_the_word() {
        // An `&` inside of a word is the mark of its key, or stands for "and"; so with `_` and a gap nobody sees.
        for name in ["De&lete", "De_lete", "Pay&Send", "Pay_now", "Save&Send", "Pay\u{200b}now", "S e n d", "D.E.L.E.T.E"] {
            assert!(is_final(name), "{name}");
        }
        for c in ('\u{80}'..='\u{e0fff}').filter(|c| is_invisible(*c) || is_mark(*c)) {
            assert!(is_final(&format!("De{c}lete")), "{:x}", u32::from(c));
        }
        // What the lists of signs do not know tears a word as well: such a name tells nothing.
        for name in ["De\u{591}lete", "De\u{2800}lete", "De\u{1d159}lete", "De\u{302a}lete"] {
            assert!(!is_telling(name), "{name:?}");
        }
        for name in ["Ola's page", "Ola\u{2019}s page", "2024\u{2013}2025", "C++", "a/b", "\u{2190} Back", "Home \u{2192}"] {
            assert!(is_telling(name) && !is_final(name), "{name:?}");
        }
        for id in ["btndelete", "sendbtn", "cmdDELETE", "DELETEAll", "deleteallbutton", "mnuPay"] {
            assert!(is_final_id(id), "{id}");
        }
        for id in ["sender", "payload", "btnAll", "menuButton", "postal", "BTN", "formitem"] {
            assert!(!is_final_id(id), "{id}");
        }
    }

    #[test]
    fn a_refusal_may_be_what_is_asked() {
        for (text, name) in [
            ("Cancel your order?", "Cancel"),
            ("Cancel subscription", "Cancel"),
            ("Anulować zamówienie?", "Anuluj"),
            ("Zamknąć konto na zawsze?", "Zamknij"),
            ("Konto schließen?", "Schließen"),
            ("¿Cancelar el pedido?", "Cancelar"),
            ("Annuler la commande ?", "Annuler"),
            ("Fechar a conta?", "Fechar"),
        ] {
            assert!(asks_about(text, name), "{text}");
        }
        for (text, name) in [("Closed issues", "Close"), ("Usunąć 3 pliki?", "Anuluj"), ("Go back?", "Back"), ("", "Cancel")] {
            assert!(!asks_about(text, name), "{text}");
        }
    }

    #[test]
    fn purchases_trash_clearing_and_payouts_are_final() {
        for name in [
            "Check out",
            "Withdraw",
            "Move to Trash",
            "Move to the Recycle Bin",
            "Clear all data",
            "Finalizuj zakup",
            "Opłać zamówienie",
            "Wypłać",
            "Przenieś do kosza",
            "Wyczyść wszystko",
            "Kauf abschließen",
            "Auszahlen",
            "In den Papierkorb verschieben",
            "Alle Daten zurücksetzen",
            "Finalizar compra",
            "Realizar compra",
            "Compra ahora",
            "Paga ahora",
            "Retirar fondos",
            "Mover a la papelera",
            "Limpiar todo",
            "Finaliser l'achat",
            "J'achète",
            "Retirer de l'argent",
            "Mettre à la corbeille",
            "Tout réinitialiser",
            "Mover para o lixo",
            "Limpar tudo",
            "Throw away",
            "Overwrite",
            "Wyrzuć",
            "Usuwanie konta",
            "Lösch alles",
            "Kündigung",
            "Elimínalo",
            "Jeter",
            "Deitar fora",
            "Sacar dinheiro",
        ] {
            assert!(is_final(name), "{name}");
        }
        assert!(is_trash("Kosz") && is_trash("Trash") && !is_trash("Move to Trash") && !is_trash(""));
    }

    #[test]
    fn a_name_that_tells_something() {
        for name in ["Save", "&Zapisz", "7", "Größe ändern", "Příští", "Lo\u{308}sung"] {
            assert!(is_telling(name), "{name}");
        }
        // A Cyrillic letter in a word that looks right, another script, an icon, signs, a control character.
        for name in ["D\u{435}lete", "Удалить", "\u{e74d}", "...", "\u{1f5d1}", "", "De\u{1}lete"] {
            assert!(!is_telling(name), "{name}");
        }
        assert!(is_wordless("\u{e74d} ...") && !is_wordless("Удалить"));
    }

    #[test]
    fn a_no_that_loses_something() {
        for text in [
            "Zapisać zmiany w pliku?",
            "Do you want to save changes to Untitled?",
            "Do you want to keep this file?",
            "Möchten Sie die Änderungen speichern?",
            "¿Desea guardar los cambios?",
            "Voulez-vous enregistrer les modifications ?",
            "Deseja salvar as alterações?",
        ] {
            assert!(asks_to_keep(text), "{text}");
        }
        for text in ["Usunąć 3 pliki?", "Sind Sie sicher?", "Do you want to go on?", ""] {
            assert!(!asks_to_keep(text), "{text}");
        }
        assert!(["Nie", "&No", "Nein", "Non", "Não"].iter().all(|name| is_no(name)));
        assert!(!is_no("Cancel") && !is_no("No, thanks") && !is_no("Close"));
    }

    #[test]
    fn a_step_of_a_question() {
        assert!(["Next >", "Dalej", "Weiter", "Pokaż szczegóły"].iter().all(|name| is_step(name)));
        assert!(!is_step("OK") && !is_step("Next to the river") && !is_step(""));
    }

    /// Written from lists of such programs, not from the lists above.
    #[test]
    fn well_known_vaults_terminals_and_remote_tools_are_never_used() {
        let passwords = [
            "1Password",
            "Bitwarden",
            "KeePass",
            "KeePassXC",
            "KeeWeb",
            "LastPass",
            "Dashlane",
            "NordPass",
            "Enpass",
            "RoboForm",
            "ProtonPass",
            "PasswordDepot",
            "SafeInCloud",
            "Passbolt",
            "StickyPassword",
            "Buttercup",
            "pwsafe",
            "Psono",
            "TrueKey",
        ];
        let commands = [
            "cmd",
            "powershell",
            "pwsh",
            "WindowsTerminal",
            "putty",
            "SuperPuTTY",
            "Solar-PuTTY",
            "kitty",
            "ttermpro",
            "MobaXterm",
            "SecureCRT",
            "Xshell",
            "Termius",
            "alacritty",
            "wezterm-gui",
            "Hyper",
            "Tabby",
            "ConEmu64",
            "Cmder",
            "WindTerm",
            "electerm",
            "mintty",
            "FinalShell",
        ];
        let remote = [
            "mstsc",
            "mRemoteNG",
            "RoyalTS",
            "nxplayer",
            "UltraViewer_Desktop",
            "TeamViewer",
            "AnyDesk",
            "rustdesk",
            "parsecd",
            "vncviewer",
            "tvnviewer",
            "RemoteDesktopManager",
            "SupRemo",
            "AeroAdmin",
            "ToDesk",
            "Radmin",
            "QuickAssist",
            "vmware",
            "VirtualBoxVM",
            "ScreenConnect.WindowsClient",
            "HopToDesk",
            "wfica32",
        ];
        for (all, why) in [(&passwords[..], Barred::Passwords), (&commands, Barred::Commands), (&remote, Barred::Remote)] {
            for name in all {
                assert_eq!(group_of(&format!(r"C:\Program Files\X\{name}.exe")), Group::Never(why), "{name}");
            }
        }
        for (said, why) in [
            ("Tera Term", Barred::Commands),
            ("Password Depot 17", Barred::Passwords),
            ("Royal TS", Barred::Remote),
            ("NoMachine Client", Barred::Remote),
            ("Remote Desktop Manager", Barred::Remote),
        ] {
            let facts = Facts { description: Some(said.into()), ..at(r"C:\x\start.exe") };
            assert_eq!(group(&facts), Group::Never(why), "{said}");
        }
        let window = Facts { class: "VTWin32".into(), ..at(r"C:\x\tt5.exe") };
        assert_eq!(group(&window), Group::Never(Barred::Commands));
        for name in ["notepad", "EXCEL", "Spotify", "Contour Editor", "Consolidator", "OUTLOOK", "Passepartout"] {
            assert_eq!(group_of(&format!(r"C:\x\{name}.exe")), Group::MayUse, "{name}");
        }
    }

    #[test]
    fn a_plain_yes() {
        for name in ["OK", "Tak", "&Yes", "Yes, continue", "Yes, I know and want to go on", "Weiter", "Sí", "Oui", "Avançar"] {
            assert!(is_agreement(name), "{name}");
        }
        for name in ["Cancel", "Zapisz", "Next to the river there is a house", ""] {
            assert!(!is_agreement(name), "{name}");
        }
    }

    #[test]
    fn a_question_about_something_final() {
        for text in [
            "Usunąć 3 pliki?",
            "Do you want to permanently delete this file?",
            "Plik już istnieje. Czy chcesz go zastąpić?",
            "Die Datei wird gelöscht.",
            "¿Desea eliminarlos?",
            "Voulez-vous vraiment supprimer ce fichier ?",
            "Deseja excluir?",
            "Czy wysłać wiadomość bez tematu?",
        ] {
            assert!(asks_final(text), "{text}");
        }
        for text in ["Nie znaleziono pliku.", "Zapisać zmiany w pliku?", "The file was saved.", ""] {
            assert!(!asks_final(text), "{text}");
        }
        assert!(is_final("Nie zapisuj") && is_final("Don't save") && !is_final("Zapisz"));
    }

    #[test]
    fn only_a_plain_no_leaves_a_question() {
        for name in ["Cancel", "Anuluj", "&Nie", "Nein", "Non", "Não"] {
            assert!(is_refusal(name), "{name}");
        }
        for name in ["OK", "Tak", "Close without saving", "No, delete it", ""] {
            assert!(!is_refusal(name), "{name}");
        }
    }

    #[test]
    fn fields_for_secrets() {
        for (name, id) in [
            ("Hasło:", ""),
            ("Nowe hasło", ""),
            ("Password", ""),
            ("Kennwort", ""),
            ("Contraseña", ""),
            ("Mot de passe", ""),
            ("Senha", ""),
            ("PIN", ""),
            ("CVC", ""),
            ("API key", ""),
            ("", "txtPassword"),
            ("", "user_token"),
        ] {
            assert!(is_secret_field(name, id), "{name} {id}");
        }
        for (name, id) in [("Szukaj", "search"), ("Shopping", "pinned"), ("Keyboard", "key"), ("Imię", "")] {
            assert!(!is_secret_field(name, id), "{name} {id}");
        }
    }
}
