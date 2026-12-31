//! Every number of the browser in one place.

use std::time::Duration;

/// Tabs of one chat.
pub const TABS_OF_CHAT: usize = 8;
/// Tabs alive in all chats: the oldest at rest is unloaded, its address stays.
pub const TABS_ALIVE: usize = 16;
/// Tabs a page may open by itself in one step.
pub const TABS_BY_PAGE: usize = 3;
/// Without agent, user or panel for this long a tab rests.
pub const REST_AFTER: Duration = Duration::from_secs(2 * 60);
/// It is closed so long after that.
pub const CLOSE_AFTER: Duration = Duration::from_secs(30 * 60);

/// Characters an agent types at once.
pub const MAX_TYPED: usize = 10_000;
/// Seconds of one `wait`.
pub const MAX_WAIT: u32 = 30;
/// Pages of one `scroll`.
pub const MAX_PAGES: u32 = 10;
/// Files of one `upload`.
pub const MAX_FILES: usize = 10;
/// Bytes of a file that is sent.
pub const MAX_UPLOAD: u64 = 50 * 1024 * 1024;
/// Bytes of a file that is fetched.
pub const MAX_DOWNLOAD: u64 = 200 * 1024 * 1024;

/// Characters of one part of a page as text.
pub const MAX_TEXT: usize = 6_000;
/// Elements of one part of a page.
pub const MAX_ELEMENTS: usize = 1_500;
/// Pixels of the longer side of a picture.
pub const MAX_PICTURE: u32 = 1_024;
/// Screens of a picture of the whole page.
pub const MAX_SCREENS: u32 = 4;

/// How long a page may take for one answer. After it its scripts are ended, and then it does not answer.
pub const ANSWER: Duration = Duration::from_secs(8);
/// So long without a new request, and a page is quiet.
pub const QUIET: Duration = Duration::from_millis(300);
/// Nobody waits longer for that.
pub const QUIET_AT_MOST: Duration = Duration::from_secs(5);
/// How long a request that is held waits for its answer. Then it is refused.
pub const HELD: Duration = Duration::from_secs(10 * 60);
/// It is refused after so long when nobody listens to its tab at all.
pub const LISTENS: Duration = Duration::from_secs(5);
/// Requests of one tab that wait. For one more the oldest is refused: a page can take one back, and nobody hears of that.
pub const HELD_AT_ONCE: usize = 64;
/// Characters of an address that is kept or told.
pub const MAX_ADDRESS: usize = 2_048;
/// Characters of a title that is kept.
pub const MAX_TITLE: usize = 512;
/// How long a frame of another site may take to say that it sends nothing any more.
pub const CONFIRMS: Duration = Duration::from_secs(1);
/// Bytes that the browser said of one tab and that nobody read yet. More, and the page ends.
pub const UNREAD: usize = 64 * 1024 * 1024;
/// Characters that the browser may say of one tab at once, with everything that is cut later, and how many more each second. More, and
/// the page ends too: in our program they take ten times as many bytes. What one page sends without tricks stays far below, `page.js` and
/// `world.js` see to that.
pub const EVENTS_AT_ONCE: usize = 24 * 1024 * 1024;
pub const EVENTS_A_SECOND: usize = 8 * 1024 * 1024;
/// Bytes that our own process may have grown by when a request comes, before its text is read. More, and it is read only once the
/// browser gave the rest back, and the page ends when that request was a large one. Measured then: 13 bytes for each one of a body, so
/// 75 MB for the largest that a page sends without tricks and 135 MB for the largest that [`EVENTS_AT_ONCE`] lets through. Read at
/// once it would be nearly twice as much.
pub const GROWS: usize = 160 * 1024 * 1024;
/// An event with more bytes than that goes round without its large parts.
pub const LARGE_EVENT: usize = 16 * 1024;
/// Bytes of a file that come before the answer.
pub const UNASKED: u64 = 8 * 1024 * 1024;
/// How long a page that is closed may take to leave.
pub const LEAVES: Duration = Duration::from_secs(1);
/// Bytes that the pages of all sites may keep here. The browser gives one site three quarters of it. What the longest was not used
/// goes first.
pub const MAX_KEPT_BY_ALL: u64 = 256 * 1024 * 1024;
/// Bytes of pictures and scripts that are kept so that they need not be fetched again.
pub const MAX_CACHE: u64 = 256 * 1024 * 1024;

/// How long a call of an agent waits while the user has the page.
pub const USER_HAS_IT: Duration = Duration::from_secs(10 * 60);
/// How often one act is asked about when the page changes while the user thinks about it.
pub const MAX_ASKED: usize = 3;

/// Characters of what an agent typed on a page that one question shows. More is not asked and not sent.
pub const MAX_SHOWN: usize = 12_000;
/// So many times no in one turn, and everything else that would ask is refused without a question.
pub const MAX_REFUSED: usize = 3;
/// Questions that a page causes by itself in one step of the agent (a redirect, something it sends, a file).
pub const ASKED_BY_PAGE: usize = 3;
/// Requests of one tab that wait for the user. More are refused.
pub const MAX_WAITING: usize = 30;
/// How long an action waits for a file that the user allowed. It comes later too, and the next action says so.
pub const FILE_AT_MOST: Duration = Duration::from_secs(5);
/// Frames of one page that are read.
pub const MAX_FRAMES: usize = 20;
/// Characters of the name of an element.
pub const MAX_NAME: usize = 200;

pub const LOG_DAYS: u64 = 7;
pub const LOG_BYTES: u64 = 50 * 1024 * 1024;

/// How often in one look a page may want something more before it waits for the next.
pub const MAX_ROUNDS: usize = 20;
/// What is told of the text of a dialog.
pub const MAX_DIALOG: usize = 500;
/// Longer it is not waited for the frames of a page that the agent gets back.
pub const LOOK_AT_FRAMES: Duration = Duration::from_secs(2);
