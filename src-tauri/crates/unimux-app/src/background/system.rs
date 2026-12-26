//! Where the background reaches the system: the icon next to the clock, the start with the system, the battery and the request
//! that keeps the computer awake. An offscreen check run and the tests get the [`Recorder`]: nothing of it happens.

use std::sync::Arc;

use parking_lot::Mutex;
use unimux_platform::autostart::{self, Place, Start};
use unimux_platform::power::{self, Power};

use super::tray::Entry;
use crate::context::AppContext;

/// What the icon shows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Look {
    pub entries: Vec<(Entry, String)>,
    pub tooltip: String,
    pub is_marked: bool,
}

pub trait System: Send + Sync {
    fn power(&self) -> Power;
    /// `None` lets go; the text is what the system shows as the reason.
    fn keep_awake(&self, reason: Option<&str>) -> Result<(), String>;
    /// Whether this unimux may start with the system: an installed one, where no policy forbids it.
    fn may_start(&self) -> bool;
    fn start(&self) -> Start;
    fn set_start(&self, on: bool) -> Result<(), String>;
    /// Points an entry of an older place at this app.
    fn correct_start(&self) -> Result<bool, String>;
    /// Shows the icon with `look`, or takes it away. False when the system has no place for one. On the main thread.
    fn tray(&self, ctx: &Arc<AppContext>, look: Option<&Look>) -> bool;
}

#[derive(Default)]
pub struct RealSystem {
    awake: Mutex<Option<power::Awake>>,
    #[cfg(windows)]
    tray: Mutex<icon::Icon>,
}

impl System for RealSystem {
    fn power(&self) -> Power {
        power::read()
    }

    fn keep_awake(&self, reason: Option<&str>) -> Result<(), String> {
        let mut awake = self.awake.lock();
        match reason {
            Some(reason) if awake.is_none() => *awake = Some(power::Awake::hold(reason)?),
            Some(_) => {}
            None => *awake = None,
        }
        Ok(())
    }

    fn may_start(&self) -> bool {
        unimux_core::PACKAGED && autostart::is_allowed()
    }

    fn start(&self) -> Start {
        autostart::read(&Place::of_system())
    }

    fn set_start(&self, on: bool) -> Result<(), String> {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        autostart::set(&Place::of_system(), on.then_some(exe.as_path()))
    }

    fn correct_start(&self) -> Result<bool, String> {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        autostart::correct(&Place::of_system(), &exe)
    }

    #[cfg(windows)]
    fn tray(&self, ctx: &Arc<AppContext>, look: Option<&Look>) -> bool {
        self.tray.lock().show(ctx, look)
    }

    /// The Dock has the icon already.
    #[cfg(not(windows))]
    fn tray(&self, _ctx: &Arc<AppContext>, _look: Option<&Look>) -> bool {
        true
    }
}

#[cfg(windows)]
mod icon {
    use tauri::image::Image;
    use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
    use tauri::{AppHandle, Wry};
    use windows::Win32::UI::WindowsAndMessaging::{FindWindowW, GetSystemMetrics, SM_CXSMICON};
    use windows::core::w;

    use super::super::tray::{Entry, Picture};
    use super::*;

    const ICON: Image<'static> = tauri::include_image!("../../../resources/icon-64.png");

    /// Made once; Tauri keeps every icon it ever made, so it is hidden and shown again.
    #[derive(Default)]
    pub struct Icon {
        made: Option<TrayIcon>,
        shown: Option<Look>,
    }

    /// The icon in the size this screen wants.
    fn picture(is_marked: bool) -> Image<'static> {
        // SAFETY: it takes and changes nothing.
        let size = unsafe { GetSystemMetrics(SM_CXSMICON) }.clamp(16, 64) as u32;
        let plain = Picture { size: ICON.width(), rgba: ICON.rgba().to_vec() }.scaled(size);
        let picture = if is_marked { plain.marked() } else { plain };
        Image::new_owned(picture.rgba, size, size)
    }

    fn menu(app: &AppHandle, look: &Look) -> tauri::Result<Menu<Wry>> {
        let menu = Menu::new(app)?;
        for (entry, text) in &look.entries {
            // "&" would underline a letter.
            let text = text.replace('&', "&&");
            match entry {
                Entry::Line => menu.append(&PredefinedMenuItem::separator(app)?)?,
                Entry::Dock(on) | Entry::Island(on) => {
                    menu.append(&CheckMenuItem::with_id(app, entry.id(), text, true, *on, None::<&str>)?)?;
                }
                _ => menu.append(&MenuItem::with_id(app, entry.id(), text, true, None::<&str>)?)?,
            }
        }
        Ok(menu)
    }

    fn make(ctx: &Arc<AppContext>, app: &AppHandle, look: &Look) -> tauri::Result<TrayIcon> {
        let (chosen, clicked) = (ctx.clone(), ctx.clone());
        TrayIconBuilder::with_id("unimux")
            .icon(picture(look.is_marked))
            .tooltip(&look.tooltip)
            .menu(&menu(app, look)?)
            .show_menu_on_left_click(false)
            .on_menu_event(move |_, event| super::super::chosen(&chosen, event.id().as_ref()))
            .on_tray_icon_event(move |_, event| {
                let is_open =
                    matches!(event, TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. });
                if is_open {
                    super::super::show(&clicked);
                }
            })
            .build(app)
    }

    /// An icon that Windows did not take is still "made": it waits for the taskbar to come. Without one nobody can see it.
    fn has_taskbar() -> bool {
        // SAFETY: a class name that ends with a zero.
        unsafe { FindWindowW(w!("Shell_TrayWnd"), None) }.is_ok()
    }

    impl Icon {
        pub fn show(&mut self, ctx: &Arc<AppContext>, look: Option<&Look>) -> bool {
            let Some(app) = ctx.app() else { return false };
            if self.shown.as_ref() == look {
                return look.is_none() || has_taskbar();
            }
            let result = match (look, &self.made) {
                (None, None) => Ok(()),
                (None, Some(icon)) => icon.set_visible(false),
                (Some(look), None) => make(ctx, app, look).map(|icon| self.made = Some(icon)),
                (Some(look), Some(icon)) => self.change(app, icon, look),
            };
            if let Err(e) = result {
                ctx.crash.warn(&format!("tray icon: {e}"));
                return false;
            }
            self.shown = look.cloned();
            look.is_none() || has_taskbar()
        }

        /// Only what is new: a menu that is open while its entries change would close.
        fn change(&self, app: &AppHandle, icon: &TrayIcon, look: &Look) -> tauri::Result<()> {
            let old = self.shown.as_ref();
            if old.is_none_or(|old| old.entries != look.entries) {
                icon.set_menu(Some(menu(app, look)?))?;
            }
            if old.is_none_or(|old| old.is_marked != look.is_marked) {
                icon.set_icon(Some(picture(look.is_marked)))?;
            }
            if old.is_none_or(|old| old.tooltip != look.tooltip) {
                icon.set_tooltip(Some(&look.tooltip))?;
            }
            if old.is_none() { icon.set_visible(true) } else { Ok(()) }
        }
    }
}

/// Keeps what the background asked for, and answers what a test says.
#[derive(Default)]
pub struct Recorder(Mutex<Recorded>);

#[derive(Debug, Clone)]
pub struct Recorded {
    pub power: Power,
    pub start: Start,
    pub may_start: bool,
    pub has_place: bool,
    pub awake: Option<String>,
    pub look: Option<Look>,
}

impl Default for Recorded {
    fn default() -> Self {
        Self {
            power: Power { on_mains: true, has_battery: false },
            start: Start::Off,
            may_start: true,
            has_place: true,
            awake: None,
            look: None,
        }
    }
}

impl Recorder {
    #[cfg_attr(not(any(test, feature = "test-bridge")), allow(dead_code))]
    pub fn now(&self) -> Recorded {
        self.0.lock().clone()
    }

    #[cfg_attr(not(any(test, feature = "test-bridge")), allow(dead_code))]
    pub fn change(&self, f: impl FnOnce(&mut Recorded)) {
        f(&mut self.0.lock());
    }
}

impl System for Recorder {
    fn power(&self) -> Power {
        self.0.lock().power
    }

    fn keep_awake(&self, reason: Option<&str>) -> Result<(), String> {
        self.0.lock().awake = reason.map(str::to_string);
        Ok(())
    }

    fn may_start(&self) -> bool {
        self.0.lock().may_start
    }

    fn start(&self) -> Start {
        self.0.lock().start
    }

    fn set_start(&self, on: bool) -> Result<(), String> {
        self.0.lock().start = if on { Start::On } else { Start::Off };
        Ok(())
    }

    fn correct_start(&self) -> Result<bool, String> {
        Ok(false)
    }

    fn tray(&self, _ctx: &Arc<AppContext>, look: Option<&Look>) -> bool {
        let mut now = self.0.lock();
        now.look = look.cloned();
        look.is_none() || now.has_place
    }
}
