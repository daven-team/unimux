//! What an agent asks for: one variant for each action of the tool `browser`. [`Action::check`] looks at what can be told without a
//! page; `tab` `None` is the current one.

use std::path::PathBuf;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use url::Url;

use crate::error::BrowserError;
use crate::limits::{MAX_FILES, MAX_PAGES, MAX_TYPED, MAX_WAIT};
use crate::step::StepKind;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    Open {
        address: String,
        new_tab: bool,
    },
    Tabs,
    Look {
        tab: Option<u32>,
        find: Option<String>,
        page: Option<u32>,
    },
    Picture {
        tab: Option<u32>,
        element: Option<u32>,
        whole: bool,
    },
    Click {
        tab: Option<u32>,
        element: u32,
        double: bool,
    },
    Type {
        tab: Option<u32>,
        element: u32,
        text: String,
        replace: bool,
    },
    Press {
        tab: Option<u32>,
        element: Option<u32>,
        key: Key,
    },
    Select {
        tab: Option<u32>,
        element: u32,
        option: String,
    },
    Scroll {
        tab: Option<u32>,
        element: Option<u32>,
        direction: Direction,
        pages: u32,
    },
    /// Without `text` just the seconds; `gone`: until the text is not there any more.
    Wait {
        tab: Option<u32>,
        text: Option<String>,
        gone: bool,
        seconds: u32,
    },
    Go {
        tab: Option<u32>,
        to: Move,
    },
    Upload {
        tab: Option<u32>,
        element: u32,
        paths: Vec<PathBuf>,
    },
    HandOver {
        tab: Option<u32>,
        reason: Reason,
    },
    /// Without a tab the whole browser of the chat.
    Close {
        tab: Option<u32>,
    },
}

/// Names that an agent gives and the panel reads, one list for both.
macro_rules! names {
    ($(#[$doc:meta])* $name:ident { $($(#[$one:meta])* $variant:ident = $text:literal),+ $(,)? }) => {
        $(#[$doc])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
        pub enum $name { $($(#[$one])* #[serde(rename = $text)] $variant),+ }

        impl $name {
            pub const ALL: &'static [Self] = &[$(Self::$variant),+];

            pub fn as_str(self) -> &'static str {
                match self { $(Self::$variant => $text),+ }
            }

            pub fn from_name(name: &str) -> Option<Self> {
                Self::ALL.iter().copied().find(|one| one.as_str() == name)
            }
        }
    };
}

names!(
    /// The keys an agent may press. No letters and no shortcuts: text goes through `type`, and a shortcut may be one of the browser.
    Key {
        Enter = "Enter",
        Tab = "Tab",
        Escape = "Escape",
        Backspace = "Backspace",
        Delete = "Delete",
        Space = "Space",
        ArrowUp = "ArrowUp",
        ArrowDown = "ArrowDown",
        ArrowLeft = "ArrowLeft",
        ArrowRight = "ArrowRight",
        PageUp = "PageUp",
        PageDown = "PageDown",
        Home = "Home",
        End = "End",
    }
);
names!(Direction { Up = "up", Down = "down", Left = "left", Right = "right" });
names!(Move { Back = "back", Forward = "forward", Reload = "reload" });
names!(
    /// Why the user should take the page.
    Reason { SignIn = "signIn", Code = "code", Payment = "payment", Captcha = "captcha", Other = "other" }
);

impl Action {
    /// What the call says wrong, whatever the page is.
    pub fn check(&self) -> Result<(), BrowserError> {
        let wrong = |why: String| Err(BrowserError::Wrong(why));
        match self {
            Self::Open { address, .. } => address_of(address).map(drop),
            Self::Look { page: Some(0), .. } => wrong("page counts from 1".into()),
            Self::Picture { element: Some(_), whole: true, .. } => wrong("give element or whole, not both".into()),
            Self::Type { text, .. } if text.is_empty() => wrong("text is empty".into()),
            Self::Type { text, .. } if text.chars().count() > MAX_TYPED => {
                wrong(format!("text is too long: at most {MAX_TYPED} characters at once"))
            }
            Self::Type { text, .. } if text.chars().any(|c| c.is_control() && !matches!(c, '\n' | '\t')) => {
                wrong("text has a control character. For keys there is press.".into())
            }
            Self::Select { option, .. } if option.trim().is_empty() => wrong("option is empty".into()),
            Self::Scroll { pages, .. } if !(1..=MAX_PAGES).contains(pages) => wrong(format!("pages is 1-{MAX_PAGES}")),
            Self::Wait { seconds, .. } if !(1..=MAX_WAIT).contains(seconds) => wrong(format!("seconds is 1-{MAX_WAIT}")),
            Self::Wait { text: Some(text), .. } if text.trim().is_empty() => wrong("text is empty".into()),
            Self::Wait { text: None, gone: true, .. } => wrong("gone needs text".into()),
            Self::Upload { paths, .. } if paths.is_empty() => wrong("paths is empty".into()),
            Self::Upload { paths, .. } if paths.len() > MAX_FILES => wrong(format!("at most {MAX_FILES} files at once")),
            _ => Ok(()),
        }
    }

    /// The tab it names.
    pub fn tab(&self) -> Option<u32> {
        match self {
            Self::Open { .. } | Self::Tabs => None,
            Self::Look { tab, .. }
            | Self::Picture { tab, .. }
            | Self::Click { tab, .. }
            | Self::Type { tab, .. }
            | Self::Press { tab, .. }
            | Self::Select { tab, .. }
            | Self::Scroll { tab, .. }
            | Self::Wait { tab, .. }
            | Self::Go { tab, .. }
            | Self::Upload { tab, .. }
            | Self::HandOver { tab, .. }
            | Self::Close { tab } => *tab,
        }
    }

    /// The step it becomes.
    pub fn kind(&self) -> StepKind {
        match self {
            Self::Open { .. } => StepKind::Opened,
            Self::Tabs => StepKind::Listed,
            Self::Look { .. } => StepKind::Looked,
            Self::Picture { .. } => StepKind::Pictured,
            Self::Click { .. } => StepKind::Pressed,
            Self::Type { .. } => StepKind::Typed,
            Self::Press { .. } => StepKind::Keyed,
            Self::Select { .. } => StepKind::Chosen,
            Self::Scroll { .. } => StepKind::Scrolled,
            Self::Wait { .. } => StepKind::Waited,
            Self::Go { .. } => StepKind::Moved,
            Self::Upload { .. } => StepKind::Uploaded,
            Self::HandOver { .. } => StepKind::HandedOver,
            Self::Close { .. } => StepKind::Closed,
        }
    }

    /// Nothing of it can happen twice, so it is not sent again and the agent hears when nobody knows whether it happened.
    pub fn changes_page(&self) -> bool {
        matches!(
            self,
            Self::Open { .. }
                | Self::Click { .. }
                | Self::Type { .. }
                | Self::Press { .. }
                | Self::Select { .. }
                | Self::Go { .. }
                | Self::Upload { .. }
        )
    }

    /// How long the agent itself asked to wait.
    pub fn waits(&self) -> Duration {
        match self {
            Self::Wait { seconds, .. } => Duration::from_secs(u64::from(*seconds)),
            _ => Duration::ZERO,
        }
    }
}

/// An address that a page may have here: http or https with a name, and nobody's name or password in it. Whether it is one of
/// this computer the gate and the rules say.
pub fn address_of(address: &str) -> Result<Url, BrowserError> {
    let refused = || BrowserError::NotAllowed(shown(address));
    let Ok(url) = Url::parse(address.trim()) else {
        // `example.com` has no scheme; `http://` has one and nothing else.
        return Err(match address.contains("://") {
            true => refused(),
            false => BrowserError::Wrong("url is a whole address, such as https://example.com".into()),
        });
    };
    let is_web = matches!(url.scheme(), "http" | "https") && url.host_str().is_some_and(|host| !host.is_empty());
    let has_user = !url.username().is_empty() || url.password().is_some();
    if is_web && !has_user { Ok(url) } else { Err(refused()) }
}

/// An address for an answer: without what may be a secret in it, and short.
fn shown(address: &str) -> String {
    let start = address.trim().split(['?', '#']).next().unwrap_or_default();
    let start = match (start.find("://"), start.rfind('@')) {
        (Some(scheme), Some(at)) if at > scheme => format!("{}{}", &start[..scheme + 3], &start[at + 1..]),
        _ => start.to_string(),
    };
    start.chars().filter(|c| !c.is_control()).take(200).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wrong(action: Action) -> String {
        match action.check() {
            Err(BrowserError::Wrong(why)) => why,
            other => panic!("{action:?}: {other:?}"),
        }
    }

    #[test]
    fn a_call_that_says_something_wrong_is_told_so() {
        let text = |text: &str| Action::Type { tab: None, element: 1, text: text.into(), replace: false };
        let wait = |text: Option<&str>, gone, seconds| Action::Wait { tab: None, text: text.map(Into::into), gone, seconds };
        let scroll = |pages| Action::Scroll { tab: None, element: None, direction: Direction::Down, pages };
        let upload = |count| Action::Upload { tab: None, element: 1, paths: vec!["a".into(); count] };
        for ok in [
            text(&"ż".repeat(MAX_TYPED)),
            text("a\n\tb"),
            wait(None, false, 1),
            wait(Some("x"), true, MAX_WAIT),
            scroll(1),
            scroll(MAX_PAGES),
            upload(1),
            upload(MAX_FILES),
            Action::Tabs,
            Action::Close { tab: None },
            Action::Picture { tab: None, element: Some(1), whole: false },
        ] {
            assert_eq!(ok.check(), Ok(()), "{ok:?}");
        }
        for bad in [
            text(""),
            text(&"a".repeat(MAX_TYPED + 1)),
            text("a\rb"),
            text("\u{1b}[A"),
            wait(None, false, 0),
            wait(None, false, MAX_WAIT + 1),
            wait(None, true, 1),
            wait(Some(" "), false, 1),
            scroll(0),
            scroll(MAX_PAGES + 1),
            upload(0),
            upload(MAX_FILES + 1),
            Action::Look { tab: None, find: None, page: Some(0) },
            Action::Picture { tab: None, element: Some(1), whole: true },
            Action::Select { tab: None, element: 1, option: " ".into() },
        ] {
            assert!(!wrong(bad).is_empty());
        }
    }

    #[test]
    fn only_addresses_of_the_web_are_opened() {
        for ok in ["https://example.com", " http://shop.test:81/a?b=c#d ", "http://127.0.0.1:3000/", "https://[2001:db8::1]/"] {
            assert!(address_of(ok).is_ok(), "{ok}");
        }
        for bad in [
            "file:///C:/Windows/win.ini",
            "edge://settings",
            "tauri://localhost",
            "ws://example.com",
            "https://user:pass@example.com/",
            "https://user@example.com/",
            "http://",
        ] {
            assert!(matches!(address_of(bad), Err(BrowserError::NotAllowed(_))), "{bad}: {:?}", address_of(bad));
        }
        for bad in ["javascript:alert(1)", "data:text/html,x", "about:blank", "mailto:a@b.c", "view-source:https://a.b"] {
            assert!(matches!(address_of(bad), Err(BrowserError::NotAllowed(_))), "{bad}");
        }
        for unclear in ["", "example.com", "shop"] {
            assert!(matches!(address_of(unclear), Err(BrowserError::Wrong(_))), "{unclear}");
        }
    }

    #[test]
    fn a_refused_address_is_told_without_its_secrets() {
        let told = |address: &str| address_of(address).unwrap_err().for_agent();
        assert_eq!(told("https://me:hunter2@example.com/a?t=1#x"), "This address is not allowed: https://example.com/a");
        assert_eq!(told("ftp://example.com/a?token=1"), "This address is not allowed: ftp://example.com/a");
        assert!(told(&format!("ftp://e/{}", "a".repeat(5_000))).len() < 300);
    }

    #[test]
    fn each_name_is_its_own() {
        assert_eq!(Key::ALL.len(), 14);
        for key in Key::ALL {
            assert_eq!(Key::from_name(key.as_str()), Some(*key));
            assert_eq!(serde_json::to_value(key).unwrap(), key.as_str());
        }
        assert_eq!(Key::from_name("enter"), None);
        assert_eq!(Key::from_name("F12"), None);
        assert_eq!(Reason::from_name("signIn"), Some(Reason::SignIn));
    }
}
