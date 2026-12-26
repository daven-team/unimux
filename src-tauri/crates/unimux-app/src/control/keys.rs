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

/// The first of [`KEYS`] that `take` gets, by its place.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn first_free(mut take: impl FnMut(usize) -> bool) -> Option<usize> {
    (0..KEYS.len()).find(|at| take(*at))
}

/// Of a run that must not take a key of the person at the computer (off the screen, tests): it says it has the first one.
pub struct NoKeys;

impl Keys for NoKeys {
    fn hold(&self, _pressed: Pressed) -> Option<Held> {
        Some(Held::new(KEYS[0], || {}))
    }
}

#[cfg(windows)]
pub use system::SystemKeys;

#[cfg(windows)]
mod system {
    use std::sync::mpsc::{Receiver, Sender, SyncSender, channel, sync_channel};
    use std::time::Duration;

    use parking_lot::Mutex;
    use windows::Win32::Foundation::{LPARAM, WPARAM};
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        HOT_KEY_MODIFIERS, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT, RegisterHotKey, UnregisterHotKey, VIRTUAL_KEY, VK_END,
        VK_ESCAPE,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetMessageW, MSG, PM_NOREMOVE, PeekMessageW, PostThreadMessageW, WM_APP, WM_HOTKEY,
    };

    use super::{Held, KEYS, Keys, Pressed, first_free};

    /// What [`KEYS`] are to the system.
    pub const CODES: [(HOT_KEY_MODIFIERS, VIRTUAL_KEY); 3] =
        [(HOT_KEY_MODIFIERS(0), VK_ESCAPE), (MOD_SHIFT, VK_ESCAPE), (HOT_KEY_MODIFIERS(0), VK_END)];

    /// Ctrl and Alt are in each of them, and a key that is held down counts once.
    pub fn modifiers(at: usize) -> HOT_KEY_MODIFIERS {
        MOD_CONTROL | MOD_ALT | MOD_NOREPEAT | CODES[at].0
    }

    /// A thread that takes and frees the key: a hot key belongs to the thread that took it.
    struct Hand {
        thread: u32,
        orders: Sender<Order>,
    }

    enum Order {
        Hold(Pressed, SyncSender<Option<usize>>),
        Free,
    }

    #[derive(Default)]
    pub struct SystemKeys {
        hand: Mutex<Option<Hand>>,
    }

    impl Hand {
        fn new() -> Option<Self> {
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
            std::thread::Builder::new().name("stop key".into()).spawn(run).ok()?;
            Some(Self { thread: ready.recv().ok()?, orders })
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
                if let Order::Hold(pressed, tell) = order {
                    let take = |at| unsafe { RegisterHotKey(None, id(at), modifiers(at), u32::from(CODES[at].1.0)) }.is_ok();
                    let at = first_free(take);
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
                *hand = Hand::new();
            }
            let hand = hand.as_ref()?;
            let (tell, answer) = sync_channel(1);
            if !hand.order(Order::Hold(pressed, tell)) {
                return None;
            }
            // Without an answer nobody knows whether the key works, and then nothing is used.
            let at = answer.recv_timeout(Duration::from_secs(2)).ok().flatten()?;
            let (thread, orders) = (hand.thread, hand.orders.clone());
            Some(Held::new(KEYS[at], move || {
                Hand { thread, orders }.order(Order::Free);
            }))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_of_another_program_is_left_to_it() {
        assert_eq!(first_free(|_| true), Some(0));
        assert_eq!(first_free(|at| at == 2), Some(2));
        let mut asked = vec![];
        assert_eq!(
            first_free(|at| {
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
            let held = system::modifiers(at);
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
