//! unimux on the desktop (Windows): the dock at the edge of the screen, the island at the top and the small chat.
//!
//! - [`service`] collects what happens in the app and gives it to [`dock_model`] and [`island_model`], which say what to show.
//!   [`faces`] draws every agent as the window does.
//! - `island_card` says what a request looks like there and what may be answered, `island_tickets` which click counts,
//!   `cells` what the terminals tell, `island_faces` who is who, `limits` when a limit is over. [`popups`] holds the notifications back while the island shows
//!   the same.
//! - [`life`] decides from that when a window is built, shown, hidden and destroyed, [`presence`] whether an island is on its
//!   display; [`place`] says where. All of them are pure.
//! - [`window`] is the window of the dock and the island: ours alone, without Tauri (ruling R1). [`outline`] is its shape,
//!   [`joined`] the one it has with a chat beside the dock,
//!   [`view`] what goes into its page and the words that come out, [`reader`] the same for a screen reader,
//!   [`native_win`] what Windows says about the desktop.
//! - [`chat_window`] is the small chat, an ordinary window that lies in the shape of the dock or the island; [`small_chat`]
//!   opens and closes it, [`lay`] shows and moves it with its host, `chat_state` is all it knows of the app.
//! - [`quick_key`] holds the key that opens the small chat over any program, with only a field in it.
//! - [`store`] is `<data>/desk.json`.
//!
//! On macOS there are no such windows: the store and the commands work, the rest answers "not available".

#[cfg(all(test, windows))]
pub(crate) mod alone;
#[cfg_attr(not(windows), allow(dead_code))]
mod cells;
pub mod chat_state;
pub mod chat_window;
#[cfg_attr(not(windows), allow(dead_code))]
mod cuts;
#[cfg_attr(not(windows), allow(dead_code))]
mod dock_model;
mod faces;
#[cfg_attr(not(windows), allow(dead_code))]
mod island_card;
#[cfg_attr(not(windows), allow(dead_code))]
mod island_faces;
#[cfg_attr(not(windows), allow(dead_code))]
pub mod island_model;
#[cfg_attr(not(windows), allow(dead_code))]
mod island_tickets;
#[cfg_attr(not(windows), allow(dead_code))]
mod joined;
#[cfg_attr(not(windows), allow(dead_code))]
mod lay;
#[cfg_attr(not(windows), allow(dead_code))]
mod life;
#[cfg_attr(not(windows), allow(dead_code))]
mod limits;
#[cfg(windows)]
mod native_win;
#[cfg_attr(not(windows), allow(dead_code))]
mod outline;
#[cfg_attr(not(windows), allow(dead_code))]
mod place;
#[cfg_attr(not(windows), allow(dead_code))]
pub mod popups;
#[cfg_attr(not(windows), allow(dead_code))]
mod presence;
#[cfg_attr(not(windows), allow(dead_code))]
pub mod quick_key;
#[cfg(windows)]
mod reader;
pub mod service;
#[cfg_attr(not(windows), allow(dead_code))]
pub mod small_chat;
pub mod store;
#[cfg(all(windows, feature = "test-bridge"))]
pub mod test;
#[cfg_attr(not(windows), allow(dead_code))]
mod view;
#[cfg(windows)]
mod window;

pub(crate) use service::shade_of;
pub use service::{DeskService, open_attention};
#[cfg(windows)]
pub(crate) use window::stay_behind;
