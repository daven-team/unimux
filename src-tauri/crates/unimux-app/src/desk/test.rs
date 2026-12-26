//! Check build only: a script holds the views of the dock and the island, reads what their pages said, and looks at the
//! windows (`test_bridge` op `desk`).

use parking_lot::Mutex;
use serde_json::{Value, json};
use unimux_ipc::IpcError;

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
    pick: Mutex<Option<Option<usize>>>,
}

impl Test {
    pub fn held(&self) -> Option<Views> {
        self.held.lock().clone()
    }

    /// `{ dock?, island? }` as in src/shared/desk.ts, or null to give the word back to the models.
    pub fn hold(&self, views: &Value) -> Result<(), String> {
        let read = |key: &str| views.get(key).filter(|view| !view.is_null()).cloned();
        let views = if views.is_null() {
            None
        } else {
            Some(Views {
                dock: read("dock").map(serde_json::from_value).transpose().map_err(|e| e.to_string())?,
                island: read("island").map(serde_json::from_value).transpose().map_err(|e| e.to_string())?,
                waits: false,
            })
        };
        *self.held.lock() = views;
        Ok(())
    }

    /// Changes what the desktop looks like: `scale` for every screen; `top`: the highest window is in front and nobody locked
    /// the computer, for a run on a desktop of its own, where Windows says neither.
    pub fn paint(&self, sky: &mut super::life::Sky) {
        let told = self.sky.lock();
        if let Some(scale) = told["scale"].as_f64() {
            sky.monitors.iter_mut().for_each(|monitor| monitor.scale = scale);
        }
        if told["top"] == true {
            sky.front = sky.windows.first().copied();
            (sky.away, sky.locked) = (false, false);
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
            Order::Hide(kind) => format!("hide {}", kind.label()),
            Order::Destroy(kind) => format!("destroy {}", kind.label()),
            Order::Watch(on) => format!("watch {on}"),
        };
        self.orders.lock().push(line);
    }

    /// What was said and ordered since the last call.
    pub fn take(&self) -> Value {
        json!({
            "words": std::mem::take(&mut *self.words.lock()),
            "orders": std::mem::take(&mut *self.orders.lock()),
            "menus": std::mem::take(&mut *self.menus.lock()),
        })
    }
}

/// `{ hold: views }`, `{ sky: { scale?, top?, mine?, idle? } }` (counts at the next look; `mine`:
/// a window of unimux is in front), `{ pick: row | null }`
/// (the next menu does not open: this row of it is picked, or none), `{ take: true }`, `{ look: true }`, `{ run: "dock" | "island", script }` and `{ chat: true | false }`.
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
        let kind = if kind == "dock" { Kind::Dock } else { Kind::Island };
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
    let look = |tell: tokio::sync::oneshot::Sender<Value>| {
        let _ = tell.send(json!({ "dock": super::window::look(Kind::Dock), "island": super::window::look(Kind::Island) }));
    };
    Ok(on_ui(app, look).await.unwrap_or_default())
}
