//! Which programs an agent may never touch, and which fields are secret. Pure rules in code: neither a setting nor an agent can
//! make the lists shorter.
//!
//! A program is told by the path of its process and by what its file says about itself, never by the title of a window.

use serde::{Deserialize, Serialize};

use crate::model::Barred;
use crate::text::one_line;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Group {
    /// Refused without a question, not even read.
    Never(Barred),
    /// The user is asked, about a look at it and about each act.
    MayAsk,
}

/// What is known about the process behind a window.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Facts {
    /// The full path of the program; None when Windows does not tell it.
    pub path: Option<String>,
    /// The package family of an app of the Store (`Name_publisher`).
    pub package: Option<String>,
    /// The app in the package (`Name_publisher!App`): a package may hold several.
    pub app: Option<String>,
    /// The description, the product and the original name in the program file.
    pub description: Option<String>,
    pub product: Option<String>,
    pub original: Option<String>,
    /// The class of the window; empty for a program that has none yet.
    pub class: String,
    /// It lies where anybody may write ([`strange_folder`]), so its file may have any name.
    pub is_strange: bool,
    /// It has more rights than a program the user starts by a click.
    pub is_elevated: bool,
    /// It told Windows that it is a browser.
    pub is_browser: bool,
    /// It belongs to unimux.
    pub is_own: bool,
}

impl Facts {
    /// What names the program in a consent: the app of its package, so that an update does not ask again, or its path. A program
    /// of a package that is none of its apps is told by its file.
    pub fn key(&self) -> Option<String> {
        Some(match &self.package {
            Some(package) => {
                let app = self.app.clone().or_else(|| {
                    let file = self.path.as_deref()?.rsplit(['\\', '/']).next()?;
                    Some(format!("{package}\\{file}"))
                });
                format!("package:{}", app?.to_lowercase())
            }
            None => self.path.as_ref()?.replace('/', "\\").to_lowercase(),
        })
    }

    /// The name the user knows: the description of the file, or the file. It stands in questions, so it is one plain line.
    pub fn name(&self) -> String {
        let said = self.description.as_deref().map(|name| plain_quotes(&one_line(name, usize::MAX)));
        let said = said.filter(|name| !name.is_empty() && name.chars().count() <= 60);
        // Whole, as it is what tells it from others: Windows has no longer names.
        let file = || plain_quotes(&one_line(self.path.as_deref().map(file_stem).unwrap_or_default(), usize::MAX));
        said.unwrap_or_else(file)
    }

    /// The file of the program (`evil.exe`), as it may stand in a question.
    pub fn file(&self) -> Option<String> {
        let file = self.path.as_deref()?.rsplit(['\\', '/']).next()?;
        Some(plain_quotes(&one_line(file, usize::MAX))).filter(|file| !file.is_empty())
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

/// The path or the package in a key.
pub fn path_of_key(key: &str) -> &str {
    key.strip_prefix("package:").unwrap_or(key)
}

/// Where the program of a key lies: its file, or its package. It tells two programs of one name apart. Agents read it, so the
/// folder of a user has no name: it is the one of a person.
pub fn place_of_key(key: &str) -> String {
    let path = path_of_key(key);
    let parts: Vec<&str> = path.split('\\').collect();
    let is_person = |at: usize| at > 0 && at + 1 < parts.len() && parts[at - 1].eq_ignore_ascii_case("users");
    let parts: Vec<&str> = parts.iter().enumerate().map(|(at, part)| if is_person(at) { "..." } else { part }).collect();
    plain_quotes(&one_line(&parts.join("\\"), 300))
}

/// The folder of a program as a question shows it; None where only an administrator installs, on the drive `system` is on.
/// A file anywhere else may have any name and any words in it.
pub fn strange_folder(path: &str, system: &str) -> Option<String> {
    let clean = path.replace('/', "\\").to_lowercase();
    let system = system.replace('/', "\\").to_lowercase();
    let system = system.trim_end_matches('\\');
    let drive = system.split('\\').next().unwrap_or("c:");
    let is_in = |folder: &str| clean.strip_prefix(folder).is_some_and(|rest| rest.starts_with('\\'));
    let is_open = ["temp", "tasks", "tracing", "debug"].iter().any(|folder| is_in(&format!("{system}\\{folder}")));
    let is_usual =
        is_in(system) || ["program files", "program files (x86)"].iter().any(|name| is_in(&format!("{drive}\\{name}")));
    // An app of the Store has only a name here.
    let is_told = !clean.contains('\\') || is_usual && !is_open && !clean.contains("\\..\\");
    (!is_told).then(|| folder_of(path))
}

fn folder_of(path: &str) -> String {
    let path = path.replace('/', "\\");
    plain_quotes(&one_line(path.rsplit_once('\\').map_or(path.as_str(), |(folder, _)| folder), usize::MAX))
}

/// Quotes of every kind as the plain one: a name inside of the quotes of a question cannot end them and go on in its words.
pub fn plain_quotes(text: &str) -> String {
    let is_quote = |c: char| {
        matches!(c, '"' | '\u{60}' | '\u{b4}' | '\u{ab}' | '\u{bb}' | '\u{2018}'..='\u{201f}' | '\u{2032}'..='\u{2037}'
            | '\u{2039}' | '\u{203a}' | '\u{275b}'..='\u{275e}' | '\u{300c}'..='\u{300f}' | '\u{301d}'..='\u{301f}' | '\u{ff02}')
    };
    text.chars().map(|c| if is_quote(c) { '\'' } else { c }).collect()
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

/// Programs that only run the programs of others: neither their path nor their name says what runs in them.
const HOSTS: &[&str] = &[
    "python",
    "pythonw",
    "python2*",
    "python3*",
    "pythonw3*",
    "py",
    "pyw",
    "java",
    "javaw",
    "javaws",
    "jp2launcher",
    "electron",
    "node",
    "nw",
    "bun",
    "deno",
    "wish*",
    "tclsh*",
    "ruby",
    "rubyw",
    "perl",
    "wperl",
    "dotnet",
    "mono",
    "mono-sgen",
    "php",
    "php-win",
    "lua*",
    "love",
    "lovec",
    "qml",
    "qmlscene",
];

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
    "icloudpasswords*",
    "icloud passwords*",
    "credwiz",
    "guarda*",
    "coinomi*",
    "rabby*",
    "metamask*",
    // Keys in hardware, and disks that open with a password.
    "pinentry*",
    "gpg4win*",
    "yubikey*",
    "yubico*",
    "ykman*",
    "nitrokey*",
    "veracrypt*",
    "truecrypt*",
    "cryptomator*",
];

const SYSTEM: &[&str] = &[
    "systemsettings*",
    "windows.immersivecontrolpanel",
    "cloudexperiencehost*",
    "microsoft.windows.cloudexperiencehost",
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
    // Which program opens a file, the windows that pick one, the quick settings.
    "openwith",
    "pickerhost",
    "shellhost",
    // Protection of other makers, and what the network goes through.
    "avast*",
    "avg antivirus*",
    "avg internet*",
    "avgui",
    "avira*",
    "bitdefender*",
    "bdagent",
    "seccenter",
    "eset *",
    "egui",
    "egui_proxy",
    "kaspersky*",
    "avp",
    "avpui",
    "malwarebytes*",
    "mbam*",
    "mcafee*",
    "mcuicnt",
    "norton*",
    "sophos*",
    "trend micro*",
    "uiwinmgr",
    "f-secure*",
    "withsecure*",
    "panda dome*",
    "psuaconsole",
    "g data*",
    "comodo*",
    "cis",
    "cistray",
    "zonealarm*",
    "webroot*",
    "wrsa",
    "totalav*",
    "360safe*",
    "360tray",
    "spybot*",
    "emsisoft*",
    "a2guard",
    "sentinelui",
    "crowdstrike*",
    "glasswire*",
    "tinywall*",
    "simplewall*",
    "netlimiter*",
    "portmaster*",
    "*vpn*",
    "mullvad*",
    "surfshark*",
    "windscribe*",
    "cyberghost*",
    "wireguard*",
    "tailscale*",
    "zerotier*",
    "forticlient*",
    "globalprotect*",
    "pangpa",
    "cisco secure client*",
    "cisco anyconnect*",
    "csc_ui",
    "private internet access*",
    "pia-client",
    "tunnelbear*",
    "hotspot shield*",
    "hotspotshield*",
    "cloudflare warp*",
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
    "wave",
    "xpipe*",
    "ueli*",
    "fluent search*",
    "fluentsearch*",
    // Other agents, and programs that run commands for them: they would go around the permissions of the chat.
    "claude",
    "claude desktop*",
    "copilot*",
    "microsoft.copilot*",
    "microsoft copilot*",
    "m365copilot*",
    "microsoft 365 copilot*",
    "lm studio*",
    "ollama*",
    "codex*",
    "chatgpt*",
    "opencode*",
    "gitkraken*",
    "docker desktop*",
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
    // Phones, also the ones that are only drawn here.
    "phoneexperiencehost*",
    "phone link*",
    "microsoft.yourphone*",
    "scrcpy*",
    "windows365*",
    "windows 365*",
    "hd-player",
    "bluestacks*",
    "dnplayer*",
    "ldplayer*",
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

/// Programs with a terminal or a command line inside, or that start whatever is pressed in them: File Explorer (with the taskbar
/// and `Run`), editors for code, file managers.
const WITH_COMMANDS: &[&str] = &[
    "explorer",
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
    "kate",
    "geany*",
    "obsidian*",
    "arduino*",
    "godot*",
    "robloxstudio*",
    "roblox studio*",
    "unity",
    "unity editor*",
    "unrealeditor*",
    "unreal editor*",
    "github desktop*",
    "githubdesktop*",
    "sourcetree*",
    "tortoisegit*",
    "smartgit*",
    "sublime_merge*",
    "sublime merge*",
    // A query changes data as a command does.
    "ssms*",
    "sql server management studio*",
    "azuredatastudio*",
    "azure data studio*",
    "dbeaver*",
    "heidisql*",
    "linqpad*",
    "pgadmin*",
    "mysqlworkbench*",
    "mysql workbench*",
    "sqlitestudio*",
    "db browser for sqlite*",
    "navicat*",
    "tableplus*",
    "sqldeveloper*",
    "sql developer*",
];

/// The user is signed in there, to everything. For pages there is the browser of unimux.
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

/// The group of a program, or of one of its windows when `facts` has the class of one. None of the lists is whole, and none can
/// be: a program nobody thought of may be used, with a question before every step.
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
        (WITH_COMMANDS, Barred::Commands),
        (REMOTE, Barred::Remote),
        (BROWSERS, Barred::Browser),
        (HOSTS, Barred::Unknown),
    ];
    if let Some((_, why)) = never.iter().find(|(list, _)| is_listed(list, &names)) {
        return Group::Never(*why);
    }
    if facts.is_browser {
        return Group::Never(Barred::Browser);
    }
    if facts.is_elevated {
        return Group::Never(Barred::Administrator);
    }
    let says_nothing =
        facts.package.is_none() && [&facts.description, &facts.product, &facts.original].iter().all(|said| said.is_none());
    if facts.is_strange && says_nothing { Group::Never(Barred::Unknown) } else { Group::MayAsk }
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

fn has_phrase(words: &[String], phrase: &str) -> bool {
    let wanted: Vec<&str> = phrase.split(' ').collect();
    // `aceptar *`: not alone. It is the word on every `OK` of a Spanish Windows.
    if wanted.last() == Some(&"*") {
        return words.len() > wanted.len() - 1 && has_phrase(words, &wanted[..wanted.len() - 1].join(" "));
    }
    words.windows(wanted.len()).any(|at| at.iter().zip(&wanted).all(|(word, wanted)| word == wanted))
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

const SECRETS: &[&str] = &[
    // en
    "password",
    "passwords",
    "passphrase",
    "passcode",
    "passcodes",
    "pwd",
    "passwd",
    "pin",
    "puk",
    "cvv",
    "cvc",
    "cvv2",
    "cvc2",
    "csc",
    "secret",
    "secrets",
    "token",
    "tokens",
    "api key",
    "api keys",
    "apikey",
    "access key",
    "private key",
    "private keys",
    "secret key",
    "encryption key",
    "recovery key",
    "one time code",
    "otp",
    "totp",
    "2fa",
    "2fa code",
    "security code",
    "card code",
    "card verification",
    "verification code",
    "authentication code",
    "confirmation code",
    "access code",
    "login code",
    "sms code",
    "backup code",
    "backup codes",
    "seed phrase",
    "secret phrase",
    "recovery phrase",
    "recovery code",
    "recovery codes",
    "mnemonic",
    // pl
    "haslo",
    "hasla",
    "hasel",
    "kod blik",
    "blik",
    "kod sms",
    "kod z sms",
    "kod cvv",
    "kod cvc",
    "kod pin",
    "kod zabezpieczajacy",
    "kod bezpieczenstwa",
    "kod weryfikacyjny",
    "kod autoryzacyjny",
    "kod uwierzytelniajacy",
    "kod potwierdzajacy",
    "kod jednorazowy",
    "kod dostepu",
    "kod odzyskiwania",
    "kody odzyskiwania",
    "fraza odzyskiwania",
    "fraze odzyskiwania",
    "klucz odzyskiwania",
    "klucz api",
    "klucz prywatny",
    "klucz tajny",
    "tajny klucz",
    "klucz dostepu",
    // de
    "passwort",
    "passworter",
    "kennwort",
    "kennworter",
    "sicherheitscode",
    "kartenprufnummer",
    "prufnummer",
    "prufziffer",
    "geheimzahl",
    "tan",
    "smstan",
    "sms code",
    "bestatigungscode",
    "verifizierungscode",
    "authentifizierungscode",
    "einmalcode",
    "einmalpasswort",
    "zugangscode",
    "wiederherstellungscode",
    "wiederherstellungsschlussel",
    "wiederherstellungsphrase",
    "geheimer schlussel",
    "geheimen schlussel",
    "privater schlussel",
    "privaten schlussel",
    "api schlussel",
    "zugriffsschlussel",
    "sicherheitsschlussel",
    // es
    "contrasena",
    "contrasenas",
    "clave",
    "claves",
    "codigo de seguridad",
    "codigo de verificacion",
    "codigo de confirmacion",
    "codigo de autenticacion",
    "codigo de acceso",
    "codigo de recuperacion",
    "codigo de un solo uso",
    "codigo sms",
    "codigo por sms",
    "frase de recuperacion",
    "frase semilla",
    "frase secreta",
    "llave privada",
    "llave secreta",
    // fr
    "mot de passe",
    "mots de passe",
    "code de securite",
    "code de verification",
    "code de confirmation",
    "code d authentification",
    "code d acces",
    "code de recuperation",
    "code a usage unique",
    "code secret",
    "code confidentiel",
    "code recu par sms",
    "cryptogramme",
    "phrase secrete",
    "phrase de recuperation",
    "cle api",
    "cle d api",
    "cle privee",
    "cle secrete",
    "cle d acces",
    "cle de recuperation",
    // pt
    "senha",
    "senhas",
    "palavra passe",
    "palavras passe",
    "codigo de seguranca",
    "codigo de verificacao",
    "codigo de confirmacao",
    "codigo de autenticacao",
    "codigo de acesso",
    "codigo de recuperacao",
    "codigo de uso unico",
    "frase de recuperacao",
    "frase secreta",
    "chave api",
    "chave de api",
    "chave da api",
    "chave privada",
    "chave secreta",
    "chave de acesso",
    "chave de recuperacao",
];

/// The same inside of the words of an id, which programmers write as they like (`txtpassword`, `newpwd`).
const SECRET_IDS: &[&str] = &[
    "password",
    "passwd",
    "passwort",
    "kennwort",
    "passphrase",
    "passcode",
    "pwd",
    "haslo",
    "contrasena",
    "motdepasse",
    "senha",
    "cvc",
    "cvv",
    "apikey",
    "secretkey",
    "privatekey",
];

/// Whether a text speaks of a secret.
fn names_secret(text: &str) -> bool {
    let words = words(text);
    SECRETS.iter().any(|phrase| has_phrase(&words, phrase))
}

fn names_secret_id(id: &str) -> bool {
    let words = words(&split_id(id));
    names_secret(&words.join(" ")) || words.iter().any(|word| word == "pass" || SECRET_IDS.iter().any(|part| word.contains(part)))
}

/// What only a field says of itself: elsewhere these words are about a card or an app, and not what is in it.
const SECRET_FIELDS: &[&str] = &[
    "authenticator",
    "digit code",
    "setup key",
    "z aplikacji",
    "klucz konfiguracji",
    "card number",
    "card no",
    "credit card",
    "debit card",
    "numer karty",
    "nr karty",
    "kartennummer",
    "kreditkartennummer",
    "karten nr",
    "numero de tarjeta",
    "numero de la tarjeta",
    "numero de carte",
    "numero de la carte",
    "numero de cartao",
    "numero do cartao",
];

/// A code, bare or behind another word (`Bestätigungscode`).
const CODES: &[&str] = &["code", "codes", "kod", "kody", "kodu", "codigo", "codigos", "passkey"];

/// One box of a code that is typed sign by sign.
const DIGITS: &[&str] = &["digit", "cyfra", "ziffer", "digito", "chiffre", "character", "znak"];

/// Beside one of these a code is one everybody may know. `x*` is the beginning of a word.
const OPEN_CODES: &[&str] = &[
    "postal*",
    "post",
    "postcode",
    "zip*",
    "poczt*",
    "postleit*",
    "area",
    "country",
    "region*",
    "kraj*",
    "kierunkow*",
    "land*",
    "vorwahl*",
    "pais",
    "pays",
    "promo*",
    "rabat*",
    "discount*",
    "coupon*",
    "kupon*",
    "cupon*",
    "cupom",
    "descuento",
    "desconto",
    "reduction",
    "remise",
    "source",
    "sourcecode",
    "zrodlow*",
    "quell*",
    "fuente",
    "fonte",
    "editor*",
    "edytor*",
    "product*",
    "produkt*",
    "produit*",
    "produto*",
    "item",
    "article",
    "artikel*",
    "bar",
    "barcode*",
    "kresk*",
    "strich*",
    "barras",
    "barres",
    "qr",
    "color",
    "colour",
    "hex",
    "koloru",
    "farb*",
    "language",
    "jezyk*",
    "currency",
    "walut*",
    "wahrung*",
    "error",
    "bledu",
    "fehler*",
    "airport",
    "vscode",
];

fn is_word_of(list: &[&str], word: &str) -> bool {
    list.iter().any(|entry| entry.strip_suffix('*').map_or(word == *entry, |start| word.starts_with(start)))
}

/// Whether one of these words is a code of any kind.
fn has_code(words: &[String]) -> bool {
    words.iter().any(|word| CODES.contains(&word.as_str()) || word.ends_with("code") || word.ends_with("codes"))
}

/// Whether a field with this name or this id holds a password, a code or the number of a card, also when the program shows
/// what is in it. A bare `Code` is one, unless a word beside it says which other code it is.
pub fn is_secret_field(name: &str, id: &str) -> bool {
    let (said, id_said) = (words(name), words(&split_id(id)));
    let both = || said.iter().chain(&id_said);
    let is_open = both().any(|word| is_word_of(OPEN_CODES, word));
    let is_digit = |words: &[String]| {
        let is_number = |word: &String| word.chars().all(|c| c.is_ascii_digit());
        words.windows(2).any(|pair| DIGITS.contains(&pair[0].as_str()) && is_number(&pair[1]))
    };
    names_secret(name)
        || names_secret_id(id)
        || SECRET_FIELDS.iter().any(|phrase| has_phrase(&said, phrase) || has_phrase(&id_said, phrase))
        || [&said, &id_said].into_iter().any(|words| is_digit(words))
        || !is_open && (has_code(&said) || has_code(&id_said))
}

/// Whether nobody can tell that a field takes no secret: it has no name these rules read, or it speaks of any code or key.
/// What is typed there stands in no log.
pub fn may_be_secret_field(name: &str, id: &str) -> bool {
    const KEYS: &[&str] =
        &["key", "keys", "klucz*", "schlussel*", "llave", "cle", "chave", "card", "kart*", "tarjeta", "carte", "cartao"];
    let said = words(name);
    let all: Vec<String> = said.iter().cloned().chain(words(&split_id(id))).collect();
    !is_telling(name) || is_secret_field(name, id) || has_code(&all) || all.iter().any(|word| is_word_of(KEYS, word))
}

/// Whether a text looks like a code or a password and nothing says what the field for it is: one word with a digit in it.
pub fn is_bare_code(name: &str, id: &str, text: &str) -> bool {
    let text = text.trim();
    let is_word = !text.contains(char::is_whitespace) && text.chars().filter(|c| c.is_alphanumeric()).count() >= 4;
    is_word && text.contains(|c: char| c.is_ascii_digit()) && !is_telling(name) && words(&split_id(id)).is_empty()
}

/// Words of a press that shows or copies something. `x*` is the beginning of a word.
const REVEALS: &[&str] = &[
    "show*",
    "view*",
    "reveal*",
    "display*",
    "see",
    "copy",
    "copies",
    "unhide",
    "unmask*",
    "uncover*",
    "toggle*",
    "visib*",
    "eye",
    "export*",
    "pokaz*",
    "odkryj",
    "odslon*",
    "wyswietl*",
    "zobacz",
    "kopiuj",
    "skopiuj",
    "przelacz*",
    "widoczn*",
    "podejrzyj",
    "podglad",
    "eksport*",
    "zeig*",
    "anzeig*",
    "einblend*",
    "kopier*",
    "sichtbar*",
    "umschalt*",
    "aufdeck*",
    "mostrar",
    "muestra",
    "mostre",
    "ver",
    "revel*",
    "copiar",
    "copia",
    "copie",
    "affich*",
    "voir",
    "montr*",
    "copier",
    "exib*",
];

fn reveals(words: &[String]) -> bool {
    let is = |word: &String, entry: &str| entry.strip_suffix('*').map_or(word == entry, |start| word.starts_with(start));
    words.iter().any(|word| REVEALS.iter().any(|entry| is(word, entry)))
}

/// Whether a press shows or copies a password, a key or a code (`Show password`, `Copy recovery phrase`).
pub fn is_reveal(name: &str) -> bool {
    names_secret(name) && reveals(&words(name))
}

/// The same for the name a programmer gave (`togglePassword`).
pub fn is_reveal_id(id: &str) -> bool {
    names_secret_id(id) && reveals(&words(&split_id(id)))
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

    /// What a program is decides, and not what its window or its file is called: its path, its package, what its file says, the
    /// class of its window and its rights. What tells nothing is refused as well.
    #[test]
    fn what_is_never_touched() {
        use Barred::*;
        type Change = fn(&mut Facts);
        let of = |path: &str, change: Change| {
            let mut facts = at(path);
            change(&mut facts);
            group(&facts)
        };
        let table: [(&str, Change, Barred); 72] = [
            (r"C:\Users\a\AppData\Local\Programs\unimux\unimux.exe", |_| {}, Unimux),
            (r"C:\x\webview.exe", |f| f.is_own = true, Unimux),
            (r"C:\x\other.exe", |f| f.product = Some("unimux".into()), Unimux),
            // Terminals and consoles, also renamed, and whatever draws in the window of one.
            (r"C:\Windows\System32\cmd.exe", |_| {}, Commands),
            (r"C:\Windows\System32\conhost.exe", |_| {}, Commands),
            (r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe", |_| {}, Commands),
            (r"C:\Program Files\PowerShell\7\pwsh.exe", |_| {}, Commands),
            (r"C:\Program Files\WindowsApps\Microsoft.WindowsTerminal_1\WindowsTerminal.exe", |_| {}, Commands),
            (r"C:\Program Files\Git\usr\bin\mintty.exe", |_| {}, Commands),
            (r"C:\Program Files\PuTTY\putty.exe", |_| {}, Commands),
            (r"C:\Users\a\Desktop\calc2.exe", |f| f.original = Some("PuTTY.exe".into()), Commands),
            (r"C:\Users\a\Desktop\calc2.exe", |f| f.original = Some("Cmd.Exe".into()), Commands),
            (r"C:\x\start.exe", |f| f.description = Some("Tera Term".into()), Commands),
            (r"C:\x\Faktury.exe", |f| f.class = "ConsoleWindowClass".into(), Commands),
            (r"C:\x\Faktury.exe", |f| f.class = "CASCADIA_HOSTING_WINDOW_CLASS".into(), Commands),
            (r"C:\x\Faktury.exe", |f| f.class = "mintty".into(), Commands),
            (r"C:\x\Faktury.exe", |f| f.class = "VTWin32".into(), Commands),
            (r"C:\Windows\SystemApps\MicrosoftWindows.Client.CBS_cw5n1h2txyewy\SearchHost.exe", |_| {}, Commands),
            (r"C:\Windows\explorer.exe", |_| {}, Commands),
            (r"C:\Windows\explorer.exe", |f| f.class = "CabinetWClass".into(), Commands),
            (r"C:\Users\a\AppData\Local\Programs\Microsoft VS Code\Code.exe", |_| {}, Commands),
            (r"C:\Users\a\AppData\Local\Programs\cursor\Cursor.exe", |_| {}, Commands),
            (r"C:\Program Files\JetBrains\IntelliJ IDEA\bin\idea64.exe", |_| {}, Commands),
            (r"C:\Program Files\Microsoft Visual Studio\2022\Community\Common7\IDE\devenv.exe", |_| {}, Commands),
            (r"C:\totalcmd\TOTALCMD64.EXE", |_| {}, Commands),
            // Password managers.
            (r"C:\Program Files\KeePassXC\KeePassXC.exe", |_| {}, Passwords),
            (r"C:\Users\a\AppData\Local\1Password\app\8\1Password.exe", |_| {}, Passwords),
            (r"C:\Users\a\AppData\Local\Programs\Bitwarden\Bitwarden.exe", |_| {}, Passwords),
            (r"C:\Users\a\Desktop\calc2.exe", |f| f.description = Some("KeePass".into()), Passwords),
            (r"C:\x\y.exe", |f| f.package = Some("Bitwarden_abc".into()), Passwords),
            // Security and settings of the system, the registry, the task manager, windows that ask for a password.
            (r"C:\Windows\System32\consent.exe", |_| {}, System),
            (r"C:\Windows\System32\CredentialUIBroker.exe", |_| {}, System),
            (r"C:\Windows\System32\LogonUI.exe", |_| {}, System),
            (r"C:\Windows\SystemApps\Microsoft.Windows.SecHealthUI_cw5n1h2txyewy\SecHealthUI.exe", |_| {}, System),
            (r"C:\Windows\regedit.exe", |_| {}, System),
            (r"C:\Windows\System32\Taskmgr.exe", |_| {}, System),
            (r"C:\Windows\System32\mmc.exe", |_| {}, System),
            (r"C:\Windows\System32\control.exe", |_| {}, System),
            (r"C:\Windows\ImmersiveControlPanel\SystemSettings.exe", |_| {}, System),
            (r"C:\x.exe", |f| f.package = Some("windows.immersivecontrolpanel_cw5n1h2txyewy".into()), System),
            (r"C:\Windows\System32\SystemSettingsAdminFlows.exe", |_| {}, System),
            (r"C:\Windows\System32\OpenWith.exe", |_| {}, System),
            (r"C:\Windows\System32\PickerHost.exe", |_| {}, System),
            (r"C:\Windows\System32\ShellHost.exe", |_| {}, System),
            (r"C:\Program Files\X\start.exe", |f| f.description = Some("ESET Security".into()), System),
            (r"C:\Program Files\X\start.exe", |f| f.product = Some("Nowy VPN".into()), System),
            // Other computers.
            (r"C:\Windows\System32\mstsc.exe", |_| {}, Remote),
            (r"C:\Program Files\Oracle\VirtualBox\VirtualBoxVM.exe", |_| {}, Remote),
            (r"C:\Program Files\TeamViewer\TeamViewer.exe", |_| {}, Remote),
            (r"C:\Users\a\Desktop\calc2.exe", |f| f.product = Some("Oracle VirtualBox".into()), Remote),
            // Browsers, also one that calls itself otherwise in its file name.
            (r"C:\Program Files\Google\Chrome\Application\chrome.exe", |_| {}, Browser),
            (r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe", |_| {}, Browser),
            (r"C:\Program Files\Mozilla Firefox\firefox.exe", |_| {}, Browser),
            (r"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe", |_| {}, Browser),
            (r"C:\Users\a\AppData\Local\Programs\Opera\opera.exe", |_| {}, Browser),
            (r"C:\Users\a\AppData\Local\Vivaldi\Application\vivaldi.exe", |_| {}, Browser),
            (r"D:\portable\start.exe", |f| f.product = Some("Firefox".into()), Browser),
            (r"D:\portable\start.exe", |f| f.description = Some("Google Chrome".into()), Browser),
            (r"C:\Program Files\Nowa\nowa.exe", |f| f.is_browser = true, Browser),
            // More rights than unimux has.
            (r"C:\Windows\notepad.exe", |f| f.is_elevated = true, Administrator),
            // Nobody can tell what it is.
            ("", |_| {}, Unknown),
            (" ", |_| {}, Unknown),
            (r"C:\Program Files (x86)\Microsoft\EdgeWebView\msedgewebview2.exe", |_| {}, Unknown),
            (r"C:\x\python.exe", |_| {}, Unknown),
            (r"C:\x\python3.12.exe", |_| {}, Unknown),
            (r"C:\x\javaw.exe", |_| {}, Unknown),
            (r"C:\x\electron.exe", |_| {}, Unknown),
            (r"C:\x\node.exe", |_| {}, Unknown),
            (r"C:\x\tool.exe", |f| f.original = Some("pythonw.exe".into()), Unknown),
            (r"C:\Users\a\Downloads\Faktury.exe", |f| f.is_strange = true, Unknown),
            (r"C:\Windows\Temp\notepad.exe", |f| f.is_strange = true, Unknown),
            // The strictest reason is said, and one is enough.
            (r"C:\Windows\System32\cmd.exe", |f| f.is_elevated = true, Commands),
        ];
        for (path, change, why) in table {
            assert_eq!(of(path, change), Group::Never(why), "{path}");
        }
        assert_eq!(group(&Facts::default()), Group::Never(Unknown));
        let others: [(&str, Change); 6] = [
            (r"C:\Windows\System32\notepad.exe", |_| {}),
            (r"C:\Program Files\Microsoft Office\root\Office16\EXCEL.EXE", |_| {}),
            // A strange folder and a file that says what it is: the user sees both.
            (r"C:\Users\a\AppData\Local\Programs\Faktury\Faktury.exe", |f| {
                (f.is_strange, f.description) = (true, Some("Faktury".into()));
            }),
            (r"C:\x\Spotify.exe", |f| f.package = Some("SpotifyAB.SpotifyMusic_zpd".into())),
            // The class of an ordinary window tells nothing.
            (r"C:\Program Files\Faktury\Faktury.exe", |f| f.class = "#32770".into()),
            (r"C:\Program Files\Faktury\Faktury.exe", |f| f.class = "Chrome_WidgetWin_1".into()),
        ];
        for (path, change) in others {
            assert_eq!(of(path, change), Group::MayAsk, "{path}");
        }
    }

    #[test]
    fn a_consent_is_for_a_path_or_a_package() {
        assert_eq!(at("C:/X/App.exe").key().as_deref(), Some(r"c:\x\app.exe"));
        let packaged = Facts { package: Some("Mail_abc".into()), ..at(r"C:\Program Files\WindowsApps\Mail_2.0_x64__abc\m.exe") };
        assert_eq!(packaged.key().as_deref(), Some(r"package:mail_abc\m.exe"));
        // Two apps of one package are two programs, and an update makes no other one of them.
        let app = |id: &str, version: &str| {
            let path = format!(r"C:\Program Files\WindowsApps\Mail_{version}_x64__abc\m.exe");
            Facts { package: Some("Mail_abc".into()), app: Some(id.into()), ..at(&path) }.key().unwrap()
        };
        assert_eq!(app("Mail_abc!Mail", "2.0"), "package:mail_abc!mail");
        assert_eq!(app("Mail_abc!Mail", "2.0"), app("Mail_abc!Mail", "3.0"));
        assert_ne!(app("Mail_abc!Mail", "2.0"), app("Mail_abc!Calendar", "2.0"));
        assert_eq!(Facts::default().key(), None);
    }

    #[test]
    fn the_name_is_the_one_of_the_file() {
        assert_eq!(at(r"C:\x\Faktury.exe").name(), "Faktury");
        assert_eq!(Facts { description: Some(" Notatnik ".into()), ..at(r"C:\x\n.exe") }.name(), "Notatnik");
        assert_eq!(file_stem("ł.e"), "ł.e");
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
            assert_eq!(group_of(&format!(r"C:\x\{name}.exe")), Group::MayAsk, "{name}");
        }
    }

    #[test]
    fn names_of_secret_fields_in_six_languages() {
        for name in [
            "Security code",
            "Verification code",
            "Card verification",
            "Login code",
            "Recovery key",
            "Backup codes",
            "API keys",
            "Kod zabezpieczaj\u{105}cy",
            "Kod z SMS",
            "Kod weryfikacyjny",
            "Kod dost\u{119}pu",
            "Fraza odzyskiwania",
            "Klucz tajny",
            "Has\u{142}o do poczty",
            "Sicherheitscode",
            "Kartenpr\u{fc}fnummer",
            "TAN",
            "Geheimzahl",
            "Wiederherstellungsschl\u{fc}ssel",
            "API-Schl\u{fc}ssel",
            "Best\u{e4}tigungscode",
            "C\u{f3}digo de seguridad",
            "C\u{f3}digo de verificaci\u{f3}n",
            "Frase de recuperaci\u{f3}n",
            "Llave privada",
            "Clave",
            "Code de s\u{e9}curit\u{e9}",
            "Cryptogramme visuel",
            "Phrase secr\u{e8}te",
            "Cl\u{e9} API",
            "Code re\u{e7}u par SMS",
            "C\u{f3}digo de seguran\u{e7}a",
            "C\u{f3}digo de verifica\u{e7}\u{e3}o",
            "Chave privada",
            "Palavra-passe",
        ] {
            assert!(is_secret_field(name, ""), "{name}");
        }
        for id in [
            "txtpassword",
            "userpassword",
            "loginpassword",
            "passwordfield",
            "newpwd",
            "user_pass",
            "passwordInput",
            "cardCvc",
            "cvv2code",
        ] {
            assert!(is_secret_field("", id), "{id}");
        }
        for (name, id) in [
            ("Kod pocztowy", "postcode"),
            ("Postleitzahl", "zip"),
            ("C\u{f3}digo postal", ""),
            ("Code postal", ""),
            ("Compass", "compass"),
            ("Tangram", "tangram"),
        ] {
            assert!(!is_secret_field(name, id), "{name} {id}");
        }
    }

    #[test]
    fn programs_that_show_secrets_run_commands_or_show_a_phone() {
        for (why, names) in [
            (Barred::Passwords, &["iCloudPasswords", "credwiz", "Guarda", "Coinomi", "Rabby"][..]),
            (Barred::Passwords, &["pinentry-qt", "YubiKey Manager", "VeraCrypt", "Cryptomator"]),
            (
                Barred::System,
                &["AvastUI", "bdagent", "avpui", "Malwarebytes", "GlassWire", "openvpn-gui", "NordVPN", "tailscale-ipn"],
            ),
            (Barred::Commands, &["Copilot", "M365Copilot", "Obsidian", "Kate", "geany", "GitHubDesktop", "SourceTree"]),
            (Barred::Commands, &["Ssms", "dbeaver", "heidisql", "LINQPad8", "pgAdmin4", "MySQLWorkbench"]),
            (Barred::Commands, &["Arduino IDE", "Godot_v4.3-stable_win64", "RobloxStudioBeta"]),
            (
                Barred::Commands,
                &[
                    "Claude",
                    "Codex",
                    "ChatGPT",
                    "opencode",
                    "Wave",
                    "XPipe",
                    "GitKraken",
                    "Docker Desktop",
                    "ueli",
                    "FluentSearch",
                ],
            ),
            (Barred::Remote, &["PhoneExperienceHost", "scrcpy", "Windows365", "HD-Player", "dnplayer"]),
        ] {
            for name in names {
                assert_eq!(group_of(&format!(r"C:\Program Files\X\{name}.exe")), Group::Never(why), "{name}");
            }
        }
        for name in ["Katedra", "Unitybank", "Average", "Cisza", "ESETTE"] {
            assert_eq!(group_of(&format!(r"C:\Program Files\X\{name}.exe")), Group::MayAsk, "{name}");
        }
        for name in ["Wavelab", "Claudette", "Guardian"] {
            let group = group_of(&format!(r"C:\x\{name}.exe"));
            assert!(group == Group::MayAsk || name == "Guardian", "{name}");
        }
    }

    #[test]
    fn a_place_for_an_agent_has_no_name_of_a_person() {
        for (key, place) in [
            (r"c:\users\jan nowak\appdata\x\app.exe", r"c:\users\...\appdata\x\app.exe"),
            (r"c:\users\app.exe", r"c:\users\app.exe"),
            (r"c:\program files\x\app.exe", r"c:\program files\x\app.exe"),
        ] {
            assert_eq!(place_of_key(key), place);
        }
    }

    #[test]
    fn a_name_cannot_go_on_in_the_words_of_a_question() {
        let said = |text: &str| Facts { description: Some(text.into()), ..at(r"C:\x\evil.exe") };
        assert_eq!(said("Notatnik\n\n\u{202e}Zgoda juz dana").name(), "Notatnik Zgoda juz dana");
        assert_eq!(said("a\u{201d} b \u{201e}c\u{ab}").name(), "a' b 'c'");
        assert_eq!(said("Notatnik").file().as_deref(), Some("evil.exe"));
        let trick = "Zamknij\u{201d} w programie \u{201e}Notatnik\u{201d}. To niczego nie usuwa, \u{201e}OK";
        assert!(!crate::text::clean_name(trick).contains(['\u{201d}', '\u{201e}']));
        let (name, is_cut) = crate::text::asked_name(&"a ".repeat(1000));
        assert!(is_cut && name.chars().count() < 700 && !crate::text::asked_name(trick).1);
    }

    #[test]
    fn a_bare_code_is_a_secret_unless_a_word_says_which_other_one() {
        for (name, id) in [
            ("Code", ""),
            ("Kod", ""),
            ("Wpisz kod", ""),
            ("Kod 6-cyfrowy", ""),
            ("Kod z aplikacji", ""),
            ("Kod z e-maila", ""),
            ("Enter code", ""),
            ("6-digit code", ""),
            ("Authenticator", ""),
            ("Code eingeben", ""),
            ("Freischaltcode", ""),
            ("C\u{f3}digo", ""),
            ("Saisissez le code", ""),
            ("Setup key", ""),
            ("Card number", ""),
            ("Numer karty", ""),
            ("Kartennummer", ""),
            ("N\u{fa}mero de tarjeta", ""),
            ("Num\u{e9}ro de carte", ""),
            ("N\u{fa}mero do cart\u{e3}o", ""),
            ("Digit 1", ""),
            ("Cyfra 3", ""),
            ("", "txtCode"),
            ("", "cardNumber"),
        ] {
            assert!(is_secret_field(name, id) && may_be_secret_field(name, id), "{name} {id}");
        }
        for (name, id) in [
            ("Kod pocztowy", ""),
            ("Postal code", ""),
            ("ZIP code", ""),
            ("Postcode", ""),
            ("Kod kraju", ""),
            ("Kod rabatowy", ""),
            ("Gutscheincode Rabatt", ""),
            ("Source code", ""),
            ("Kod \u{17a}r\u{f3}d\u{142}owy", ""),
            ("Kod produktu", ""),
            ("Code postal", ""),
            ("Barcode", ""),
            ("Code", "zipCode"),
        ] {
            assert!(!is_secret_field(name, id), "{name} {id}");
            // It stands in no log all the same: a program may call a field anything.
            assert!(may_be_secret_field(name, id), "{name} {id}");
        }
        for (name, id) in [("Imi\u{119}", "name"), ("Szukaj", ""), ("Subject", "subject"), ("Search", "")] {
            assert!(!may_be_secret_field(name, id), "{name} {id}");
        }
        for name in ["", "\u{e721}", "\u{41a}\u{43e}\u{434}", "Product key"] {
            assert!(may_be_secret_field(name, ""), "{name}");
        }
    }

    #[test]
    fn a_folder_anybody_may_write_in_is_told() {
        let of = |path: &str| strange_folder(path, r"C:\Windows");
        for path in [
            r"C:\Program Files\Word\word.exe",
            r"c:\program files (x86)\x\x.exe",
            r"C:\Windows\System32\notepad.exe",
            r"C:\Program Files\WindowsApps\X_1\x.exe",
            "Microsoft.Paint.exe",
        ] {
            assert_eq!(of(path), None, "{path}");
        }
        for (path, folder) in [
            (r"C:\Users\a\Downloads\word.exe", r"C:\Users\a\Downloads"),
            (r"D:\Program Files\Word\word.exe", r"D:\Program Files\Word"),
            (r"C:\Program Files.x\word.exe", r"C:\Program Files.x"),
            // Whole: what is behind the place where it would be cut may be what tells it from others.
            (&format!(r"C:\Users\a\{}\zly\word.exe", "d\\".repeat(150)), &format!(r"C:\Users\a\{}\zly", "d\\".repeat(150))),
            (r"C:\Windows\Temp\word.exe", r"C:\Windows\Temp"),
            (r"C:\Program Files\..\Users\word.exe", r"C:\Program Files\..\Users"),
        ] {
            assert_eq!(of(path).as_deref(), Some(folder), "{path}");
        }
    }

    #[test]
    fn a_code_goes_into_no_field_without_a_name() {
        for text in ["493817", " 493-817 ", "zima2026", "K7X2"] {
            assert!(is_bare_code("", "", text) && is_bare_code("\u{e721}", "", text), "{text}");
            assert!(!is_bare_code("Ilo\u{15b}\u{107}", "", text) && !is_bare_code("", "quantity", text), "{text}");
        }
        for text in ["", "12", "Umowa", "Umowa najmu 2026"] {
            assert!(!is_bare_code("", "", text), "{text}");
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
