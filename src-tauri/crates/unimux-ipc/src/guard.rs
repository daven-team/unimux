//! The sender guard (port of src/main/ipcGuard.ts + safeWindow.ts isFromWindow). Every channel that changes something runs
//! only for the app's own windows: the label `main` or a registered `detached-<uuid>` whose page is loaded from the app
//! origin, and the request itself must come from that origin (the `Origin` header of the IPC request, when the transport has
//! one). Tauri capabilities already grant the mc_* commands only to those labels (an update window cannot call them at all);
//! this check is the second line and also covers windows that were closed or never registered.
//!
//! Frames: Electron's isFromWindow also refused subframes. A Tauri command cannot tell a same-origin iframe from the page
//! (both send the same Origin), so that part is not claimed here; it rests on the CSP (`frame-src` lets in the
//! `unimux-page` scheme only) and on the renderer creating no same-origin iframes. A cross-origin frame's request carries
//! its own Origin (`null` from a sandboxed one) and is refused by the request-origin rule.

use std::collections::HashSet;

use parking_lot::RwLock;

/// Who called: the webview label, the webview's top-level URL and the `Origin` header of the IPC request (None when the
/// transport has no headers, like Tauri's postMessage fallback).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Caller {
    pub label: String,
    pub url: String,
    pub request_origin: Option<String>,
}

impl Caller {
    pub fn new(label: impl Into<String>, url: impl Into<String>) -> Self {
        Self { label: label.into(), url: url.into(), request_origin: None }
    }
    pub fn with_request_origin(mut self, origin: Option<String>) -> Self {
        self.request_origin = origin;
        self
    }
    /// The origin of the webview's top-level document (`scheme://host[:port]`), empty when it has none.
    pub fn origin(&self) -> &str {
        origin_of(&self.url)
    }
    /// True for the main window.
    pub fn is_main(&self) -> bool {
        self.label == "main"
    }
}

/// `scheme://host[:port]` of a URL ("" for anything without `://`).
pub fn origin_of(url: &str) -> &str {
    let Some(scheme_end) = url.find("://") else { return "" };
    let rest = &url[scheme_end + 3..];
    let end = rest.find(['/', '?', '#']).map(|i| scheme_end + 3 + i).unwrap_or(url.len());
    &url[..end]
}

/// What a caller asks for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Target<'a> {
    /// A channel of the contract.
    Command(&'a str),
    /// One of the binary ports (`ports::PORT_KINDS`).
    Port(&'a str),
}

/// Decides whether a caller may run a guarded command or use a port.
pub trait Guard: Send + Sync {
    fn allowed(&self, caller: &Caller, target: Target<'_>) -> bool;
}

/// Labels of the windows on the desktop. None of them is an app window: each may use only what [`DESK_CHAT_COMMANDS`] says.
pub const DESK_PREFIX: &str = "desk-";
/// The small chat, an ordinary window with a page of its own.
pub const DESK_CHAT: &str = "desk-chat";
/// The page of the small chat, under one of the app origins.
pub const DESK_CHAT_PAGE: &str = "/desk/desk-chat.html";

/// Everything the small chat may call: one conversation with an agent, dictation into it, its own window, and handing over to
/// the main one. A copied text and a link that the user said yes to go out like in the other windows, and an error of the page
/// into the log. Not here, so refused: the permission level and the model of a chat, the trusted folders, the channels, stopping
/// everything, the project's files, the state of the app and its settings.
pub const DESK_CHAT_COMMANDS: &[&str] = &[
    "chat:start",
    "chat:send",
    "chat:queue",
    "chat:queue:hold",
    "chat:sendQueued",
    "chat:interrupt",
    "chat:goOn",
    "chat:respond",
    "chat:question:answer",
    "chat:resumeAtReset",
    "chat:cancelResume",
    "chat:list",
    "chat:read",
    "chat:models",
    "chat:limits",
    "chat:markRead",
    "chat:visible",
    "chat:draftThreads",
    "chat:compact",
    "chat:link:resolve",
    "chat:media:add",
    "chat:media:addPath",
    "chat:media:remove",
    "chat:media:read",
    "chat:media:open",
    "chat:media:reveal",
    "chat:media:saveAs",
    "chat:media:removed",
    "dialog:openFile",
    "dialog:openFiles",
    "screen:take",
    "voice:status",
    "voice:prepare",
    "voice:cancelFetch",
    "voice:open",
    "voice:feed",
    "voice:hear",
    "voice:forget",
    "voice:close",
    "voice:openMicrophoneSettings",
    "clipboard:write",
    "shell:openExternal",
    "app:reportError",
    "desk:chatState",
    "desk:chatTarget",
    "desk:chatSays",
    "desk:closeChat",
    "desk:pinAgent",
    "desk:openInMain",
    "desk:openAttention",
    "window:isShown",
];

/// The ports of the small chat.
pub const DESK_CHAT_PORTS: &[&str] = &["chat"];

/// Labels of the windows that lie over the displays while the user marks a part of the screen: `screen-0`, `screen-1`...
pub const SCREEN_PREFIX: &str = "screen-";
/// Their page, under one of the app origins.
pub const SCREEN_PAGE: &str = "/desk/screen.html";
/// What only that page may call, and beside [`SCREEN_ERROR`] all it may call.
pub const SCREEN_COMMANDS: &[&str] = &["screen:image", "screen:ready", "screen:done", "screen:cancel"];
const SCREEN_ERROR: &str = "app:reportError";

/// Whether a channel that begins with `screen:` or the page over a display is asked for by the right window. `None`: neither.
fn screen_allowed(caller: &Caller, target: Target<'_>) -> Option<bool> {
    let Target::Command(name) = target else { return caller.label.starts_with(SCREEN_PREFIX).then_some(false) };
    let is_own = SCREEN_COMMANDS.contains(&name);
    if let Some(number) = caller.label.strip_prefix(SCREEN_PREFIX) {
        let is_number = !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit());
        return Some(is_number && is_at(caller, SCREEN_PAGE) && (is_own || name == SCREEN_ERROR));
    }
    // A picture of the screen begins in the main window or the small chat (whose list has it).
    (is_own || (name == "screen:take" && caller.label != "main" && caller.label != DESK_CHAT)).then_some(false)
}

/// The browser beside a chat is in the main window alone: nobody else moves it, reads what is in it or takes it from an agent.
const BROWSER_COMMANDS: &str = "browser:";

/// Whether the caller shows the page `path` of the app.
fn is_at(caller: &Caller, path: &str) -> bool {
    caller.url[caller.origin().len()..].split(['?', '#']).next() == Some(path)
}

/// What a window on the desktop may ask for. The dock and the island may ask for nothing: their pages have no bridge, and
/// this is the second lock should one ever get it.
fn desk_allowed(caller: &Caller, target: Target<'_>) -> bool {
    if caller.label != DESK_CHAT || !is_at(caller, DESK_CHAT_PAGE) {
        return false;
    }
    match target {
        Target::Command(name) => DESK_CHAT_COMMANDS.contains(&name),
        Target::Port(kind) => DESK_CHAT_PORTS.contains(&kind),
    }
}

/// Read-only channels open to any window that can reach mc_invoke at all (OPEN_IPC_CHANNELS of 1.1.4, with the reason). Not
/// to the windows on the desktop or over a display: the router asks the guard for those too ([`has_own_list`]).
pub const OPEN_COMMANDS: &[(&str, &str)] = &[
    ("state:load", "reads the state in memory"),
    ("state:snapshot", "reads the state in memory"),
    ("mcp:info", "reads the MCP server status"),
    ("cell:alive", "lists running cell ids"),
    ("cli:status", "reads the cached CLI detection"),
    ("providers:list", "lists the providers with their cached status"),
    ("install:options", "lists the install methods of a CLI"),
    ("install:current", "reads the running install, if any"),
    ("sound:load", "reads the sound file saved in the settings (the path never comes from the renderer)"),
    ("fs:exists", "checks whether a path exists"),
    ("fs:pathKinds", "stats dropped paths"),
    ("fs:listProjectDirectory", "lists a project folder"),
    ("fs:listProjectDirectoryBatch", "lists project folders"),
    ("fs:listProjectDirectories", "lists project folders"),
    ("fs:searchProject", "searches project files (the running search is kept per sender)"),
    ("fs:readProjectFile", "reads a project file"),
    ("fs:statProjectFile", "size and modification time of a project file"),
    ("fs:cellFiles", "finds the files of a project that a terminal names"),
    ("sessions:list", "lists conversation files of a project"),
    ("git:isRepo", "checks whether a folder is a git repository"),
    ("git:probe", "checks whether the project is a repository"),
    ("git:worktrees", "lists the worktrees of the project"),
    ("git:status", "read-only git channel"),
    ("git:log", "read-only git channel"),
    ("git:show", "read-only git channel"),
    ("git:diff", "read-only git channel"),
    ("git:branches", "read-only git channel"),
    ("git:trust", "read-only git channel (trust info)"),
    ("update:get", "reads the update state"),
];

pub fn is_open(command: &str) -> bool {
    OPEN_COMMANDS.iter().any(|(c, _)| *c == command)
}

/// Whether a window may call only what a list of its own names: then nothing is open to it.
pub fn has_own_list(label: &str) -> bool {
    label.starts_with(DESK_PREFIX) || label.starts_with(SCREEN_PREFIX)
}

/// The production guard: `main` or a registered detached window, page and request from one of the app origins.
#[derive(Debug)]
pub struct WindowGuard {
    app_origins: Vec<String>,
    detached: RwLock<HashSet<String>>,
}

impl WindowGuard {
    /// `app_origins`: `http://tauri.localhost` (Windows), `tauri://localhost` (macOS) and the dev server in dev builds.
    pub fn new(app_origins: Vec<String>) -> Self {
        Self { app_origins, detached: RwLock::new(HashSet::new()) }
    }
    /// A detached window was created by the app (W5 calls this; its label is `detached-<uuid>`). True when the label was
    /// not registered before: a caller that undoes a failed window build must only forget a label it registered itself.
    pub fn register_detached(&self, label: &str) -> bool {
        label.starts_with("detached-") && self.detached.write().insert(label.to_string())
    }
    pub fn forget_detached(&self, label: &str) {
        self.detached.write().remove(label);
    }
}

impl Guard for WindowGuard {
    fn allowed(&self, caller: &Caller, target: Target<'_>) -> bool {
        let origin = caller.origin();
        if !self.app_origins.iter().any(|o| o.eq_ignore_ascii_case(origin)) {
            return false;
        }
        if let Some(request) = &caller.request_origin
            && !origin_of(request).eq_ignore_ascii_case(origin)
        {
            return false;
        }
        if let Some(is_allowed) = screen_allowed(caller, target) {
            return is_allowed;
        }
        if !caller.is_main() && matches!(target, Target::Command(name) if name.starts_with(BROWSER_COMMANDS)) {
            return false;
        }
        if caller.label.starts_with(DESK_PREFIX) {
            return desk_allowed(caller, target);
        }
        caller.label == "main" || self.detached.read().contains(&caller.label)
    }
}

#[cfg(test)]
mod tests {
    //! Cases of test/ipc-guard.test.ts and test/safe-window.test.ts (isFromWindow) in their 1.2.0 form.
    use super::*;

    const EDIT: Target<'static> = Target::Command("state:edit");

    fn guard() -> WindowGuard {
        WindowGuard::new(vec!["http://tauri.localhost".into(), "tauri://localhost".into()])
    }

    #[test]
    fn origin_parsing() {
        assert_eq!(origin_of("http://tauri.localhost/index.html?detached=x"), "http://tauri.localhost");
        assert_eq!(origin_of("tauri://localhost"), "tauri://localhost");
        assert_eq!(origin_of("http://localhost:5174/#a"), "http://localhost:5174");
        assert_eq!(origin_of("about:blank"), "");
    }

    #[test]
    fn the_main_window_is_allowed() {
        assert!(guard().allowed(&Caller::new("main", "http://tauri.localhost/index.html"), EDIT));
        assert!(guard().allowed(&Caller::new("main", "tauri://localhost/index.html"), EDIT));
    }

    #[test]
    fn an_unknown_label_is_refused() {
        assert!(!guard().allowed(&Caller::new("login", "http://tauri.localhost/index.html"), EDIT));
        assert!(!guard().allowed(&Caller::new("detached-1", "http://tauri.localhost/index.html"), EDIT));
    }

    #[test]
    fn the_update_gate_and_update_window_are_refused() {
        assert!(!guard().allowed(&Caller::new("update-gate", "http://tauri.localhost/update-splash/index.html"), EDIT));
        assert!(!guard().allowed(&Caller::new("update-window", "http://tauri.localhost/update-splash/index.html"), EDIT));
    }

    #[test]
    fn a_registered_detached_window_is_allowed_until_forgotten() {
        let g = guard();
        assert!(g.register_detached("detached-abc"));
        assert!(!g.register_detached("detached-abc"), "a second registration is not new");
        assert!(!g.register_detached("main-imposter"));
        assert!(g.allowed(&Caller::new("detached-abc", "http://tauri.localhost/index.html?detached=abc"), EDIT));
        assert!(!g.allowed(&Caller::new("main-imposter", "http://tauri.localhost/index.html"), EDIT));
        g.forget_detached("detached-abc");
        assert!(!g.allowed(&Caller::new("detached-abc", "http://tauri.localhost/index.html?detached=abc"), EDIT));
    }

    #[test]
    fn a_foreign_origin_is_refused() {
        assert!(!guard().allowed(&Caller::new("main", "https://example.com/"), EDIT));
        assert!(!guard().allowed(&Caller::new("main", "http://tauri.localhost.evil.com/"), EDIT));
        assert!(!guard().allowed(&Caller::new("main", ""), EDIT));
    }

    #[test]
    fn a_request_from_another_origin_is_refused() {
        let page = "http://tauri.localhost/index.html";
        assert!(guard().allowed(&Caller::new("main", page).with_request_origin(Some("http://tauri.localhost".into())), EDIT));
        assert!(guard().allowed(&Caller::new("main", page).with_request_origin(None), EDIT));
        // A cross-origin frame inside the app page (or a page that navigated away): its own Origin.
        assert!(!guard().allowed(&Caller::new("main", page).with_request_origin(Some("https://example.com".into())), EDIT));
        assert!(!guard().allowed(&Caller::new("main", page).with_request_origin(Some("null".into())), EDIT));
    }

    #[test]
    fn a_sandboxed_frame_request_is_refused() {
        // An HTML page of the Dashboard: its sandbox gives it the origin `null`.
        let g = WindowGuard::new(vec!["http://tauri.localhost".into()]);
        for origin in ["null", "http://unimux-page.localhost"] {
            let caller = Caller::new("main", "http://tauri.localhost/").with_request_origin(Some(origin.into()));
            assert!(!g.allowed(&caller, EDIT), "{origin}");
        }
    }

    #[test]
    fn open_commands_are_reads_only() {
        assert!(is_open("state:snapshot"));
        assert!(is_open("git:status"));
        assert!(!is_open("state:edit"));
        assert!(!is_open("git:commit"));
        assert!(!is_open("clipboard:writeSecret"));
        // Every open command is a channel of the contract.
        let contract = crate::Contract::embedded();
        for (c, _) in OPEN_COMMANDS {
            assert!(contract.channel(c).is_some(), "{c} is not in the contract");
        }
    }

    fn small_chat() -> Caller {
        Caller::new(DESK_CHAT, "http://tauri.localhost/desk/desk-chat.html")
            .with_request_origin(Some("http://tauri.localhost".into()))
    }

    /// Every channel of the contract and every port, as targets.
    fn everything(contract: &crate::Contract) -> Vec<Target<'_>> {
        let commands = contract.channels.keys().map(|name| Target::Command(name));
        commands.chain(crate::ports::PORT_KINDS.iter().map(|kind| Target::Port(kind))).collect()
    }

    #[test]
    fn the_small_chat_has_its_list_and_nothing_else() {
        let (g, contract) = (guard(), crate::Contract::embedded());
        let got: Vec<Target> = everything(contract).into_iter().filter(|target| g.allowed(&small_chat(), *target)).collect();
        assert_eq!(got.len(), DESK_CHAT_COMMANDS.len() + DESK_CHAT_PORTS.len(), "a name of the list is not in the contract");
        for refused in [
            "state:load",
            "fs:readProjectFile",
            "fs:pathKinds",
            "clipboard:read",
            "shell:openPath",
            "chat:setPermission",
            "chat:setAccountGroup",
            "chat:setModel",
            "chat:trust:add",
            "chat:consents:list",
            "chat:consents:remove",
            "chat:stopAll",
            "chat:diagnostics",
            "chat:media:keepDrafts",
            "behaviour:set",
            "desk:takeHandover",
            "chat:askAside",
            "voice:fetch",
            "voice:remove",
            "voice:say",
            "voice:sample",
            "screen:image",
            "browser:view",
            "browser:open",
        ] {
            assert!(contract.channel(refused).is_some(), "{refused}");
            assert!(!g.allowed(&small_chat(), Target::Command(refused)), "{refused}");
        }
        for kind in ["pty", "sftp", "db"] {
            assert!(!g.allowed(&small_chat(), Target::Port(kind)), "{kind}");
        }
        assert!(g.allowed(&small_chat(), Target::Port("chat")));
    }

    #[test]
    fn the_small_chat_is_its_own_page_and_no_other() {
        let send = Target::Command("chat:send");
        let at = |url: &str| guard().allowed(&Caller::new(DESK_CHAT, url), send);
        assert!(at("http://tauri.localhost/desk/desk-chat.html#t1"));
        assert!(!at("http://tauri.localhost/index.html"));
        assert!(!at("http://tauri.localhost/desk/desk-dock.html"));
        assert!(!at("https://example.com/desk/desk-chat.html"));
        assert!(!guard().allowed(&small_chat().with_request_origin(Some("null".into())), send));
    }

    #[test]
    fn the_dock_and_the_island_get_nothing_at_all() {
        let (g, contract) = (guard(), crate::Contract::embedded());
        for label in ["desk-dock", "desk-island", "desk-other"] {
            for page in ["desk/desk-chat.html", "desk/desk-dock.html", "index.html"] {
                let caller = Caller::new(label, format!("http://tauri.localhost/{page}"));
                assert!(!everything(contract).into_iter().any(|target| g.allowed(&caller, target)), "{label} at {page}");
            }
        }
    }

    #[test]
    fn the_main_window_and_the_detached_ones_have_everything_but_the_picture_of_the_screen_and_the_browser() {
        let (g, contract) = (guard(), crate::Contract::embedded());
        g.register_detached("detached-abc");
        let refused = |label: &str| -> Vec<Target> {
            let caller = Caller::new(label, "http://tauri.localhost/index.html");
            everything(contract).into_iter().filter(|target| !g.allowed(&caller, *target)).collect()
        };
        let own = ["screen:cancel", "screen:done", "screen:image", "screen:ready"].map(Target::Command);
        assert_eq!(refused("main"), own);
        let browser: Vec<Target> =
            contract.channels.keys().filter(|name| name.starts_with("browser:")).map(|name| Target::Command(name)).collect();
        assert_eq!(browser.len(), 13);
        assert_eq!(refused("detached-abc"), [&browser[..], &own[..], &[Target::Command("screen:take")]].concat());
    }

    #[test]
    fn the_page_over_a_display_has_its_four_calls_and_nothing_else() {
        let (g, contract) = (guard(), crate::Contract::embedded());
        let got = |label: &str, url: &str| -> Vec<Target> {
            let caller = Caller::new(label, url);
            everything(contract).into_iter().filter(|target| g.allowed(&caller, *target)).collect()
        };
        let page = "http://tauri.localhost/desk/screen.html";
        let its = ["app:reportError", "screen:cancel", "screen:done", "screen:image", "screen:ready"].map(Target::Command);
        assert_eq!(got("screen-0", page), its);
        assert_eq!(got("screen-12", "tauri://localhost/desk/screen.html?a#b"), its);
        for (label, url) in [
            ("screen-", page),
            ("screen-x", page),
            ("screen-0", "http://tauri.localhost/index.html"),
            ("screen-0", "http://tauri.localhost/desk/desk-chat.html"),
            ("screen-0", "https://example.com/desk/screen.html"),
        ] {
            assert_eq!(got(label, url), [], "{label} at {url}");
        }
        assert!(has_own_list("screen-0") && has_own_list("desk-chat") && !has_own_list("main") && !has_own_list("detached-abc"));
    }
}
