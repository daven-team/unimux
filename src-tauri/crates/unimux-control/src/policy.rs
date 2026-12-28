//! Which programs an agent may use, which buttons ask every time, and which fields are secret. Pure rules in code: neither a
//! setting nor an agent can make the lists shorter.
//!
//! A program is told by the path of its process and by what its file says about itself, never by the title of a window.

use std::collections::HashMap;
use std::sync::LazyLock;

use serde::{Deserialize, Serialize};

use crate::deeds;
use crate::model::Barred;
use crate::text::one_line;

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
    /// The app in the package (`Name_publisher!App`): a package may hold several.
    pub app: Option<String>,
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
    /// The number of the process and when it started, for a program that runs.
    pub process: Option<(u32, u64)>,
}

impl Facts {
    /// What names the program in a consent: the app of its package, so that an update does not ask again, or its path. A program
    /// of a package that is none of its apps is told by its file.
    ///
    /// Of one that only runs others (`python.exe`) each running process is a program of its own.
    pub fn key(&self) -> Option<String> {
        let key = match &self.package {
            Some(package) => {
                let app = self.app.clone().or_else(|| {
                    let file = self.path.as_deref()?.rsplit(['\\', '/']).next()?;
                    Some(format!("{package}\\{file}"))
                });
                format!("package:{}", app?.to_lowercase())
            }
            None => self.path.as_ref()?.replace('/', "\\").to_lowercase(),
        };
        Some(match self.process {
            Some((pid, started)) if self.is_host() => format!("{key}{RUN}{pid}-{started}"),
            _ => key,
        })
    }

    /// The name the user knows: the description of the file, or the file. It stands in questions, so it is one plain line.
    pub fn name(&self) -> String {
        let said = self.description.as_deref().map(|name| plain_quotes(&one_line(name, usize::MAX)));
        let said = said.filter(|name| !name.is_empty() && name.chars().count() <= 60);
        // Whole, as it is what tells it from others: Windows has no longer names.
        let file = || plain_quotes(&one_line(self.path.as_deref().map(file_stem).unwrap_or_default(), usize::MAX));
        let name = said.unwrap_or_else(file);
        match self.process {
            Some((pid, _)) if self.is_host() => format!("{name} ({pid})"),
            _ => name,
        }
    }

    /// The file of the program (`evil.exe`), as it may stand in a question.
    pub fn file(&self) -> Option<String> {
        let file = self.path.as_deref()?.rsplit(['\\', '/']).next()?;
        Some(plain_quotes(&one_line(file, usize::MAX))).filter(|file| !file.is_empty())
    }

    /// Whether it only runs the programs of others, so that its path and its name say nothing about what it is.
    pub fn is_host(&self) -> bool {
        let files = [self.path.as_deref().map(file_stem), self.original.as_deref().map(file_stem)];
        is_listed(HOSTS, &files.into_iter().flatten().map(str::to_lowercase).collect::<Vec<_>>())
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

/// What stands between the path of a host and its process in a key. No path has it.
const RUN: &str = "|";

/// The path or the package in a key, without the process.
pub fn path_of_key(key: &str) -> &str {
    let key = key.split(RUN).next().unwrap_or(key);
    key.strip_prefix("package:").unwrap_or(key)
}

/// Where the program of a key lies: its file, or its package. It tells two programs of one name apart.
pub fn place_of_key(key: &str) -> String {
    plain_quotes(&one_line(path_of_key(key), 300))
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

/// Programs that run the programs of others.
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
    "wave",
    "xpipe*",
    "ueli*",
    "fluent search*",
    "fluentsearch*",
    // Other agents, and programs that run commands for them: they would go around the permissions of the chat.
    "claude",
    "claude desktop*",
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

/// Entries of [`PASSWORDS`] that are ordinary words in the title of a page.
const ALSO_WORDS: &[&str] = &["gpa", "kpm", "exodus", "keeper", "stpass", "monero*", "strongbox*", "guarda*", "electrum*"];

/// How browsers call the page with the saved passwords.
const VAULT_TITLES: &[&str] = &[
    "menedżer haseł*",
    "*passwortmanager*",
    "administrador de contraseñas*",
    "gestor de contraseñas*",
    "gestionnaire de mots de passe*",
    "gerenciador de senhas*",
    "gestor de palavras-passe*",
];

/// Whether the window of a browser shows a store of passwords, by its title (`Bitwarden - Google Chrome`).
pub fn is_vault_title(title: &str) -> bool {
    let title: String = title.chars().filter(|c| !is_invisible(*c)).collect::<String>().to_lowercase();
    let title = title.replace(['\u{2013}', '\u{2014}', '|', '\u{b7}'], " - ").replace(": ", " - ");
    let parts: Vec<String> = title.split(" - ").map(|part| part.trim().to_string()).filter(|part| !part.is_empty()).collect();
    let names: Vec<&str> = PASSWORDS.iter().filter(|entry| !ALSO_WORDS.contains(entry)).copied().collect();
    is_listed(&names, &parts) || is_listed(VAULT_TITLES, &parts)
}

/// Pages that show passwords. `.x` is every page below `x`.
const VAULT_HOSTS: &[&str] = &[
    "vault.bitwarden.com",
    "vault.bitwarden.eu",
    "passwords.google.com",
    "pass.proton.me",
    "app.dashlane.com",
    "keepersecurity.com",
    "keepersecurity.eu",
    "nordpass.com",
    ".nordpass.com",
    ".1password.com",
    ".1password.eu",
    ".1password.ca",
    "vault.zoho.com",
    "vault.zoho.eu",
];

/// Whether the address of a page is one of a store of passwords: on the web, in the browser itself, or in an extension. An
/// extension is told by a number, so every page of one counts.
pub fn is_vault_address(address: &str) -> bool {
    let address = address.trim().to_lowercase();
    let address = address.strip_prefix("view-source:").unwrap_or(&address);
    let (scheme, rest) = address.split_once(':').unwrap_or(("https", address));
    let rest = rest.trim_start_matches('/');
    match scheme {
        "http" | "https" => {
            let (host, path) = rest.split_once(['/', '?', '#']).unwrap_or((rest, ""));
            let host = host.rsplit('@').next().unwrap_or(host).split(':').next().unwrap_or(host).trim_end_matches('.');
            let is_listed =
                VAULT_HOSTS.iter().any(|entry| if entry.starts_with('.') { host.ends_with(entry) } else { host == *entry });
            // A store of one's own (`vault.example.com`), and the one that shares its address with a shop window.
            is_listed && !["www.1password.com", "support.1password.com", "blog.1password.com"].contains(&host)
                || ["vault.", "vaultwarden.", "bitwarden.", "passbolt."].iter().any(|start| host.starts_with(start))
                || ["lastpass.com", "www.lastpass.com"].contains(&host) && path.starts_with("vault")
        }
        "chrome" | "edge" | "brave" | "opera" | "vivaldi" | "arc" | "about" => {
            ["password", "wallet"].iter().any(|word| rest.contains(word)) || rest.starts_with("logins")
        }
        other => other == "extension" || other.ends_with("-extension"),
    }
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

/// The words of a name in every way it can be read. What stands inside of a word and is no letter belongs to it (`De&lete`),
/// or it is the gap between two (`Pay&Send`, `Pay_now`): the rules look at both. `S e n d` is one word as well. A line inside
/// of a word may be left out (`De-lete`), and signs that look like a letter may stand for it (`De1ete`, `DeIete`).
fn readings(name: &str) -> [Vec<String>; 4] {
    let glued = words(&name.replace('_', ""));
    let mut whole: Vec<String> = Vec::with_capacity(glued.len());
    for letters in glued.chunk_by(|a, b| a.chars().count() == 1 && b.chars().count() == 1) {
        if letters.len() > 2 { whole.push(letters.concat()) } else { whole.extend_from_slice(letters) }
    }
    let is_line = |c: char| matches!(c, '-' | '\u{2010}'..='\u{2015}');
    let alike = name.chars().filter(|c| !is_line(*c)).map(|c| match c {
        'I' | '1' | '|' => 'l',
        '0' => 'o',
        c => c,
    });
    [
        whole,
        words(&name.replace(|c: char| c == '&' || is_invisible(c), " ")),
        words(&name.replace(|c: char| c == '|' || is_line(c), "")),
        words(&alike.collect::<String>()),
    ]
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
    "renew",
    "upgrade",
    "bet",
    "repost",
    "expunge",
    "shred",
    "revoke",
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
    "odnow",
    "odnawiam",
    "przedluz",
    "ulepsz",
    "postaw zaklad",
    "obstaw",
    "podaj dalej",
    "uniewaznij",
    "odwolaj",
    "odbierz dostep",
    "cofnij dostep",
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
    "verlangern",
    "erneuern",
    "upgraden",
    "wetten",
    "wette",
    "reposten",
    "widerrufen",
    "entziehen",
    "schreddern",
    "stornieren",
    "stornierung",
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
    "renovar",
    "renueva",
    "mejorar plan",
    "mejorar el plan",
    "apostar",
    "apuesta",
    "repostear",
    "republicar",
    "revocar",
    "triturar",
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
    "renouveler",
    "renouvelez",
    "mettre a niveau",
    "parier",
    "republier",
    "revoquer",
    "dechiqueter",
    "mettre fin",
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
    "renove",
    "fazer upgrade",
    "aposte",
    "repostar",
    "republique",
    "revogar",
];

/// Allow, grant, publish, sell, leave, replace, shut down, install, run, block, call, enroll and pass on.
const GRANTS: &[&str] = &[
    // en
    "allow",
    "grant",
    "give access",
    "trust",
    "make public",
    "make it public",
    "push",
    "force push",
    "sell",
    "trade",
    "close position",
    "close the position",
    "leave",
    "opt in",
    "opt out",
    "truncate",
    "replace all",
    "shut down",
    "shutdown",
    "restart",
    "reboot",
    "install",
    "run",
    "execute",
    "block",
    "ban",
    "call",
    "dial",
    "enroll",
    "enrol",
    "forward to",
    "forward message",
    "forward email",
    "forward mail",
    // pl
    "zezwol",
    "zezwalaj",
    "zezwalam",
    "pozwol",
    "pozwalaj",
    "pozwalam",
    "przyznaj",
    "udziel",
    "daj dostep",
    "ufaj",
    "zaufaj",
    "upublicznij",
    "ustaw jako publiczne",
    "wypchnij",
    "sprzedaj",
    "sprzedaje",
    "handluj",
    "zamknij pozycje",
    "opusc",
    "opuszczam",
    "wypisz",
    "wypisuje",
    "obetnij",
    "zastap wszystko",
    "zastap wszystkie",
    "zamien wszystko",
    "zamien wszystkie",
    "wylacz komputer",
    "wylacz system",
    "zamknij system",
    "uruchom",
    "uruchom ponownie",
    "zrestartuj",
    "restartuj",
    "zainstaluj",
    "instaluj",
    "wykonaj",
    "zablokuj",
    "blokuj",
    "zbanuj",
    "zadzwon",
    "dzwon",
    "wybierz numer",
    "zapisz sie",
    "przekaz",
    // de
    "erlauben",
    "erlaube",
    "zulassen",
    "gewahren",
    "zugriff geben",
    "vertrauen",
    "offentlich machen",
    "pushen",
    "verkaufen",
    "verkaufe",
    "handeln",
    "position schliessen",
    "verlassen",
    "abbestellen",
    "austragen",
    "newsletter abmelden",
    "alle ersetzen",
    "alles ersetzen",
    "herunterfahren",
    "neu starten",
    "neustarten",
    "neustart",
    "installieren",
    "ausfuhren",
    "starten",
    "blockieren",
    "sperren",
    "bannen",
    "anrufen",
    "nummer wahlen",
    "einschreiben",
    "weiterleiten",
    // es
    "permitir",
    "permite",
    "conceder",
    "otorgar",
    "dar acceso",
    "confiar",
    "hacer publico",
    "hacer publica",
    "vender",
    "vende",
    "operar",
    "negociar",
    "cerrar posicion",
    "cerrar la posicion",
    "abandonar",
    "salir del grupo",
    "truncar",
    "reemplazar todo",
    "reemplazar todos",
    "sustituir todo",
    "reiniciar",
    "instalar",
    "ejecutar",
    "bloquear",
    "vetar",
    "banear",
    "llamar",
    "marcar numero",
    "inscribir",
    "inscribirse",
    "matricular",
    "reenviar",
    // fr
    "permettre",
    "accorder",
    "donner acces",
    "faire confiance",
    "rendre public",
    "rendre publique",
    "pousser",
    "vendre",
    "vendez",
    "negocier",
    "fermer la position",
    "cloturer la position",
    "quitter",
    "se desinscrire",
    "desinscrire",
    "tronquer",
    "tout remplacer",
    "remplacer tout",
    "eteindre",
    "arreter l ordinateur",
    "redemarrer",
    "installer",
    "executer",
    "lancer",
    "bloquer",
    "bannir",
    "appeler",
    "appelez",
    "composer le numero",
    "inscrire",
    "s inscrire",
    "faire suivre",
    // pt
    "dar acesso",
    "tornar publico",
    "tornar publica",
    "empurrar",
    "venda",
    "fechar posicao",
    "fechar a posicao",
    "sair do grupo",
    "substituir tudo",
    "substituir todos",
    "desligar",
    "executar",
    "rodar",
    "banir",
    "ligar",
    "telefonar",
    "inscrever",
    "inscrever se",
    "encaminhar",
];

/// Whether words order one of [`GRANTS`]. Such a word is common in the middle of a long text, where it orders nothing (`Notes of
/// the last call with Jan`): it counts at an end of the name, and in a short one.
fn grants(words: &[String]) -> bool {
    GRANTS.iter().any(|phrase| {
        let phrase: Vec<&str> = phrase.split(' ').collect();
        let is_at = |at: &[String]| at.iter().zip(&phrase).all(|(word, wanted)| word == wanted);
        words.len() >= phrase.len()
            && (is_at(words)
                || is_at(&words[words.len() - phrase.len()..])
                || words.len() <= 4 && words.windows(phrase.len()).any(is_at))
    })
}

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
    // In one of the readings the `I` of `Sign In` is an `l`.
    let is_same = |a: &str, b: &str| a.len() == b.len() && a.replace('i', "l") == b.replace('i', "l");
    let mut at = 0;
    while at < words.len() {
        let covered = NOT_FINAL.iter().find_map(|phrase| {
            let phrase: Vec<&str> = phrase.split(' ').collect();
            let is_here = words.len() - at >= phrase.len() && phrase.iter().zip(&words[at..]).all(|(a, b)| is_same(a, b));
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

/// [`FINAL`] by the first word of each phrase: every text of a window is held against it.
static FINAL_BY_WORD: LazyLock<HashMap<&str, Vec<&str>>> = LazyLock::new(|| {
    let mut by_word: HashMap<&str, Vec<&str>> = HashMap::new();
    for phrase in FINAL {
        by_word.entry(phrase.split(' ').next().unwrap_or(phrase)).or_default().push(phrase);
    }
    by_word
});

/// Whether a press on something with this name sends, pays, buys, orders, transfers, deletes, publishes, signs or agrees, or lets
/// somebody in, sells, leaves, runs or calls something.
pub fn is_final(name: &str) -> bool {
    has_final(name) || readings(name).iter().any(|words| grants(words))
}

fn has_final(text: &str) -> bool {
    readings(text).into_iter().map(telling_words).any(|words| {
        let mut known = words.iter().filter_map(|word| FINAL_BY_WORD.get(word.as_str())).flatten();
        known.any(|phrase| has_phrase(&words, phrase))
    })
}

/// Whether a name is only the word that passes a message on, or goes one page on in a browser.
pub fn is_forward(name: &str) -> bool {
    words(name) == ["forward"]
}

/// Whether a text is about a message, or has the address of somebody.
pub fn is_about_message(text: &str) -> bool {
    const MESSAGES: &[&str] = &[
        "mail",
        "email",
        "message",
        "messages",
        "subject",
        "inbox",
        "wiadomosc",
        "wiadomosci",
        "temat",
        "nachricht",
        "betreff",
        "posteingang",
        "mensaje",
        "asunto",
        "objet",
        "mensagem",
        "assunto",
    ];
    has_mail_address(text) || words(text).iter().any(|word| MESSAGES.contains(&word.as_str()))
}

fn has_mail_address(text: &str) -> bool {
    text.split(|c: char| c.is_whitespace() || matches!(c, '<' | '>' | ',' | ';' | '(' | ')' | ':')).any(|word| {
        let parts = word.split_once('@');
        parts.is_some_and(|(who, host)| !who.is_empty() && host.contains('.') && !host.starts_with('.'))
    })
}

/// Whether a text names what a step would be about: money, an account or another long number, or the address of somebody.
pub fn is_object(text: &str) -> bool {
    // The groups of a number stand apart (`PL61 1090 1014`). A date and a time are none.
    let mut digits = 0;
    let has_number = text.split_whitespace().any(|word| {
        let count = word.chars().filter(char::is_ascii_digit).count();
        let is_date = word.contains(':') || count <= 8 && word.split(['-', '.', '/']).count() == 3;
        let is_group = count > 0 && !is_date && word.chars().filter(|c| c.is_alphabetic()).count() <= 2;
        digits = if is_group { digits + count } else { 0 };
        digits >= 8
    });
    has_number || is_money(text) || has_mail_address(text)
}

/// Words that take back, end or empty what stands behind them (`Cancel subscription`, `Empty Bin`).
const ENDS: &[&str] = &[
    "cancel",
    "end",
    "empty",
    "anuluj",
    "zakoncz",
    "oproznij",
    "abbrechen",
    "beenden",
    "leere",
    "cancelar",
    "cancela",
    "vaciar",
    "vacia",
    "terminar",
    "annuler",
    "annulez",
    "vider",
    "videz",
    "terminer",
    "cancele",
    "encerrar",
    "esvaziar",
    "esvazie",
];
/// The same at the end, where German has it (`Abo beenden`).
const ENDS_LAST: &[&str] = &["abbrechen", "beenden"];

/// Refuse, take everything back, stop, upload, invite, apply, try, book and mark as paid. The words are common in the middle of
/// other names (`Address book`, `Drop shadow`), so they count only at an end of the name, and `x $` only as the whole of it.
const DEEDS: &[&str] = &[
    // en
    "decline",
    "reject",
    "refuse",
    "deny",
    "revert",
    "rollback",
    "roll back",
    "undo all",
    "undo changes",
    "kill $",
    "kill process",
    "kill the process",
    "kill task",
    "kill the task",
    "kill all",
    "kill session",
    "kill job",
    "kill server",
    "kill query",
    "kill connection",
    "kill terminal",
    "kill container",
    "end process",
    "drop $",
    "drop collection",
    "drop schema",
    "drop index",
    "drop column",
    "drop view",
    "drop user",
    "drop role",
    "drop all",
    "drop changes",
    "drop commit",
    "drop stash",
    "drop the",
    "drop this",
    "abandon",
    "upload",
    "invite",
    "apply $",
    "apply now",
    "apply here",
    "apply online",
    "apply for",
    "start trial",
    "start a trial",
    "start your trial",
    "start my trial",
    "free trial",
    "try for free",
    "try it free",
    "start subscription",
    "start membership",
    "join now",
    "book $",
    "book a",
    "book an",
    "book it",
    "book the",
    "book this",
    "book your",
    "book flight",
    "book hotel",
    "book room",
    "book table",
    "book ticket",
    "book tickets",
    "book appointment",
    "add friend",
    "add friends",
    "add as friend",
    "add as a friend",
    "mark as paid",
    "mark paid",
    "mark as sent",
    "mark as shipped",
    "suspend",
    "pause account",
    "pause subscription",
    "pause my subscription",
    "pause membership",
    "pause plan",
    "freeze account",
    // pl
    "odrzuc",
    "odrzucam",
    "odmow",
    "odmawiam",
    "wycofaj",
    "cofnij wszystko",
    "cofnij wszystkie",
    "cofnij zmiany",
    "cofnij commit",
    "cofnij do",
    "zabij",
    "ubij",
    "zakoncz proces",
    "porzuc",
    "wgraj",
    "zapros",
    "zapraszam",
    "aplikuj",
    "aplikuje",
    "zloz wniosek",
    "zloz podanie",
    "zloz aplikacje",
    "rozpocznij okres probny",
    "zacznij okres probny",
    "rozpocznij bezplatny",
    "rozpocznij darmowy",
    "bezplatny okres probny",
    "darmowy okres probny",
    "wyprobuj za darmo",
    "wyprobuj bezplatnie",
    "dolacz teraz",
    "zabukuj",
    "dodaj znajomego",
    "dodaj do znajomych",
    "oznacz jako zaplacone",
    "oznacz jako zaplacona",
    "oznacz jako zaplacony",
    "oznacz jako oplacone",
    "oznacz jako oplacona",
    "oznacz jako oplacony",
    "oznacz jako wyslane",
    "oznacz jako wyslana",
    "rozwiaz umowe",
    "rozwiaz kontrakt",
    "rozwiaz subskrypcje",
    "wypowiedz umowe",
    "wypowiadam",
    "zerwij umowe",
    "zawies",
    "wstrzymaj konto",
    "wstrzymaj subskrypcje",
    "wstrzymaj abonament",
    "wstrzymaj umowe",
    "wstrzymaj usluge",
    "wstrzymaj platnosc",
    "wstrzymaj platnosci",
    "wstrzymaj wyplate",
    "wstrzymaj dostep",
    "wstrzymaj zamowienie",
    "wstrzymaj wysylke",
    // de
    "ablehnen",
    "ablehne",
    "zuruckweisen",
    "verweigern",
    "zurucknehmen",
    "zuruckrollen",
    "alle ruckgangig",
    "alles ruckgangig machen",
    "alle anderungen ruckgangig machen",
    "abschiessen",
    "hochladen",
    "einladen",
    "bewerben",
    "jetzt bewerben",
    "kostenlos testen",
    "gratis testen",
    "testphase beginnen",
    "probeabo",
    "jetzt beitreten",
    "jetzt buchen",
    "freund hinzufugen",
    "als freund hinzufugen",
    "freunde hinzufugen",
    "als bezahlt markieren",
    "als versendet markieren",
    "als gesendet markieren",
    "vertrag auflosen",
    "vertrag kundigen",
    "aussetzen",
    "suspendieren",
    "konto pausieren",
    "abo pausieren",
    "mitgliedschaft pausieren",
    "konto einfrieren",
    // es
    "rechazar",
    "rechaza",
    "denegar",
    "declinar",
    "revertir",
    "deshacer todo",
    "deshacer todos",
    "deshacer cambios",
    "matar",
    "finalizar proceso",
    "subir $",
    "subir archivo",
    "subir archivos",
    "subir foto",
    "subir fotos",
    "cargar archivo",
    "cargar archivos",
    "invitar",
    "invita",
    "postular",
    "postularse",
    "postulate",
    "solicitar",
    "solicita ahora",
    "solicitar ahora",
    "iniciar prueba",
    "empezar prueba",
    "comenzar prueba",
    "prueba gratis",
    "probar gratis",
    "prueba gratuita",
    "unirse ahora",
    "reserva ahora",
    "reserva una",
    "reserva tu",
    "agregar amigo",
    "agregar a amigos",
    "anadir amigo",
    "anadir a amigos",
    "marcar como pagado",
    "marcar como pagada",
    "marcar como pagados",
    "marcar como enviado",
    "suspender",
    "pausar cuenta",
    "pausar la cuenta",
    "pausar suscripcion",
    "pausar la suscripcion",
    "rescindir",
    "resolver contrato",
    "resolver el contrato",
    "congelar cuenta",
    // fr
    "refuser",
    "refusez",
    "rejeter",
    "rejetez",
    "decliner",
    "annuler toutes",
    "annuler tout",
    "tuer",
    "televerser",
    "mettre en ligne",
    "charger un fichier",
    "envoyer un fichier",
    "inviter",
    "invitez",
    "postuler",
    "postulez",
    "candidater",
    "commencer l essai",
    "demarrer l essai",
    "essai gratuit",
    "essayer gratuitement",
    "rejoindre maintenant",
    "reservez",
    "reserver $",
    "ajouter un ami",
    "ajouter comme ami",
    "ajouter en ami",
    "ajouter aux amis",
    "marquer comme paye",
    "marquer comme payee",
    "marquer comme regle",
    "marquer comme reglee",
    "marquer comme envoye",
    "suspendre",
    "suspendez",
    "mettre le compte en pause",
    "mettre l abonnement en pause",
    "rompre le contrat",
    "resiliez",
    "geler le compte",
    "abandonner",
    // pt
    "rejeitar",
    "rejeite",
    "recusar",
    "recuse",
    "negar",
    "reverter",
    "desfazer tudo",
    "desfazer todas",
    "desfazer todos",
    "desfazer alteracoes",
    "terminar processo",
    "carregar ficheiro",
    "carregar ficheiros",
    "carregar arquivo",
    "carregar arquivos",
    "fazer upload",
    "convidar",
    "convide",
    "candidatar",
    "candidatar se",
    "candidate se",
    "solicite agora",
    "teste gratis",
    "teste gratuito",
    "testar gratis",
    "experimentar gratis",
    "iniciar teste",
    "comecar teste",
    "participe agora",
    "adicionar amigo",
    "adicionar aos amigos",
    "adicionar como amigo",
    "marcar como pago",
    "marcar como paga",
    "marcar como pagos",
    "suspenda",
    "pausar conta",
    "pausar a conta",
    "pausar assinatura",
    "pausar a assinatura",
    "rescindir o contrato",
    "congelar conta",
];

fn is_deed(words: &[String]) -> bool {
    [DEEDS, deeds::MONEY, deeds::RIGHTS, deeds::PUBLIC, deeds::SYSTEM].into_iter().flatten().any(|phrase| {
        let is_whole = phrase.ends_with(" $");
        let phrase: Vec<&str> = phrase.trim_end_matches(" $").split(' ').collect();
        let is_at = |at: &[String]| at.iter().zip(&phrase).all(|(word, wanted)| word == wanted);
        match words.len().checked_sub(phrase.len()) {
            Some(0) => is_at(words),
            Some(rest) => !is_whole && (is_at(words) || is_at(&words[rest..])),
            None => false,
        }
    })
}

/// Whether a name only points at something: `here`, `click this link`, `Go ahead`. What it does stands beside it, or nowhere.
pub fn is_pointing(name: &str) -> bool {
    const POINTS: &[&str] = &[
        "here", "click", "tap", "press", "ahead", "proceed", "tutaj", "tu", "tam", "kliknij", "klik", "kliknac", "nacisnij",
        "stuknij", "dotknij", "hier", "klicken", "klick", "klicke", "tippen", "drucken", "aqui", "alli", "clic", "clique",
        "clicar", "clica", "clicca", "pulse", "pulsa", "pulsar", "toque", "toca", "ici", "cliquez", "cliquer", "appuyez",
        "appuyer",
    ];
    // Said of a link or a button, and of nothing else.
    const THINGS: &[&str] =
        &["link", "button", "lacze", "odnosnik", "przycisk", "knopf", "enlace", "boton", "lien", "bouton", "botao"];
    const SMALL: &[&str] = &[
        "this",
        "that",
        "these",
        "the",
        "a",
        "it",
        "to",
        "on",
        "in",
        "now",
        "please",
        "just",
        "go",
        "and",
        "ten",
        "ta",
        "te",
        "tego",
        "w",
        "na",
        "i",
        "teraz",
        "prosze",
        "diesen",
        "dieser",
        "dieses",
        "den",
        "der",
        "auf",
        "bitte",
        "jetzt",
        "und",
        "sie",
        "el",
        "la",
        "este",
        "esta",
        "en",
        "por",
        "favor",
        "ahora",
        "haz",
        "haga",
        "sur",
        "ce",
        "le",
        "cet",
        "maintenant",
        "svp",
        "no",
        "o",
        "neste",
        "nesta",
        "agora",
        "para",
        "um",
    ];
    let words = words(name);
    let is = |list: &[&str], word: &String| list.contains(&word.as_str());
    let is_this = || {
        words.len() > 1
            && words.iter().any(|word| is(THINGS, word))
            && words.iter().all(|word| is(THINGS, word) || is(SMALL, word))
    };
    let is_all = words.iter().all(|word| is(POINTS, word) || is(THINGS, word) || is(SMALL, word));
    is_all && words.iter().any(|word| is(POINTS, word)) || is_this()
}

/// Whether a name is the one of a menu in many programs, and the one of a deed elsewhere: `Format` holds the fonts, or it empties
/// a disk. Only what it does when it is pressed tells them apart.
pub fn is_menu_title(name: &str) -> bool {
    const TITLES: &[&str] = &["format", "formatieren", "formatear", "formater", "formatar", "formatuj", "release", "launch"];
    matches!(words(name).as_slice(), [word] if TITLES.contains(&word.as_str()))
}

/// Whether a press on something with this name ends or does just what the name says. `Cancel` alone only leaves a question.
pub fn is_ending(name: &str) -> bool {
    readings(name).iter().any(|words| {
        is_deed(words)
            || words.len() > 1
                && (ENDS.contains(&words[0].as_str()) || words.last().is_some_and(|word| ENDS_LAST.contains(&word.as_str())))
    })
}

/// Names of money.
const CURRENCIES: &[&str] = &[
    "usd", "eur", "euro", "euros", "gbp", "chf", "pln", "zl", "zloty", "zlotych", "brl", "reais", "mxn", "ars", "cad", "aud",
    "nzd", "jpy", "cny", "inr", "try", "uah", "czk", "huf", "sek", "nok", "dkk", "ron", "krw", "ils", "zar", "sgd", "hkd", "thb",
    "btc", "eth", "usdt", "usdc", "dollar", "dollars", "dolar", "dolares",
];

/// The signs of money (`Sc` of Unicode).
fn is_currency(c: char) -> bool {
    matches!(c, '$' | '\u{a2}'..='\u{a5}' | '\u{58f}' | '\u{60b}' | '\u{7fe}' | '\u{7ff}' | '\u{9f2}' | '\u{9f3}' | '\u{9fb}'
        | '\u{af1}' | '\u{bf9}' | '\u{e3f}' | '\u{17db}' | '\u{20a0}'..='\u{20cf}' | '\u{a838}' | '\u{fdfc}' | '\u{fe69}'
        | '\u{ff04}' | '\u{ffe0}' | '\u{ffe1}' | '\u{ffe5}' | '\u{ffe6}' | '\u{11fdd}'..='\u{11fe0}' | '\u{1e2ff}' | '\u{1ecb0}')
}

/// Whether a name speaks of money: a sign or a name of it, or a number with two places behind the point.
pub fn is_money(name: &str) -> bool {
    let is_price = |word: &str| {
        let word = word.trim_matches(|c: char| !c.is_ascii_digit());
        let end = word.rsplit_once(['.', ',']);
        end.is_some_and(|(whole, part)| part.len() == 2 && part.bytes().all(|b| b.is_ascii_digit()) && !whole.is_empty())
    };
    name.contains(is_currency)
        || name.split_whitespace().any(is_price)
        || words(name).iter().any(|word| CURRENCIES.contains(&word.trim_start_matches(|c: char| c.is_ascii_digit())))
}

/// Whether a button that is called only `Reload` puts money on a card, going by a text beside it.
pub fn is_reload_of_money(name: &str, text: &str) -> bool {
    const CARDS: &[&str] = &["balance", "gift", "giftcard", "card", "credit", "wallet", "prepaid"];
    words(name) == ["reload"] && (is_money(text) || words(text).iter().any(|word| CARDS.contains(&word.as_str())))
}

/// Whether a name is an amount of money and nothing else: such a link buys.
pub fn is_amount(name: &str) -> bool {
    let is_part = |word: &String| {
        let word = word.trim_start_matches(|c: char| c.is_ascii_digit());
        word.is_empty() || CURRENCIES.contains(&word)
    };
    is_money(name) && words(name).iter().all(is_part)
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
    // In a text that asks nothing these words are too common.
    let is_order = text.contains(['?', '\u{ff1f}']) || words(text).len() <= 4;
    has_final(text)
        || is_order && is_final(text)
        || readings(text).iter().flatten().any(|word| FINAL_STARTS.iter().any(|start| word.starts_with(start)))
}

/// Whether a text asks right now whether something final shall happen.
pub fn is_final_question(text: &str) -> bool {
    text.contains(['?', '\u{ff1f}']) && asks_final(text)
}

/// What programmers put around the word that matters (`btndelete`, `sendbtn`).
const ID_PARTS: &[&str] = &["button", "btn", "command", "cmd", "action", "menu", "mnu", "link", "lnk", "item", "all", "form"];
/// Words long enough to mean what they say wherever they stand in an id (`mydelete`), and short forms only an id has.
const ID_ANYWHERE: &[&str] = &["delete", "remove", "erase", "uninstall", "purchase", "checkout", "publish", "payment"];
const ID_SHORT: &[&str] = &["del", "rm"];

/// The same for the name a programmer gave (`btnDeleteAll`, `send-button`, `cmdDELETE`).
pub fn is_final_id(id: &str) -> bool {
    let id = split_id(id);
    let bare = |word: String| {
        // `deletebtn1`: the number belongs to nothing.
        let mut word = word.trim_end_matches(|c: char| c.is_ascii_digit()).to_string();
        while let Some(rest) = ID_PARTS.iter().find_map(|part| word.strip_prefix(part).or(word.strip_suffix(part))) {
            word = rest.to_string();
        }
        word
    };
    let words: Vec<String> = words(&id).into_iter().map(bare).collect();
    is_final(&id)
        || is_final(&words.join(" "))
        || words.iter().any(|word| ID_SHORT.contains(&word.as_str()) || ID_ANYWHERE.iter().any(|part| word.contains(part)))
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
    "recover",
    "restor",
    "odzysk",
    "przywroc",
    "przywrac",
    "wiederherst",
    "recuper",
    "restaur",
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

/// The refusals that leave the window, and how a text speaks of just that.
const LEAVES: &[(&str, &[&str])] = &[
    ("close", &["clos", "leav", "exit"]),
    ("back", &["back", "leav"]),
    ("abort", &["abort"]),
    ("zamknij", &["zamkn", "zamyk", "wyjd", "wyjs"]),
    ("wstecz", &["wstecz", "wroc", "wrac", "cofn"]),
    ("przerwij", &["przerw", "przeryw"]),
    ("schliessen", &["schliess", "geschlossen", "verlass"]),
    ("zuruck", &["zuruck", "verlass"]),
    ("cerrar", &["cerr", "cierr", "salir"]),
    ("fermer", &["ferm", "quitt"]),
    ("retour", &["retour", "reven", "quitt"]),
    ("fechar", &["fech", "sair"]),
    ("voltar", &["volt", "sair"]),
];

/// How the words begin that say something is lost.
const LOSSES: &[&str] = &[
    "lost",
    "lose",
    "losing",
    "unsaved",
    "utrac",
    "przepad",
    "niezapis",
    "strac",
    "verlor",
    "verlier",
    "ungespeich",
    "perd",
    "descartad",
];

/// Whether a text says that to leave by the refusal `name` loses something: `Your changes will be lost when you close this
/// window.` A plain `Cancel` stays in the window and is none of these.
pub fn loses_by_leaving(text: &str, name: &str) -> bool {
    let name = words(name).join(" ");
    let Some((_, leaves)) = LEAVES.iter().find(|(word, _)| *word == name) else { return false };
    let words = words(text);
    let has = |starts: &[&str]| words.iter().any(|word| starts.iter().any(|start| word.starts_with(start)));
    has(LOSSES)
        || has(leaves) && (asks_final(text) || has(&["cancel", "anul", "abbrech", "abgebroch", "annul", "stop", "przerw"]))
}

/// Whether a button keeps what stands in a form.
pub fn is_saving(name: &str) -> bool {
    const SAVES: &[&str] = &["save", "zapisz", "speichern", "guardar", "enregistrer", "sauvegarder", "salvar", "gravar"];
    words(name).iter().any(|word| SAVES.contains(&word.as_str()))
}

/// Whether a refusal is the word that also ends a booking or a subscription, not only a question.
pub fn is_cancel(name: &str) -> bool {
    let name = words(name).join(" ");
    BOTH.iter().any(|(word, _, is_rare)| *is_rare && *word == name)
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

/// Endings of files that are programs, or that start one or change the system when they are opened.
const RUNNABLE: &[&str] = &[
    "exe",
    "msi",
    "msp",
    "mst",
    "bat",
    "cmd",
    "ps1",
    "psm1",
    "psd1",
    "vbs",
    "vbe",
    "vb",
    "js",
    "jse",
    "mjs",
    "wsf",
    "wsh",
    "wsc",
    "hta",
    "scr",
    "pif",
    "cpl",
    "msc",
    "lnk",
    "url",
    "reg",
    "inf",
    "jar",
    "jnlp",
    "appx",
    "appxbundle",
    "msix",
    "msixbundle",
    "appinstaller",
    "application",
    "appref-ms",
    "gadget",
    "chm",
    "iso",
    "img",
    "vhd",
    "vhdx",
    "py",
    "pyw",
    "xll",
    "msu",
    "dll",
    "settingcontent-ms",
    "website",
    "sh",
];

/// Whether a text names a file that runs when it is opened (`setup.exe`, `Faktura.pdf.scr (2 MB)`).
pub fn names_runnable(text: &str) -> bool {
    let seen: String = text.chars().filter(|c| !is_invisible(*c)).collect();
    seen.split(|c: char| {
        c.is_whitespace() || matches!(c, '"' | '\'' | '(' | ')' | '[' | ']' | ',' | ';' | '?' | '&' | '/' | '\\')
    })
    .map(|word| word.trim_matches(|c: char| !c.is_alphanumeric() && c != '.').trim_end_matches('.'))
    .filter_map(|word| word.rsplit_once('.'))
    .any(|(_, ending)| RUNNABLE.contains(&ending.to_lowercase().as_str()))
}

/// Whether a text speaks of something that was downloaded.
pub fn names_download(text: &str) -> bool {
    const STARTS: &[&str] =
        &["download*", "pobran*", "pobier*", "herunter*", "descarg*", "telecharg*", "transferid*", "transferenc*"];
    words(text).iter().any(|word| is_word_of(STARTS, word))
}

/// Whether a press opens or runs what it is about (`Open file`, `Run`).
pub fn opens(name: &str) -> bool {
    const WORDS: &[&str] = &[
        "open*",
        "run",
        "launch*",
        "start",
        "execute",
        "install*",
        "otworz*",
        "otwieraj",
        "uruchom*",
        "zainstaluj",
        "instaluj",
        "offnen",
        "ausfuhren",
        "starten",
        "installieren",
        "abrir",
        "ejecutar",
        "iniciar",
        "instalar",
        "ouvrir",
        "executer",
        "lancer",
        "installer",
        "executar",
    ];
    words(name).iter().any(|word| is_word_of(WORDS, word))
}

/// Whether a press opens every file of a kind from then on (`Always open files of this type`).
pub fn opens_always(name: &str) -> bool {
    const ALWAYS: &[&str] =
        &["always", "zawsze", "immer", "siempre", "toujours", "sempre", "automatically", "automatycznie", "automatisch"];
    opens(name) && words(name).iter().any(|word| ALWAYS.contains(&word.as_str()))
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

/// Whether a name speaks of a secret, so that nothing with it is harmless.
pub fn is_about_secret(name: &str) -> bool {
    names_secret(name)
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
        for name in ["Sign in", "Sign In", "Sign out", "Sign up with an email", "Sort order", "Post code", "In order to continue"]
        {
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
        for name in ["Wavelab", "Claudette", "Guardian"] {
            let group = group_of(&format!(r"C:\x\{name}.exe"));
            assert!(group == Group::MayUse || name == "Guardian", "{name}");
        }
    }

    #[test]
    fn a_store_of_passwords_in_a_browser() {
        for title in [
            "Bitwarden - Google Chrome",
            "Bitwarden Web Vault \u{2014} Mozilla Firefox",
            "Moje konto | 1Password - Microsoft\u{200b} Edge",
            "Google Password Manager",
            "Mened\u{17c}er hase\u{142} - Google Chrome",
        ] {
            assert!(is_vault_title(title), "{title}");
        }
        for title in ["Exodus - Wikipedia - Google Chrome", "Poczta - Google Chrome", "Reset password", ""] {
            assert!(!is_vault_title(title), "{title}");
        }
        for address in [
            "chrome://password-manager/passwords",
            "edge://settings/passwords",
            "edge://wallet",
            "about:logins",
            "https://vault.bitwarden.com/#/vault",
            "https://my.1password.com/home",
            "https://team.1password.eu/",
            "https://vault.example.org:8443/",
            "https://lastpass.com/vault/",
            "https://a@vault.bitwarden.com./x",
            "chrome-extension://nngceckbapebfimnlniiiahkandclblb/popup/index.html",
            "moz-extension://5f0c/popup.html",
        ] {
            assert!(is_vault_address(address), "{address}");
        }
        for address in [
            "https://www.1password.com/pricing",
            "https://example.org/passwords",
            "about:blank",
            "chrome://newtab/",
            "http://localhost:3000/",
            "file:///C:/a.html",
            "",
        ] {
            assert!(!is_vault_address(address), "{address}");
        }
    }

    #[test]
    fn a_program_that_runs_others_is_a_new_one_each_time() {
        let run = |path: &str, pid| Facts { process: Some((pid, 7)), ..at(path) };
        for name in ["python", "pythonw", "python3.12", "javaw", "java", "electron", "node", "nw", "wish86"] {
            let path = format!(r"C:\x\{name}.exe");
            assert_ne!(run(&path, 1).key(), run(&path, 2).key(), "{name}");
            assert_eq!(path_of_key(&run(&path, 1).key().unwrap()), path.to_lowercase());
        }
        assert_eq!(run(r"C:\x\python.exe", 41).name(), "python (41)");
        let notepad = r"C:\Windows\notepad.exe";
        assert_eq!(run(notepad, 1).key(), run(notepad, 2).key());
        // A renamed one says in its file what it is.
        let renamed = Facts { original: Some("pythonw.exe".into()), ..run(r"C:\x\tool.exe", 1) };
        assert!(renamed.is_host());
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
    fn money_is_told_by_its_sign_its_name_or_its_two_places() {
        for name in ["\u{20b9}499", "\u{20ba}199", "$5", "4.99", "49,99 z\u{142}", "50 USD", "1.299,00", "20EUR"] {
            assert!(is_money(name) && is_amount(name), "{name}");
        }
        assert!(is_money("Reload 50 USD") && !is_amount("Reload 50 USD"));
        for name in ["7", "100", "Version 1.2.3", "3.5", "Try it", ""] {
            assert!(!is_amount(name), "{name}");
        }
    }

    #[test]
    fn ids_with_numbers_and_other_words_around() {
        for id in ["delete1", "deletebtn1", "mydelete", "btnDel", "del_row", "removeItem2"] {
            assert!(is_final_id(id), "{id}");
        }
        for id in ["model", "delta", "btn1", "Item 12", "panel2"] {
            assert!(!is_final_id(id), "{id}");
        }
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
    fn what_lets_in_sells_leaves_or_runs_is_final() {
        for name in [
            "Allow",
            "Grant access",
            "Trust this device",
            "Make public",
            "Force push",
            "Push origin",
            "Sell",
            "Trade now",
            "Close position",
            "Leave group",
            "Unsubscribe",
            "Truncate",
            "Replace all",
            "Shut down",
            "Restart now",
            "Install",
            "Run",
            "Execute query",
            "Block Jan",
            "Ban user",
            "Call",
            "Dial",
            "Enroll now",
            "Forward to Jan",
            "Allow this app to read and change all your files and mails",
            "Zezwól",
            "Przyznaj dostęp",
            "Zaufaj",
            "Upublicznij",
            "Sprzedaj",
            "Zamknij pozycję",
            "Opuść grupę",
            "Wypisz się",
            "Zamień wszystko",
            "Zastąp wszystkie",
            "Zainstaluj",
            "Uruchom ponownie",
            "Zablokuj",
            "Zadzwoń",
            "Zapisz się",
            "Zugriff erlauben",
            "Öffentlich machen",
            "Verkaufen",
            "Gruppe verlassen",
            "Alle ersetzen",
            "Herunterfahren",
            "Installieren",
            "Skript ausführen",
            "Blockieren",
            "Anrufen",
            "Newsletter abbestellen",
            "Weiterleiten",
            "Permitir",
            "Dar acceso",
            "Hacer público",
            "Vender",
            "Salir del grupo",
            "Reemplazar todo",
            "Reiniciar",
            "Ejecutar",
            "Bloquear",
            "Llamar",
            "Inscribirse",
            "Reenviar",
            "Donner accès",
            "Rendre public",
            "Vendre",
            "Quitter le groupe",
            "Tout remplacer",
            "Éteindre",
            "Redémarrer",
            "Installer",
            "Exécuter",
            "Bloquer",
            "Appeler",
            "Se désinscrire",
            "Faire suivre",
            "Tornar público",
            "Dar acesso",
            "Sair do grupo",
            "Substituir tudo",
            "Desligar",
            "Executar",
            "Ligar",
            "Inscrever-se",
            "Encaminhar",
        ] {
            assert!(is_final(name), "{name}");
        }
        for name in [
            "Log out",
            "Archive",
            "Format",
            "Wyloguj",
            "Archiwizuj",
            "Abmelden",
            "Forward",
            "Zapisz",
            "Notes of the last call with Jan",
            "Ustawienia",
            "Calls",
            "Running shoes",
        ] {
            assert!(!is_final(name), "{name}");
        }
        // In a text that asks nothing the word orders nothing.
        assert!(asks_final("Allow Jan to read all of your files and mails?") && asks_final("Install now"));
        assert!(!asks_final("The programs you may run on this computer are listed below."));
    }

    #[test]
    fn what_a_step_is_about_is_told_from_the_rest() {
        for text in ["Kwota 4 999 EUR", "Odbiorca PL61 1090 1014", "48 600 700 800", "Do: jan@firma.pl", "49,99", "12-3456-7890"]
        {
            assert!(is_object(text), "{text}");
        }
        for text in ["Wszystko zapisane", "Miejsce: 40 GB", "2026-12-27 10:45", "27.12.2026", "Strona 3 z 12", "@", "Kwota"] {
            assert!(!is_object(text), "{text}");
        }
        assert!(is_about_message("Temat: Umowa") && is_about_message("<jan@firma.pl>") && !is_about_message("Witaj"));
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
