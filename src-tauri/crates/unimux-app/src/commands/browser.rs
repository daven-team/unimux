//! `window.mc.browser`: the panel with the browser beside a chat. The guard lets the main window through and nobody else.
//!
//! What is asked about a browser that is not there answers nothing, and does nothing: a panel may be a moment late. Only what
//! would say something wrong with that, a page that did not open and data that is still there, is an error.

use std::sync::Arc;

use serde::Deserialize;
use serde_json::{Value, json};
use unimux_browser::engine::Place;
use unimux_browser::{BrowserError, Browsers, Keys};
use unimux_ipc::{Call, IpcError, Reply, RouterBuilder, binary};

use crate::context::AppContext;

/// The chat a call is about, always its first argument.
fn thread(call: &Call) -> Result<String, IpcError> {
    call.arg(0).as_str().filter(|id| !id.is_empty()).map(String::from).ok_or_else(|| call.fail("a chat is needed"))
}

/// Why there is no browser, for the user; `None` with the switch off.
fn browsers(ctx: &AppContext) -> Result<Arc<Browsers>, BrowserError> {
    crate::browser::of(ctx).ok_or(BrowserError::Off)?.browsers().cloned()
}

/// `BrowserPlace` in src/shared/browser.ts, in CSS pixels.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Shown {
    thread_id: String,
    rect: Option<Rect>,
    scale: f64,
    radius: f64,
    holes: Vec<Rect>,
}

#[derive(Deserialize)]
struct Rect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Shown {
    /// In pixels of the screen. An edge is rounded and not a width, so two things side by side stay so.
    fn place(&self) -> Option<Place> {
        let scale = Some(self.scale).filter(|scale| scale.is_finite() && *scale > 0.0)?;
        let pixels = |rect: &Rect| {
            let at = |edge: f64| (edge * scale).round() as i32;
            let (x, y) = (at(rect.x), at(rect.y));
            [x, y, at(rect.x + rect.width).saturating_sub(x), at(rect.y + rect.height).saturating_sub(y)]
        };
        let [x, y, width, height] = pixels(self.rect.as_ref()?);
        let holes = self.holes.iter().map(pixels).filter(|[_, _, width, height]| *width > 0 && *height > 0).collect();
        (width > 0 && height > 0).then(|| Place {
            x,
            y,
            width,
            height,
            scale,
            radius: (self.radius * scale).round() as i32,
            holes,
        })
    }
}

/// `BrowserKeys` of src/shared/browser.ts.
#[derive(Deserialize)]
struct Pressed {
    key: u16,
    ctrl: bool,
    alt: bool,
    shift: bool,
}

impl Pressed {
    fn keys(self) -> Keys {
        let Self { key, ctrl, alt, shift } = self;
        Keys { key, ctrl, alt, shift }
    }
}

pub fn register(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    // What only changes something: without a browser there is nothing to change.
    type Act = fn(&Browsers, &str);
    let acts: [(&str, Act); 4] = [
        ("browser:take", Browsers::take),
        ("browser:giveBack", Browsers::give_back),
        ("browser:stop", |browsers, thread| browsers.stop(&unimux_browser::browsers::actor_of(thread))),
        ("browser:close", Browsers::close),
    ];
    for (channel, act) in acts {
        let ctx = ctx.clone();
        r.invoke(channel, move |call| {
            let ctx = ctx.clone();
            async move {
                let thread = thread(&call)?;
                if let Ok(browsers) = browsers(&ctx) {
                    act(&browsers, &thread);
                }
                Ok(Value::Null)
            }
        });
    }
    let c = ctx.clone();
    r.invoke("browser:view", move |call| {
        let ctx = c.clone();
        async move {
            let thread = thread(&call)?;
            Ok(browsers(&ctx).ok().and_then(|browsers| browsers.view(&thread)).map_or(Value::Null, |view| json!(view)))
        }
    });
    let c = ctx.clone();
    r.invoke("browser:open", move |call| {
        let ctx = c.clone();
        async move {
            let (thread, address) = (thread(&call)?, call.arg(1).as_str().unwrap_or_default().to_string());
            let opened = async { browsers(&ctx)?.open(&thread, &address, call.arg(2) == &json!(true)).await };
            opened.await.map(|view| json!(view)).map_err(|why| call.fail(why.for_agent()))
        }
    });
    let c = ctx.clone();
    r.invoke("browser:go", move |call| {
        let ctx = c.clone();
        async move {
            let thread = thread(&call)?;
            if let Ok(browsers) = browsers(&ctx) {
                // It says itself what became of it.
                _ = browsers.go(&thread, call.arg(1).as_str().unwrap_or_default()).await;
            }
            Ok(Value::Null)
        }
    });
    let c = ctx.clone();
    r.invoke("browser:tab", move |call| {
        let ctx = c.clone();
        async move {
            let thread = thread(&call)?;
            let id = call.arg(1).as_u64().and_then(|id| u32::try_from(id).ok());
            if let (Ok(browsers), Some(id)) = (browsers(&ctx), id) {
                _ = match call.arg(2).as_str() {
                    Some("show") => browsers.show_tab(&thread, id).await,
                    Some("close") => browsers.close_tab(&thread, id),
                    _ => Ok(()),
                };
            }
            Ok(Value::Null)
        }
    });
    let c = ctx.clone();
    r.invoke_reply("browser:still", move |call| {
        let ctx = c.clone();
        async move {
            let thread = thread(&call)?;
            let still = match browsers(&ctx) {
                Ok(browsers) => browsers.still(&thread).await,
                Err(_) => None,
            };
            Ok(still.map_or(Reply::Json(Value::Null), |jpeg| Reply::Binary {
                value: json!({ "jpeg": binary::part(0) }),
                parts: vec![jpeg],
            }))
        }
    });
    let c = ctx.clone();
    r.invoke("browser:steps", move |call| {
        let ctx = c.clone();
        async move {
            let thread = thread(&call)?;
            let Ok(browsers) = browsers(&ctx) else { return Ok(json!([])) };
            let steps = tokio::task::spawn_blocking(move || browsers.steps(&thread)).await;
            Ok(json!(steps.unwrap_or_default()))
        }
    });
    let c = ctx.clone();
    r.invoke("browser:clear", move |call| {
        let ctx = c.clone();
        async move {
            let cleared = async { browsers(&ctx)?.clear().await };
            cleared.await.map(|()| Value::Null).map_err(|why| call.fail(why.for_agent()))
        }
    });
    let c = ctx.clone();
    r.send("browser:place", move |call| {
        let ctx = c.clone();
        async move {
            if let (Ok(browsers), Ok(shown)) = (browsers(&ctx), Shown::deserialize(call.arg(0))) {
                browsers.place(&shown.thread_id, shown.place());
            }
        }
    });
    let c = ctx.clone();
    r.send("browser:shortcuts", move |call| {
        let ctx = c.clone();
        async move {
            if let (Some(service), Ok(keys)) = (crate::browser::of(&ctx), Vec::<Pressed>::deserialize(call.arg(0))) {
                service.keep_shortcuts(keys.into_iter().map(Pressed::keys).collect());
            }
        }
    });
    let c = ctx.clone();
    r.send("browser:focus", move |call| {
        let ctx = c.clone();
        async move {
            if let (Ok(browsers), Some(thread)) = (browsers(&ctx), call.arg(0).as_str()) {
                browsers.focus(thread, false);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use unimux_core::dev_overrides::DevOverrides;
    use unimux_ipc::Caller;

    use super::*;

    /// With the switch and without it: there is no browser, and nobody is told that there was one.
    #[tokio::test]
    async fn a_browser_that_is_not_there_answers_nothing_and_opens_nothing() {
        for features in [None, Some("agentBrowser=off".to_string())] {
            let state = json!({ "version": 1, "projects": [] });
            let overrides = DevOverrides { features, ..Default::default() };
            let (_dir, ctx, router) = crate::cells::test_ctx_with(overrides, state);
            let call = |channel: &str, args: Vec<Value>| {
                router.invoke(Call::new(channel, Caller::new("main", "http://tauri.localhost/index.html"), args))
            };
            for channel in ["view", "go", "tab", "still", "take", "giveBack", "stop", "close"] {
                let channel = format!("browser:{channel}");
                assert_eq!(call(&channel, vec![json!("t1")]).await.unwrap(), Value::Null.into(), "{channel}");
                assert!(call(&channel, vec![]).await.is_err(), "{channel}");
            }
            assert_eq!(call("browser:steps", vec![json!("t1")]).await.unwrap(), json!([]).into());
            assert!(call("browser:open", vec![json!("t1"), json!("example.com"), json!(false)]).await.is_err());
            assert!(call("browser:clear", vec![]).await.is_err());
            ctx.saver.stop();
        }
    }

    #[test]
    fn a_place_is_told_in_pixels_of_the_screen() {
        let shown = |rect: Value| {
            let holes = json!([{ "x": 10, "y": 0, "width": 0.4, "height": 5 }, { "x": 1, "y": 2, "width": 3, "height": 4 }]);
            let place = json!({ "threadId": "t", "rect": rect, "scale": 1.5, "radius": 8, "holes": holes });
            Shown::deserialize(&place).unwrap().place()
        };
        let place = shown(json!({ "x": 10.5, "y": 20, "width": 301, "height": 200 })).unwrap();
        assert_eq!((place.x, place.y, place.width, place.height, place.radius), (16, 30, 451, 300, 12));
        assert_eq!(place.holes, [[15, 0, 1, 8], [2, 3, 4, 6]]);
        assert_eq!(shown(Value::Null), None);
        assert_eq!(shown(json!({ "x": 0, "y": 0, "width": 0, "height": 5 })), None);
    }
}
