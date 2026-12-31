//! The key that stops the control from everywhere. It belongs to unimux only while an agent uses a program: before and after
//! that it is anybody's. Every one of them has Ctrl and Alt, so what a person types, Esc too, goes to the program in front.

use std::sync::Arc;

/// In the order they are tried: another program may have one.
pub const KEYS: [&str; 3] = ["Ctrl+Alt+Esc", "Ctrl+Alt+Shift+Esc", "Ctrl+Alt+End"];

pub type Pressed = Arc<dyn Fn() + Send + Sync>;

/// The keys of the system.
pub trait Keys: Send + Sync {
    /// The first free one of [`KEYS`], ours until what comes back is dropped; `None` when all are taken.
    fn hold(&self, pressed: Pressed) -> Option<Held>;
}

pub struct Held {
    pub key: &'static str,
    free: Option<Box<dyn FnOnce() + Send>>,
}

impl Held {
    pub fn new(key: &'static str, free: impl FnOnce() + Send + 'static) -> Self {
        Self { key, free: Some(Box::new(free)) }
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        if let Some(free) = self.free.take() {
            free();
        }
    }
}

/// The first of so many keys that `take` gets, by its place.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn first_free(count: usize, mut take: impl FnMut(usize) -> bool) -> Option<usize> {
    (0..count).find(|at| take(*at))
}

/// Of a run that must not take a key of the person at the computer (off the screen, tests): it says it has the first one.
pub struct NoKeys;

impl Keys for NoKeys {
    fn hold(&self, _pressed: Pressed) -> Option<Held> {
        Some(Held::new(KEYS[0], || {}))
    }
}

#[cfg(windows)]
pub use system::{Code, Hand, SystemKeys};

#[cfg(windows)]
mod system {
    use std::sync::mpsc::{Receiver, Sender, SyncSender, channel, sync_channel};
    use std::time::Duration;

    use parking_lot::Mutex;
    use windows::Win32::Foundation::{LPARAM, WPARAM};
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        HOT_KEY_MODIFIERS, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT, RegisterHotKey, UnregisterHotKey, VK_END, VK_ESCAPE,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetMessageW, MSG, PM_NOREMOVE, PeekMessageW, PostThreadMessageW, WM_APP, WM_HOTKEY,
    };

    use super::{Held, KEYS, Keys, Pressed, first_free};

    /// A key as the system knows it, and what is held with it. One that is held down counts once.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub struct Code {
        pub held: HOT_KEY_MODIFIERS,
        pub key: u32,
    }

    /// What [`KEYS`] are to the system.
    pub fn codes() -> [Code; 3] {
        let of = |shift, key| Code { held: MOD_CONTROL | MOD_ALT | shift, key };
        let none = HOT_KEY_MODIFIERS(0);
        [of(none, u32::from(VK_ESCAPE.0)), of(MOD_SHIFT, u32::from(VK_ESCAPE.0)), of(none, u32::from(VK_END.0))]
    }

    /// A thread that takes and frees a key: a hot key belongs to the thread that took it.
    #[derive(Clone)]
    pub struct Hand {
        thread: u32,
        orders: Sender<Order>,
    }

    enum Order {
        Hold(Vec<Code>, Pressed, SyncSender<Option<usize>>),
        Free,
    }

    #[derive(Default)]
    pub struct SystemKeys {
        hand: Mutex<Option<Hand>>,
    }

    impl Hand {
        pub fn new(name: &str) -> Option<Self> {
            let (orders, inbox) = channel();
            let (tell, ready) = sync_channel(1);
            let run = move || {
                let mut message = MSG::default();
                // The thread has a queue from its first look at it: only then a message for it is kept.
                unsafe { _ = PeekMessageW(&mut message, None, WM_APP, WM_APP, PM_NOREMOVE) };
                if tell.send(unsafe { GetCurrentThreadId() }).is_ok() {
                    listen(&inbox);
                }
            };
            std::thread::Builder::new().name(name.into()).spawn(run).ok()?;
            Some(Self { thread: ready.recv().ok()?, orders })
        }

        /// The first free one of `keys` by its place, ours until the next order; `None` when all are taken. Without an answer
        /// nobody knows whether the key works, and then it counts as taken.
        pub fn hold(&self, keys: Vec<Code>, pressed: Pressed) -> Option<usize> {
            let (tell, answer) = sync_channel(1);
            if !self.order(Order::Hold(keys, pressed, tell)) {
                return None;
            }
            answer.recv_timeout(Duration::from_secs(2)).ok().flatten()
        }

        pub fn free(&self) {
            self.order(Order::Free);
        }

        fn order(&self, order: Order) -> bool {
            self.orders.send(order).is_ok() && unsafe { PostThreadMessageW(self.thread, WM_APP, WPARAM(0), LPARAM(0)) }.is_ok()
        }
    }

    fn listen(inbox: &Receiver<Order>) {
        let mut mine: Option<(usize, Pressed)> = None;
        let mut message = MSG::default();
        while unsafe { GetMessageW(&mut message, None, 0, 0) }.0 > 0 {
            if message.message == WM_HOTKEY {
                if let Some((_, pressed)) = &mine {
                    pressed();
                }
                continue;
            }
            while let Ok(order) = inbox.try_recv() {
                if let Some((at, _)) = mine.take() {
                    unsafe { _ = UnregisterHotKey(None, id(at)) };
                }
                if let Order::Hold(keys, pressed, tell) = order {
                    let take = |at: usize| {
                        let Code { held, key } = keys[at];
                        unsafe { RegisterHotKey(None, id(at), held | MOD_NOREPEAT, key) }.is_ok()
                    };
                    let at = first_free(keys.len(), take);
                    mine = at.map(|at| (at, pressed));
                    _ = tell.send(at);
                }
            }
        }
    }

    fn id(at: usize) -> i32 {
        at as i32 + 1
    }

    impl Keys for SystemKeys {
        fn hold(&self, pressed: Pressed) -> Option<Held> {
            let mut hand = self.hand.lock();
            if hand.is_none() {
                *hand = Hand::new("stop key");
            }
            let hand = hand.as_ref()?;
            let at = hand.hold(codes().to_vec(), pressed)?;
            let hand = hand.clone();
            Some(Held::new(KEYS[at], move || hand.free()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_of_another_program_is_left_to_it() {
        assert_eq!(first_free(3, |_| true), Some(0));
        assert_eq!(first_free(3, |at| at == 2), Some(2));
        let mut asked = vec![];
        assert_eq!(
            first_free(3, |at| {
                asked.push(at);
                false
            }),
            None
        );
        assert_eq!(asked, [0, 1, 2]);
    }

    /// Esc alone, and Esc with one other key, go to the program the user works in.
    #[test]
    fn every_key_has_control_and_alt() {
        for key in KEYS {
            assert!(key.starts_with("Ctrl+Alt+"), "{key}");
        }
        #[cfg(windows)]
        for (at, key) in KEYS.iter().enumerate() {
            use windows::Win32::UI::Input::KeyboardAndMouse::{MOD_ALT, MOD_CONTROL, MOD_SHIFT};
            let held = system::codes()[at].held;
            assert!(held.contains(MOD_CONTROL) && held.contains(MOD_ALT), "{at}");
            assert_eq!(held.contains(MOD_SHIFT), key.contains("Shift"), "{key}");
        }
    }

    #[test]
    fn a_key_is_free_again_once_nobody_holds_it() {
        let freed = Arc::new(std::sync::atomic::AtomicU32::new(0));
        let count = freed.clone();
        let held = Held::new(KEYS[0], move || _ = count.fetch_add(1, std::sync::atomic::Ordering::SeqCst));
        assert_eq!(freed.load(std::sync::atomic::Ordering::SeqCst), 0);
        drop(held);
        assert_eq!(freed.load(std::sync::atomic::Ordering::SeqCst), 1);
    }
}
