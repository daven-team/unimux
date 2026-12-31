//! The key for a quick question. It works in every program, so the app takes it from the system for as long as it runs; which one
//! it is stands with the other shortcuts in the settings (`quick.ask`). Another program may have it: then the settings say so,
//! and every later look tries again.

use std::sync::Arc;

use parking_lot::Mutex;
use serde_json::{Value, json};
use unimux_core::features::FeatureId;
use unimux_ipc::Scope;
use unimux_state::Platform;
use unimux_state::normalize::shortcuts::{QUICK_SHORTCUT, key_in_force};

use crate::context::AppContext;

#[derive(Default)]
pub struct QuickKey {
    now: Mutex<Now>,
    #[cfg(windows)]
    hand: Mutex<Option<crate::control::keys::Hand>>,
}

#[derive(Default)]
struct Now {
    /// `Ctrl+Alt+Shift+Meta+Key`; `None`: nobody wants one.
    key: Option<String>,
    is_taken: bool,
}

impl QuickKey {
    /// Another program has it.
    pub fn is_taken(&self) -> bool {
        self.now.lock().is_taken
    }

    /// The key that is wanted now.
    #[cfg(all(windows, feature = "test-bridge"))]
    pub fn key(&self) -> Option<String> {
        self.now.lock().key.clone()
    }

    /// `take` frees the key before and gets the new one, or only frees it. The answer: what to tell when it changed, whether
    /// another program has the key.
    fn wants(&self, key: Option<String>, take: impl FnOnce(Option<&str>) -> bool) -> Option<bool> {
        let mut now = self.now.lock();
        if now.key == key && !now.is_taken {
            return None;
        }
        let is_taken = !take(key.as_deref()) && key.is_some();
        now.key = key;
        (std::mem::replace(&mut now.is_taken, is_taken) != is_taken).then_some(is_taken)
    }
}

/// The key the user has for it, while the chats can come to the desktop.
fn wanted(ctx: &AppContext) -> Option<String> {
    if !super::service::is_available(ctx) || !ctx.features.on(FeatureId::AgentMode) {
        return None;
    }
    let state = ctx.state.get();
    key_in_force(state["settings"].get("shortcuts").unwrap_or(&Value::Null), QUICK_SHORTCUT, Platform::current())
}

/// Takes the key the settings name now. Called with every change of them.
pub fn follow(ctx: &Arc<AppContext>) {
    let is_taken = ctx.desk.quick_key.wants(wanted(ctx), |key| take(ctx, key));
    if let Some(is_taken) = is_taken {
        ctx.events.emit(Scope::Main, "desk:quickKey", vec![json!(is_taken)]);
    }
}

/// Not on the thread that hears the key: the first time the window of the chat is built.
pub fn pressed(ctx: &Arc<AppContext>) {
    let ctx = ctx.clone();
    tauri::async_runtime::spawn_blocking(move || super::small_chat::ask_quickly(&ctx));
}

#[cfg(not(windows))]
fn take(_ctx: &Arc<AppContext>, _key: Option<&str>) -> bool {
    false
}

#[cfg(windows)]
fn take(ctx: &Arc<AppContext>, key: Option<&str>) -> bool {
    use crate::control::keys::Hand;

    // A run off the screen, or on a desktop of its own that a script drives, takes no key of the person at the computer.
    if cfg!(test) || ctx.overrides.offscreen || ctx.overrides.debug_port.is_some() {
        return true;
    }
    let mut hand = ctx.desk.quick_key.hand.lock();
    let Some(key) = key else {
        if let Some(hand) = &*hand {
            hand.free();
        }
        return true;
    };
    if hand.is_none() {
        *hand = Hand::new("quick key");
    }
    let (Some(hand), Some(code)) = (&*hand, system::code(key)) else { return false };
    let weak = Arc::downgrade(ctx);
    let on_press = move || {
        if let Some(ctx) = weak.upgrade() {
            pressed(&ctx);
        }
    };
    hand.hold(vec![code], Arc::new(on_press)).is_some()
}

#[cfg(windows)]
mod system {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        HOT_KEY_MODIFIERS, MAPVK_VSC_TO_VK, MOD_ALT, MOD_CONTROL, MOD_SHIFT, MOD_WIN, MapVirtualKeyW, VIRTUAL_KEY, VK_BACK,
        VK_DELETE, VK_DOWN, VK_END, VK_ESCAPE, VK_F1, VK_HOME, VK_INSERT, VK_LEFT, VK_NEXT, VK_PRIOR, VK_RETURN, VK_RIGHT,
        VK_SPACE, VK_TAB, VK_UP,
    };

    use crate::control::keys::Code;

    /// The keys that write, by their place on the keyboard as the settings record them (`keyFromCode`): the first scan code of
    /// a row, and the row.
    const ROWS: [(u32, &str); 4] =
        [(0x02, "1234567890-="), (0x10, "QWERTYUIOP[]"), (0x1E, "ASDFGHJKL;'`"), (0x2B, "\\ZXCVBNM,./")];

    /// The scan code of a key that writes.
    fn place(key: &str) -> Option<u32> {
        ROWS.iter().find_map(|(first, row)| Some(first + row.find(key)? as u32)).filter(|_| key.len() == 1)
    }

    fn named(key: &str) -> Option<VIRTUAL_KEY> {
        Some(match key {
            "Space" => VK_SPACE,
            "Tab" => VK_TAB,
            "Enter" => VK_RETURN,
            "Backspace" => VK_BACK,
            "Delete" => VK_DELETE,
            "Insert" => VK_INSERT,
            "Home" => VK_HOME,
            "End" => VK_END,
            "PageUp" => VK_PRIOR,
            "PageDown" => VK_NEXT,
            "Escape" => VK_ESCAPE,
            "Left" => VK_LEFT,
            "Right" => VK_RIGHT,
            "Up" => VK_UP,
            "Down" => VK_DOWN,
            _ => {
                let n: u16 = key.strip_prefix('F')?.parse().ok().filter(|n| (1..=24).contains(n))?;
                VIRTUAL_KEY(VK_F1.0 + n - 1)
            }
        })
    }

    /// What a key of the settings is to the system.
    pub fn code(text: &str) -> Option<Code> {
        let mut parts: Vec<&str> = text.split('+').collect();
        let key = parts.pop()?;
        let mut held = HOT_KEY_MODIFIERS(0);
        for part in parts {
            held |= match part {
                "Ctrl" => MOD_CONTROL,
                "Alt" => MOD_ALT,
                "Shift" => MOD_SHIFT,
                "Meta" => MOD_WIN,
                _ => return None,
            };
        }
        let key = match place(key) {
            // SAFETY: a plain query.
            Some(scan) => unsafe { MapVirtualKeyW(scan, MAPVK_VSC_TO_VK) },
            None => u32::from(named(key)?.0),
        };
        (key != 0).then_some(Code { held, key })
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn every_key_the_settings_can_record_is_one_of_the_system() {
            let named = [
                "Tab",
                "Enter",
                "Space",
                "Backspace",
                "Delete",
                "Insert",
                "Home",
                "End",
                "PageUp",
                "PageDown",
                "Escape",
                "Left",
                "Right",
                "Up",
                "Down",
                "F1",
                "F24",
            ];
            let written = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789,./\\;'[]-=`";
            let all: Vec<String> = named.iter().map(|key| key.to_string()).chain(written.chars().map(String::from)).collect();
            for key in &all {
                assert!(code(&format!("Ctrl+Shift+{key}")).is_some(), "{key}");
            }
            let mut scans: Vec<u32> = written.chars().map(|key| place(&key.to_string()).unwrap()).collect();
            scans.sort_unstable();
            scans.dedup();
            assert_eq!(scans.len(), written.len());
            for wrong in ["", "Ctrl+", "Hyper+J", "Ctrl+F25", "Ctrl+Mouse"] {
                assert_eq!(code(wrong), None, "{wrong}");
            }
        }

        #[test]
        fn the_default_is_the_space_bar_with_alt_and_shift() {
            assert_eq!(code("Alt+Shift+Space"), Some(Code { held: MOD_ALT | MOD_SHIFT, key: 0x20 }));
            // The same place on every keyboard: J, Q and Z may have changed theirs, the digits have not.
            assert_eq!(place("Q"), Some(0x10));
            assert_eq!(code("Ctrl+Alt+Shift+1").map(|code| code.held), Some(MOD_CONTROL | MOD_ALT | MOD_SHIFT));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_key_is_taken_once_and_tried_again_while_another_program_has_it() {
        let key = QuickKey::default();
        let space = || Some("Alt+Shift+Space".to_string());
        assert_eq!(key.wants(None, |_| unreachable!("nobody wants one")), None);
        assert_eq!(key.wants(space(), |wanted| wanted == Some("Alt+Shift+Space")), None);
        assert_eq!(key.wants(space(), |_| unreachable!("it is ours")), None);
        assert_eq!(key.wants(Some("Ctrl+Shift+J".into()), |_| false), Some(true));
        assert!(key.is_taken());
        assert_eq!(key.wants(Some("Ctrl+Shift+J".into()), |_| false), None, "told already");
        assert_eq!(key.wants(Some("Ctrl+Shift+J".into()), |_| true), Some(false), "the other program is gone");
        key.wants(Some("Ctrl+Shift+K".into()), |_| false);
        assert_eq!(key.wants(None, |wanted| wanted.is_none()), Some(false), "switched off");
        assert!(!key.is_taken());
    }
}
