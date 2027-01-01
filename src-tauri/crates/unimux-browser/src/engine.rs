//! What makes the pages. The real one is `win`, the one of the tests [`crate::fake`].

use std::sync::Arc;

use futures::future::BoxFuture;
use serde::Serialize;

use crate::cdp::{Cdp, CdpError};
use crate::error::BrowserError;
use crate::events::TabEvents;
use crate::view::Dialog;

pub trait Engine: Send + Sync {
    /// A new empty tab (`about:blank`) for the chat `thread`. The first one starts the browser, and the gate with it: without a gate
    /// that answers there is no tab ([`BrowserError::NoGate`]).
    fn open_tab(&self, thread: &str) -> BoxFuture<'static, Result<Arc<dyn Tab>, BrowserError>>;
    /// The pages of this computer that the user allowed the chat, by their ports, instead of the ones before. Empty when it closes.
    /// The tabs of other chats do not reach them, and a page that is not allowed any more is closed (`about:blank`).
    fn local_pages(&self, thread: &str, ports: &[u16]);
    /// Closes every tab of the chat that there is, also those that nobody heard of, and those that are only on their way.
    /// The pages of this computer that it was allowed go too: what goes on there is cut ([`Engine::local_pages`]). A chat that has
    /// tabs again has to be told its ports again.
    fn close_chat(&self, thread: &str);
    /// As [`Tab::hold`], for all tabs of the chat, also those on their way and those that are opened later. What one tab holds by
    /// itself comes on top of it. What an agent typed can be read by every page of that site: so writes are held here before the first
    /// letter, and until the document that got it is gone (its tab shows another one, or is closed). The end of a turn is no reason
    /// to stop: the text is still there. [`Engine::close_chat`] ends it.
    fn hold_chat(&self, thread: &str, hold: Hold) -> BoxFuture<'static, Result<(), CdpError>>;
    /// Closes every tab and takes away the data folder of the pages: cookies, sign-ins, what they kept. Nothing else: the list of
    /// sites, the log and the files that were fetched are of whoever wrote them.
    fn clear(&self) -> BoxFuture<'static, Result<(), BrowserError>>;
}

/// Every method comes back at once; what it begins happens on the thread of the window.
pub trait Tab: Send + Sync {
    /// Never the one of another tab of this run, and never 0.
    fn id(&self) -> u32;
    /// What [`crate::cdp::is_of_the_engine`] is refused here.
    fn cdp(&self) -> Arc<dyn Cdp>;
    fn state(&self) -> TabState;
    /// What happens from now on. A request that waits already is told again ([`TabEvent::Held`] with the same number), to everybody
    /// who listens: a tab that a page opened may have one before anybody knows the tab. [`TabEvent::Opened`] is not told again: a window
    /// that nobody hears of is closed. So listen before the first visit, and to each new tab at once.
    fn events(&self) -> TabEvents;
    /// `None`: the window of the page is hidden. The page goes on, and pictures and clicks still work.
    fn place(&self, place: Option<Place>);
    /// Whether the mouse and the keys of the user reach the page.
    fn give_mouse(&self, to_user: bool);
    /// The keyboard goes into the page, `back`: to its end.
    fn focus(&self, back: bool);
    /// Nobody looks at it and nobody uses it. While it rests nothing answers.
    fn rest(&self, is_resting: bool);
    /// The answer to [`TabEvent::Download`]; without one nothing is fetched, and after [`crate::limits::HELD`] it is no. `Some`: into
    /// this file.
    fn answer_download(&self, id: u64, to: Option<std::path::PathBuf>);
    /// Which requests wait for [`Tab::answer_held`] from now on, also in the tabs that this page opens. The ones that wait for
    /// something which is no longer held are refused. Once it is done, no request slips by. The engine owns `Fetch` and
    /// `Target.setAutoAttach`: nobody else calls them. A frame of another site cannot wait, because the page around it can take it
    /// away meanwhile, and its request would go: what would have to wait there is refused at once ([`TabEvent::Refused`]). The error of
    /// one that did not say in [`crate::limits::CONFIRMS`] that it sends nothing: then something can slip by, so nothing is typed.
    /// It is held as well as it can be all the same; asked again, the frame is asked again. What was stopped before a hold ended
    /// is refused, also when it is heard of later.
    /// Calls count in the order they were made, also when nobody waits for the one before: the last one holds. What one of them says is
    /// only whether it was done, not that it still counts.
    fn hold(&self, hold: Hold) -> BoxFuture<'static, Result<(), CdpError>>;
    /// The user uses this tab themselves (true): what [`Engine::hold_chat`] holds does not count for it, nor for the windows that it
    /// opens meanwhile, until `free(false)`. It begins when it is called. False: it is held again, and so are those windows; Ok only
    /// when all of them said so, as with [`Tab::hold`].
    fn free(&self, is_free: bool) -> BoxFuture<'static, Result<(), CdpError>>;
    /// The answer to [`TabEvent::Held`]; without one the request never leaves. It is refused with its tab, after
    /// [`crate::limits::HELD`], sooner when nobody listens, and when many others wait. An error: nothing was sent. The page had taken it
    /// back, or it was refused before.
    fn answer_held(&self, id: u64, may_go: bool) -> BoxFuture<'static, Result<(), CdpError>>;
    /// Everything that waits is refused first, so it may take a moment until [`TabEvent::Closed`].
    fn close(&self);
}

/// The address and the title are words of the page. Both are cut when they are long ([`crate::limits`]).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TabState {
    /// Without a name and a password.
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
#[serde(rename_all = "camelCase")]
pub enum Failed {
    Crashed,
    /// It was ended because it filled the memory. A tab says [`Self::Crashed`] then: only [`TabEvent::TookTooMuch`] told more.
    TookTooMuch,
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
    /// A request waits for [`Tab::answer_held`].
    Held {
        id: u64,
        what: Held,
        method: String,
        /// Without a name and a password, and cut when it is long.
        url: String,
    },
    /// Something that would have to wait and cannot: a frame of another site sends it, or too many came after it. It is refused, and
    /// there is nothing to answer.
    Refused {
        what: Held,
        method: String,
        url: String,
        /// The frame was gone before it was certain.
        may_have_left: bool,
    },
    /// A dialog of the page while it was not the user's. It is answered already.
    Dialog(Dialog),
    /// The user pressed a shortcut of the app in the page, which did not get it.
    Shortcut(Keys),
    /// The user pressed a key, or a button of the mouse, in the page: from then on nobody can tell whether they signed in there, which
    /// takes no more than a click with a key of the computer or the account of another site. A finger that scrolls counts too. Only
    /// while the page is theirs ([`Tab::give_mouse`]). Where: the address of the frame that got it, as it was then, and for one without an address of the web that of the page it belongs to. Told once for each site while
    /// nobody took it, so what follows the site in the address may be of a moment before.
    UserTyped {
        url: String,
        /// A press of the main button, a tap, or a key that does something in the page: no scrolling, no key that only holds others,
        /// no Escape and no shortcut of the app.
        is_act: bool,
    },
    /// The user clicked the page while it was not theirs ([`Tab::give_mouse`]). Not from the real engine: such a click goes to the
    /// window of the app below the page.
    Touched,
    /// Tab left the page at its end; `back`: at its beginning.
    FocusOut {
        back: bool,
    },
    /// The page is ended because it filled the memory of the app. Nothing that it sent just then went out. [`TabEvent::Crashed`]
    /// follows once its process is gone, and the tab can open a page again.
    TookTooMuch,
    /// The process of the page is gone.
    Crashed,
    Closed,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Hold {
    /// The page itself goes to another address, each hop of a redirect too.
    pub visits: bool,
    /// Whatever is not GET, HEAD or OPTIONS: of the page, its frames and its workers.
    pub writes: bool,
}

impl Hold {
    /// Whether such a request waits.
    pub fn has(self, what: Held) -> bool {
        match what {
            Held::Visit => self.visits,
            Held::Form | Held::Script => self.writes,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Held {
    /// The page itself goes there, without sending anything.
    Visit,
    /// A form is sent, by the page or a frame.
    Form,
    /// A script sends something.
    Script,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Keys {
    /// The virtual key of Windows, so a letter is its capital.
    pub key: u16,
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
}

impl Keys {
    /// Without Ctrl or Alt a key writes, moves or leaves something in the page. Only F1 to F24 do not.
    pub fn may_write(&self) -> bool {
        !self.ctrl && !self.alt && !(0x70..=0x87).contains(&self.key)
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_that_writes_is_none_of_the_app() {
        let keys = |key, ctrl, alt| Keys { key, ctrl, alt, shift: true };
        for key in [u16::from(b'A'), 0x08, 0x0d, 0x1b, 0x2e, 0x6f, 0x88] {
            assert!(keys(key, false, false).may_write(), "{key:#x}");
            assert!(!keys(key, true, false).may_write() && !keys(key, false, true).may_write(), "{key:#x}");
        }
        assert!(!keys(0x70, false, false).may_write() && !keys(0x87, false, false).may_write());
    }
}
