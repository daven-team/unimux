//! Check build only: a script holds the views of the dock and the island, reads what their pages said, and looks at the
//! windows (`test_bridge` op `desk`).

use parking_lot::Mutex;
use serde_json::{Value, json};
use unimux_ipc::IpcError;
use unimux_platform::screen::{Monitor, Rect};

use super::life::Kind;
use super::life::{Order, Views};

#[derive(Default)]
pub struct Test {
    held: Mutex<Option<Views>>,
    words: Mutex<Vec<Value>>,
    orders: Mutex<Vec<String>>,
    sky: Mutex<Value>,
    /// The rows of the menus that would have opened, and which row the next one picks. A menu of the system waits for a real
    /// mouse, so a check build off the desktop of the user opens none.
    menus: Mutex<Vec<Value>>,
    changes: Mutex<Vec<Value>>,
    pick: Mutex<Option<Option<usize>>>,
    /// Whether the pill of the control counts as seen.
    pub is_control_up: std::sync::atomic::AtomicBool,
}

impl Test {
    pub fn held(&self) -> Option<Views> {
        self.held.lock().clone()
    }

    /// `{ dock?, island? }` as in src/shared/desk.ts, or null to give the word back to the models. `island`: that of the main
    /// display, or a list with one for every display.
    pub fn hold(&self, views: &Value) -> Result<(), String> {
        let read = |key: &str| views.get(key).filter(|view| !view.is_null()).cloned();
        let views = if views.is_null() {
            None
        } else {
            let islands = match read("island") {
                Some(Value::Array(all)) => all,
                one => one.into_iter().collect(),
            };
            let mut islands = islands.into_iter().map(|view| serde_json::from_value(view).map_err(|e| e.to_string()));
            Some(Views {
                dock: read("dock").map(serde_json::from_value).transpose().map_err(|e| e.to_string())?,
                islands: [islands.next().transpose()?, islands.next().transpose()?, islands.next().transpose()?],

                ..Views::default()
            })
        };
        *self.held.lock() = views;
        Ok(())
    }

    /// Changes what the desktop looks like: `monitors`, each with `at`, `work` (`x, y, width, height`, the same without) and
    /// `scale`, the first one the main one; `scale` for every screen; `top`: the highest window is in front and nobody locked
    /// the computer, for a run on a desktop of its own, where Windows says neither, unless `locked`, `presenting` or `game` say so.
    /// `shell`: this process plays the windows of the system. Without `monitors` such a run has the main display alone, whatever
    /// stands on the desk.
    pub fn paint(&self, sky: &mut super::life::Sky) {
        let told = self.sky.lock();
        if let Some(all) = told["monitors"].as_array() {
            let made = all.iter().enumerate().filter_map(|(n, one)| {
                let rect = |key: &str| {
                    let at = one[key].as_array()?;
                    let [x, y, width, height] = [0, 1, 2, 3].map(|n| at.get(n).and_then(Value::as_f64).unwrap_or_default());
                    Some(Rect::new(x, y, width, height))
                };
                let bounds = rect("at")?;
                let scale = one["scale"].as_f64().unwrap_or(1.0);
                let name = one["name"].as_str().map_or_else(|| format!("made-{n}"), str::to_string);
                Some(Monitor { name, bounds, work_area: rect("work").unwrap_or(bounds), scale, primary: n == 0 })
            });
            sky.monitors = made.collect();
        } else if told["top"] == true {
            sky.monitors.retain(|monitor| monitor.primary);
        }
        if let Some(scale) = told["scale"].as_f64() {
            sky.monitors.iter_mut().for_each(|monitor| monitor.scale = scale);
        }
        if told["top"] == true {
            sky.front = sky.windows.first().copied();
            let is = |what: &str| told[what] == true;
            (sky.is_locked, sky.is_presenting, sky.is_game) = (is("locked"), is("presenting"), is("game"));
        }
    }

    /// `idle`: for how many ms nobody typed or clicked.
    pub fn since_input(&self) -> Option<i64> {
        self.sky.lock()["idle"].as_i64()
    }

    /// On a desktop of its own Windows does not say whose window is in front: a script does.
    pub fn is_in_front(&self) -> Option<bool> {
        let told = self.sky.lock();
        (told["top"] == true).then(|| told["mine"] == true)
    }

    /// `Some`: a script answers for the menu.
    pub fn menu(&self, rows: &[Option<String>]) -> Option<Option<usize>> {
        let pick = self.pick.lock().take()?;
        self.menus.lock().push(json!(rows));
        Some(pick)
    }

    pub fn heard(&self, label: &str, word: &str) {
        self.words.lock().push(json!({ "from": label, "word": serde_json::from_str::<Value>(word).unwrap_or_default() }));
    }

    pub fn ordered(&self, order: &Order) {
        let line = match order {
            Order::Build(kind, _) => format!("build {}", kind.label()),
            Order::Show(kind, _) => format!("show {}", kind.label()),
            Order::Leave(kind) => format!("leave {}", kind.label()),
            Order::Hide(kind) => format!("hide {}", kind.label()),
            Order::Destroy(kind) => format!("destroy {}", kind.label()),
            Order::Watch(on) => format!("watch {on}"),
        };
        self.orders.lock().push(line);
    }

    /// What came or went, and why.
    pub fn changed(&self, change: &super::life::Change) {
        self.changes
            .lock()
            .push(json!({ "from": change.kind.label(), "isThere": change.is_there, "why": format!("{:?}", change.why) }));
    }

    /// What was said and ordered since the last call.
    pub fn take(&self) -> Value {
        json!({
            "words": std::mem::take(&mut *self.words.lock()),
            "orders": std::mem::take(&mut *self.orders.lock()),
            "menus": std::mem::take(&mut *self.menus.lock()),
            "changes": std::mem::take(&mut *self.changes.lock()),
        })
    }
}

/// `{ hold: { dock?, island? } }`, `{ sky: { monitors?, scale?, top?, mine?, idle? } }` (`mine`:
/// a window of unimux is in front), `{ pick: row | null }`
/// (the next menu does not open: this row of it is picked, or none), `{ take: true }`, `{ look: true }`, `{ run: "dock" | "island" | "island-1" | "island-2", script }`, `{ chat: true | false }`
/// and `{ quick: true }` (the key for a quick question is pressed).
pub async fn bridge(
    app: &tauri::AppHandle,
    ctx: &std::sync::Arc<crate::context::AppContext>,
    args: &Value,
) -> Result<Value, IpcError> {
    use tauri::Manager;
    let fail = |why: String| IpcError::failed("test_bridge", why);
    /// Asks on the UI thread.
    async fn on_ui<T: Send + 'static>(
        app: &tauri::AppHandle,
        f: impl FnOnce(tokio::sync::oneshot::Sender<T>) + Send + 'static,
    ) -> Option<T> {
        let (tell, told) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || f(tell)).ok()?;
        tokio::time::timeout(std::time::Duration::from_secs(5), told).await.ok()?.ok()
    }
    if let Some(views) = args.get("hold") {
        ctx.desk.test.hold(views).map_err(fail)?;
        ctx.desk.held();
        return Ok(Value::Null);
    }
    if let Some(sky) = args.get("sky") {
        *ctx.desk.test.sky.lock() = sky.clone();
        #[cfg(windows)]
        if let Some(process) = sky.get("shell").and_then(Value::as_u64) {
            super::native_win::STAND_IN.store(process as u32, std::sync::atomic::Ordering::Release);
        }
        ctx.desk.held();
        return Ok(Value::Null);
    }
    if let Some(row) = args.get("pick") {
        *ctx.desk.test.pick.lock() = Some(row.as_u64().map(|row| row as usize));
        return Ok(Value::Null);
    }
    if args.get("take").is_some() {
        return Ok(ctx.desk.test.take());
    }
    if let Some(kind) = args.get("run").and_then(Value::as_str) {
        let is_named = |one: &Kind| one.label().strip_prefix("desk-") == Some(kind);
        let Some(kind) = Kind::ALL.into_iter().find(is_named) else { return Err(fail(format!("no window {kind}"))) };
        let script = args.get("script").and_then(Value::as_str).unwrap_or("null").to_string();
        let answer = on_ui(app, move |tell| super::window::run(kind, &script, move |answer| drop(tell.send(answer)))).await;
        return Ok(answer.and_then(|answer| serde_json::from_str(&answer).ok()).unwrap_or_default());
    }
    if let Some(open) = args.get("chat").and_then(Value::as_bool) {
        if open {
            let window = super::chat_window::ensure(app, ctx).map_err(|e| fail(e.to_string()))?;
            if ctx.overrides.offscreen {
                crate::windows::show_offscreen(&window);
            }
        } else if let Some(window) = app.get_webview_window(unimux_ipc::guard::DESK_CHAT) {
            let _ = window.destroy();
        }
        return Ok(Value::Null);
    }
    if args.get("quick").is_some() {
        super::quick_key::pressed(ctx);
        return Ok(Value::Null);
    }
    let look = |tell: tokio::sync::oneshot::Sender<Value>| {
        let all = Kind::ALL.map(|kind| (kind.label().trim_start_matches("desk-").to_string(), super::window::look(kind)));
        let _ = tell.send(all.into_iter().collect::<serde_json::Map<_, _>>().into());
    };
    let mut all = on_ui(app, look).await.unwrap_or_default();
    all["controlUp"] = json!(ctx.desk.test.is_control_up.load(std::sync::atomic::Ordering::Acquire));
    all["quickKey"] = json!(ctx.desk.quick_key.key());
    Ok(all)
}
