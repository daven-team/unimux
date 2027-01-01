//! The browser beside a chat (1.3.1, Windows). An agent uses it through the tool `browser`, the user through the panel.
//!
//! - [`engine`], [`cdp`] and [`events`] are what a page is here: `win` makes real ones, [`fake`] those of the tests;
//! - [`gate`] is the only way out of a page, and keeps it away from this computer and the network at home; [`pages`] says which
//!   addresses a page may have at all;
//! - [`action`] is what an agent asks for, [`policy`] what of it needs the user, [`ask`] how they are asked, [`session`] who has
//!   the page;
//! - [`browsers`] has the tabs of all chats and [`run`] does what an agent asks for, with [`page`] (one tab), [`world`] (its
//!   frames and `page.js` in them), [`snapshot`], [`elements`], [`act`], [`quiet`] and [`files`]; [`log`] writes it down, [`sites`]
//!   knows where the user is signed in, and [`view`] is what the panel and the agent get.
//!
//! Every page is hostile and speaks to the agent. So what may happen is decided here, by facts (the address, the kind of a
//! request, the kind of a field, who typed), and never by the agent nor by the words of a page. No Tauri in here: the questions
//! and the turns are the app's (`unimux-app/src/browser`).

pub mod act;
pub mod action;
pub mod ask;
pub mod browsers;
pub mod cdp;
pub(crate) mod ears;
pub mod elements;
pub mod engine;
pub mod error;
pub mod events;
#[cfg(any(test, feature = "testing"))]
pub mod fake;
#[cfg(any(test, feature = "testing"))]
pub mod fake_page;
pub mod files;
pub mod gate;
pub mod limits;
pub mod log;
pub mod page;
pub mod pages;
pub mod policy;
pub mod quiet;
pub mod run;
pub mod session;
pub(crate) mod signin;
pub mod site;
pub mod sites;
pub mod snapshot;
pub mod step;
pub mod storage;
pub mod texts;
pub mod view;
#[cfg(windows)]
pub mod win;
pub mod world;

pub use action::{Action, Direction, Key, Move, Reason};
pub use ask::{Actor, Ask, Question, Said};
pub use browsers::{Browsers, Heard, Options};
pub use cdp::{Cdp, CdpError, CdpEvent};
pub use engine::{Engine, Held, Hold, Keys, Place, Tab, TabEvent, TabState};
pub use error::BrowserError;
pub use events::TabEvents;
pub use files::Files;
pub use policy::{Act, ChatFacts, Level, Need, PageFacts, Rule, need};
pub use run::Call;
pub use session::{Holder, Over, Ticket};
pub use site::Site;
pub use step::{Step, StepKind};
pub use view::{Dialog, DialogKind, Outcome, View};
