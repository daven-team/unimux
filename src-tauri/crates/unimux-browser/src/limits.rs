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
/// Requests of one tab that wait. One more is refused at once.
pub const HELD_AT_ONCE: usize = 64;
/// Characters of an address that is kept or told.
pub const MAX_ADDRESS: usize = 2_048;
/// Bytes of a file that come before the answer.
pub const UNASKED: u64 = 8 * 1024 * 1024;
/// How long a page that is closed may take to leave.
pub const LEAVES: Duration = Duration::from_secs(1);
/// Bytes that the pages of one site may keep here, and those of all sites. What the longest was not used goes first.
pub const MAX_KEPT: u64 = 192 * 1024 * 1024;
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
