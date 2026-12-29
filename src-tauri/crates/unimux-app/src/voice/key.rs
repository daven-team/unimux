//! The key of a conversation: held in any program it speaks (`voice:key`, true and false). It is ours only while a
//! conversation runs, and never in a run off the screen.

use std::sync::Arc;

use serde_json::json;
use unimux_ipc::Scope;

use crate::context::AppContext;

/// `TALK_KEYS` in src/shared/voice.ts. None has Ctrl and Alt alone: that is AltGr, which writes Polish letters.
const KEYS: [&str; 3] = ["Ctrl+Shift+Space", "Ctrl+Shift+F9", "Ctrl+Shift+F10"];

/// Hears whether the key is down.
type Told = Arc<dyn Fn(bool) + Send + Sync>;

/// The keys of the system.
trait Keys {
    /// Takes the first free key of `wanted`, in place of the one it had.
    fn take(&self, wanted: Vec<&'static str>, told: Told) -> Option<&'static str>;
    fn give_back(&self);
}

/// Of a run that must not take a key of the person at the computer (off the screen, tests).
struct NoKeys;

impl Keys for NoKeys {
    fn take(&self, _: Vec<&'static str>, _: Told) -> Option<&'static str> {
        None
    }

    fn give_back(&self) {}
}

fn keys_of(ctx: &AppContext) -> Box<dyn Keys> {
    match ctx.app() {
        Some(app) if !ctx.overrides.offscreen => Box::new(system::SystemKeys(app.clone())),
        _ => Box::new(NoKeys),
    }
}

/// In the order they are tried: the chosen one, then the others, which another program may have too.
fn in_order(wanted: &str) -> Vec<&'static str> {
    let (mut keys, others): (Vec<_>, Vec<_>) = KEYS.into_iter().partition(|key| *key == wanted);
    keys.extend(others);
    keys
}

/// Takes the key for the conversation of this window: `wanted` (a `TalkKey`), else the next one that is free. None: all are
/// taken, or this run takes none.
#[allow(dead_code, reason = "until commands/voice.rs calls it when a conversation begins")]
pub fn take(ctx: &Arc<AppContext>, wanted: &str, label: &str) -> Option<String> {
    let (events, label) = (ctx.events.clone(), label.to_string());
    let told: Told = Arc::new(move |is_down| events.emit(Scope::Window(label.clone()), "voice:key", vec![json!(is_down)]));
    keys_of(ctx).take(in_order(wanted), told).map(String::from)
}

/// The conversation is over.
#[allow(dead_code, reason = "until voice/session.rs calls it when the conversation ends")]
pub fn give_back(ctx: &Arc<AppContext>) {
    keys_of(ctx).give_back();
}

mod system {
    use std::cell::RefCell;
    use std::sync::Once;
    use std::sync::mpsc::sync_channel;
    use std::time::Duration;

    use global_hotkey::hotkey::HotKey;
    use global_hotkey::{GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};
    use parking_lot::Mutex;
    use tauri::AppHandle;

    use super::{Keys, Told};

    /// The main thread has them: only there macOS gives a key, and Windows tells of it on the thread that took it.
    pub struct SystemKeys(pub AppHandle);

    /// Freed when it is dropped.
    struct Held {
        manager: GlobalHotKeyManager,
        key: HotKey,
    }

    impl Drop for Held {
        fn drop(&mut self) {
            let _ = self.manager.unregister(self.key);
        }
    }

    thread_local! {
        static HELD: RefCell<Option<Held>> = const { RefCell::new(None) };
    }

    /// Who hears of the key, by its id.
    static HEARS: Mutex<Option<(u32, Told)>> = Mutex::new(None);
    static LISTENS: Once = Once::new();

    fn listen() {
        LISTENS.call_once(|| {
            GlobalHotKeyEvent::set_event_handler(Some(|event: GlobalHotKeyEvent| {
                // A late one of a key we gave back is nobody's.
                let told = HEARS.lock().as_ref().filter(|(id, _)| *id == event.id).map(|(_, told)| told.clone());
                if let Some(told) = told {
                    told(event.state == HotKeyState::Pressed);
                }
            }));
        });
    }

    /// The first of `wanted` that the system gives, with its key.
    pub fn first_free<K>(wanted: Vec<&'static str>, mut take: impl FnMut(&str) -> Option<K>) -> Option<(&'static str, K)> {
        wanted.into_iter().find_map(|name| take(name).map(|key| (name, key)))
    }

    fn free() {
        *HEARS.lock() = None;
        HELD.with_borrow_mut(|held| *held = None);
    }

    fn hold(wanted: Vec<&'static str>, told: Told) -> Option<&'static str> {
        free();
        listen();
        let manager = GlobalHotKeyManager::new().ok()?;
        let (name, key) = first_free(wanted, |name| {
            let key: HotKey = name.parse().ok()?;
            manager.register(key).ok().map(|()| key)
        })?;
        *HEARS.lock() = Some((key.id(), told));
        HELD.with_borrow_mut(|held| *held = Some(Held { manager, key }));
        Some(name)
    }

    impl Keys for SystemKeys {
        fn take(&self, wanted: Vec<&'static str>, told: Told) -> Option<&'static str> {
            let (tell, answer) = sync_channel(1);
            self.0
                .run_on_main_thread(move || {
                    // Nobody waits for the answer any more: the key would be held without a word of it.
                    if tell.send(hold(wanted, told)).is_err() {
                        free();
                    }
                })
                .ok()?;
            answer.recv_timeout(Duration::from_secs(2)).ok().flatten()
        }

        fn give_back(&self) {
            *HEARS.lock() = None;
            let _ = self.0.run_on_main_thread(free);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use global_hotkey::hotkey::{HotKey, Modifiers};
    use unimux_core::dev_overrides::DevOverrides;

    use super::*;

    #[test]
    fn the_chosen_key_is_tried_first_and_then_the_others() {
        assert_eq!(in_order("Ctrl+Shift+F9"), ["Ctrl+Shift+F9", "Ctrl+Shift+Space", "Ctrl+Shift+F10"]);
        assert_eq!(in_order("F5"), KEYS, "only our own keys are taken");
        let tried = RefCell::new(vec![]);
        let take = |free: &'static str| {
            tried.borrow_mut().clear();
            system::first_free(in_order("Ctrl+Shift+F9"), |name| {
                tried.borrow_mut().push(name.to_string());
                (name == free).then_some(())
            })
        };
        assert_eq!(take("Ctrl+Shift+F9"), Some(("Ctrl+Shift+F9", ())));
        assert_eq!(tried.borrow().len(), 1);
        assert_eq!(take("Ctrl+Shift+F10"), Some(("Ctrl+Shift+F10", ())));
        assert_eq!(*tried.borrow(), ["Ctrl+Shift+F9", "Ctrl+Shift+Space", "Ctrl+Shift+F10"]);
        assert_eq!(take("none"), None);
    }

    #[test]
    fn every_key_is_one_the_system_knows_and_leaves_alt_gr_alone() {
        for name in KEYS {
            let key: HotKey = name.parse().unwrap_or_else(|e| panic!("{name}: {e}"));
            assert_eq!(key.mods, Modifiers::CONTROL | Modifiers::SHIFT, "{name}");
        }
    }

    #[test]
    fn a_run_off_the_screen_takes_no_key() {
        let overrides = DevOverrides { offscreen: true, ..DevOverrides::default() };
        let ctx = crate::chat_wiring::tests::test_context_with(overrides, json!({ "version": 1, "projects": [] }));
        assert_eq!(take(&ctx, KEYS[0], "main"), None);
        give_back(&ctx);
    }
}
