//! What makes the pages. The real one is `win`, the one of the tests [`crate::fake`].

use std::sync::Arc;

use futures::future::BoxFuture;
use serde::Serialize;
use tokio::sync::broadcast;

use crate::cdp::Cdp;
use crate::error::BrowserError;

pub trait Engine: Send + Sync {
    /// A new empty tab (`about:blank`) for the chat `thread`. The first one starts the browser, and the gate with it: without a gate
    /// that answers there is no tab ([`BrowserError::NoGate`]).
    fn open_tab(&self, thread: &str) -> BoxFuture<'static, Result<Arc<dyn Tab>, BrowserError>>;
    /// Closes every tab and takes away the data folder of the pages: cookies, sign-ins, files.
    fn clear(&self) -> BoxFuture<'static, Result<(), BrowserError>>;
}

/// Every method comes back at once; what it begins happens on the thread of the window.
pub trait Tab: Send + Sync {
    /// Never the one of another tab of this run, and never 0.
    fn id(&self) -> u32;
    fn cdp(&self) -> Arc<dyn Cdp>;
    fn state(&self) -> TabState;
    /// What happens from now on.
    fn events(&self) -> broadcast::Receiver<TabEvent>;
    /// `None`: the window of the page is hidden. The page goes on, and pictures and clicks still work.
    fn place(&self, place: Option<Place>);
    /// Whether the mouse and the keys of the user reach the page.
    fn give_mouse(&self, to_user: bool);
    /// The keyboard goes into the page, `back`: to its end.
    fn focus(&self, back: bool);
    /// Nobody looks at it and nobody uses it. While it rests nothing answers.
    fn rest(&self, is_resting: bool);
    /// The answer to [`TabEvent::Download`]; without one nothing is fetched. `Some`: into this file.
    fn answer_download(&self, id: u64, to: Option<std::path::PathBuf>);
    fn close(&self);
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TabState {
    pub url: String,
    pub title: String,
    pub is_loading: bool,
    /// The connection is encrypted and its certificate is good.
    pub is_secure: bool,
    pub can_go_back: bool,
    pub can_go_forward: bool,
    pub failed: Option<Failed>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Failed {
    Crashed,
    /// The address is none that a page may have, or the gate refused it.
    Blocked,
    Offline,
}

/// What the browser says beside [`Cdp::events`].
#[derive(Clone)]
pub enum TabEvent {
    /// [`Tab::state`] is another one.
    Changed,
    /// The page opened this tab, which is one of the same chat.
    Opened(Arc<dyn Tab>),
    /// The page wants to give a file, and waits for [`Tab::answer_download`].
    Download {
        id: u64,
        url: String,
        file: String,
        size: Option<u64>,
    },
    /// That file is there, or it did not come.
    Downloaded {
        id: u64,
        is_there: bool,
    },
    /// The user pressed a key in the page: from then on nobody can tell whether they signed in there.
    UserTyped,
    /// The user clicked the page while it was not theirs ([`Tab::give_mouse`]).
    Touched,
    /// Tab left the page at its end; `back`: at its beginning.
    FocusOut {
        back: bool,
    },
    /// The process of the page is gone.
    Crashed,
    Closed,
}

/// Where a page lies in the window of the app, in pixels of the screen.
#[derive(Debug, Clone, PartialEq)]
pub struct Place {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    /// Pixels of the screen per CSS pixel.
    pub scale: f64,
    pub radius: i32,
    /// x, y, width, height from the corner of the page: the app is seen there, and gets the mouse.
    pub holes: Vec<[i32; 4]>,
}
