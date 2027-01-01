//! How a step is done on a page: a press of the mouse, a key, a picture. Texts and choices are done by `page.js` in one task.
//!
//! A page moves while somebody uses it, and one may want a press to land on something else. So a press is held until the browser
//! itself says that it is on the right element, and let go somewhere else when it is not: then nothing was clicked.

use std::sync::Arc;

use base64::Engine;
use base64::prelude::BASE64_STANDARD as BASE64;
use serde_json::{Value, json};

use crate::action::Key;
use crate::cdp::{Cdp, CdpError};
use crate::limits::MAX_PICTURE;
use crate::world::{Frame, World, corner};

/// What became of a step.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Done {
    Yes,
    /// The element is not there any more.
    Gone,
    /// It is not what the user or the agent was told: a yes was for something else.
    Changed,
    /// Something lies over it, or it cannot be used from here.
    Covered,
    /// The field does not take this text.
    Wrong,
    /// The page moved the keyboard away while it was written: some of it may be in there.
    Lost,
}

impl Done {
    /// What page.js answers.
    pub fn of(word: Option<&str>) -> Self {
        match word {
            Some("done") => Self::Yes,
            Some("gone") => Self::Gone,
            Some("changed") => Self::Changed,
            Some("wrong") => Self::Wrong,
            Some("lost") => Self::Lost,
            _ => Self::Covered,
        }
    }
}

/// Nowhere: a button of the mouse that is let go here clicks nothing.
const AWAY: f64 = -10_000.0;

/// The button of the mouse is down until this is dropped, whatever ends the step.
struct Pressed {
    cdp: Arc<dyn Cdp>,
    is_down: bool,
}

fn mouse(
    cdp: &dyn Cdp,
    kind: &str,
    (x, y): (f64, f64),
    count: u32,
) -> futures::future::BoxFuture<'static, Result<Value, CdpError>> {
    let button = if kind == "mouseMoved" { "none" } else { "left" };
    let is_down = u32::from(kind == "mousePressed");
    let params = json!({ "type": kind, "x": x, "y": y, "button": button, "buttons": is_down, "clickCount": count });
    cdp.call("", "Input.dispatchMouseEvent", params)
}

impl Drop for Pressed {
    fn drop(&mut self) {
        if self.is_down {
            drop(mouse(&*self.cdp, "mouseReleased", (AWAY, AWAY), 1));
        }
    }
}

/// A click on the element with this number, as long as it is what `seal` says. `sent` is called right before the page gets it.
pub async fn click(
    cdp: &Arc<dyn Cdp>,
    frames: &[Frame],
    world: &World,
    number: u32,
    seal: &str,
    double: bool,
    sent: &(dyn Fn() + Sync),
) -> Result<Done, CdpError> {
    let place = async || {
        let point = world.call("point", json!([number, seal])).await?;
        Ok::<_, CdpError>(match (point["x"].as_f64(), point["y"].as_f64()) {
            (Some(x), Some(y)) => Ok((x, y)),
            _ => Err(Done::of(point["why"].as_str())),
        })
    };
    let Some((left, top)) = corner(&**cdp, frames, &world.frame).await? else { return Ok(Done::Covered) };
    let inside = match place().await? {
        Ok(at) => at,
        Err(why) => return Ok(why),
    };
    mouse(&**cdp, "mouseMoved", (inside.0 + left, inside.1 + top), 0).await?;
    // The page has heard of the mouse, so it is looked at once more.
    let (x, y) = match place().await? {
        Ok(at) => at,
        Err(why) => return Ok(why),
    };
    let at = (x + left, y + top);
    for count in 1..=if double { 2 } else { 1 } {
        sent();
        let mut pressed = Pressed { cdp: cdp.clone(), is_down: true };
        mouse(&**cdp, "mousePressed", at, count).await?;
        if world.call("isPressed", json!([number])).await? != true {
            return Ok(if count == 1 { Done::Covered } else { Done::Yes });
        }
        pressed.is_down = false;
        mouse(&**cdp, "mouseReleased", at, count).await?;
    }
    Ok(Done::Yes)
}

/// The code of a key, its number in Windows and the text it writes.
fn code_of(key: Key) -> (&'static str, u32, &'static str) {
    match key {
        Key::Enter => ("Enter", 13, "\r"),
        Key::Tab => ("Tab", 9, ""),
        Key::Escape => ("Escape", 27, ""),
        Key::Backspace => ("Backspace", 8, ""),
        Key::Delete => ("Delete", 46, ""),
        Key::Space => ("Space", 32, " "),
        Key::ArrowUp => ("ArrowUp", 38, ""),
        Key::ArrowDown => ("ArrowDown", 40, ""),
        Key::ArrowLeft => ("ArrowLeft", 37, ""),
        Key::ArrowRight => ("ArrowRight", 39, ""),
        Key::PageUp => ("PageUp", 33, ""),
        Key::PageDown => ("PageDown", 34, ""),
        Key::Home => ("Home", 36, ""),
        Key::End => ("End", 35, ""),
    }
}

/// A key to whatever has the keyboard in the page.
pub async fn press(cdp: &dyn Cdp, key: Key) -> Result<(), CdpError> {
    let (code, number, text) = code_of(key);
    let name = if key == Key::Space { " " } else { code };
    let mut down = json!({
        "type": if text.is_empty() { "rawKeyDown" } else { "keyDown" },
        "key": name, "code": code, "windowsVirtualKeyCode": number, "nativeVirtualKeyCode": number,
    });
    let mut up = down.clone();
    if !text.is_empty() {
        down["text"] = json!(text);
        down["unmodifiedText"] = json!(text);
    }
    up["type"] = json!("keyUp");
    let sent = cdp.call("", "Input.dispatchKeyEvent", down);
    // Goes out in any case: a key that stays down would be pressed again and again.
    let let_go = cdp.call("", "Input.dispatchKeyEvent", up);
    sent.await?;
    let_go.await.map(drop)
}

/// A part of the page in its own pixels.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Area {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// What is seen of the page, as sharp as on the screen.
pub async fn still(cdp: &dyn Cdp) -> Result<Vec<u8>, CdpError> {
    jpeg(cdp, json!({ "format": "jpeg", "quality": 85 })).await
}

/// A JPEG of a part of the page, at most [`MAX_PICTURE`] pixels long. `pixels`: those of the screen for one of the page.
pub async fn picture(cdp: &dyn Cdp, area: Area, pixels: f64, is_beyond: bool) -> Result<Vec<u8>, CdpError> {
    let Area { x, y, width, height } = area;
    let scale = (f64::from(MAX_PICTURE) / (width.max(height) * pixels).max(1.0)).min(1.0);
    let params = json!({
        "format": "jpeg", "quality": 75, "captureBeyondViewport": is_beyond,
        "clip": { "x": x, "y": y, "width": width, "height": height, "scale": scale },
    });
    jpeg(cdp, params).await
}

async fn jpeg(cdp: &dyn Cdp, params: Value) -> Result<Vec<u8>, CdpError> {
    let answer = cdp.call("", "Page.captureScreenshot", params).await?;
    let data = answer["data"].as_str().and_then(|data| BASE64.decode(data).ok()).filter(|data| !data.is_empty());
    data.ok_or_else(|| CdpError::Failed("no picture".into()))
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU32, Ordering::SeqCst};

    use super::*;
    use crate::fake::FakeCdp;
    use crate::world::frames;

    /// A page with one button in the middle, which is pressed when `is_pressed` says so.
    async fn page(is_pressed: impl Fn() -> bool + Send + Sync + 'static) -> (Arc<FakeCdp>, Arc<dyn Cdp>, Vec<Frame>, World) {
        let fake = Arc::new(FakeCdp::default());
        let frame = json!({ "id": "1", "loaderId": "L", "url": "https://a.test/" });
        fake.say("Page.getFrameTree", json!({ "frameTree": { "frame": frame } }));
        fake.say("Page.createIsolatedWorld", json!({ "executionContextId": 5 }));
        fake.say("Runtime.evaluate", json!({ "result": { "objectId": "o" } }));
        fake.on("Runtime.callFunctionOn", move |_, params| {
            let value = match params["arguments"][0]["value"].as_str().unwrap_or_default() {
                "point" if params["arguments"][1]["value"][1] == "same" => json!({ "x": 50, "y": 60 }),
                "point" => json!({ "why": "changed" }),
                "isPressed" => json!(is_pressed()),
                _ => json!(0),
            };
            Ok(json!({ "result": { "value": value } }))
        });
        let cdp: Arc<dyn Cdp> = fake.clone();
        let frames = frames(&*cdp, &[]).await.unwrap();
        let world = World::open(cdp.clone(), &frames[0]).await.unwrap();
        (fake, cdp, frames, world)
    }

    fn events(fake: &FakeCdp) -> Vec<(String, f64)> {
        let calls = fake.calls_of("Input.dispatchMouseEvent");
        calls.iter().map(|call| (call["type"].as_str().unwrap().to_string(), call["x"].as_f64().unwrap())).collect()
    }

    fn told(events: &[(&str, f64)]) -> Vec<(String, f64)> {
        events.iter().map(|(kind, x)| (kind.to_string(), *x)).collect()
    }

    #[tokio::test]
    async fn a_press_is_let_go_on_the_element_and_nowhere_else() {
        let (fake, cdp, frames, world) = page(|| true).await;
        let sent = AtomicU32::new(0);
        let count = || _ = sent.fetch_add(1, SeqCst);
        assert_eq!(click(&cdp, &frames, &world, 1, "same", false, &count).await, Ok(Done::Yes));
        assert_eq!(events(&fake), told(&[("mouseMoved", 50.0), ("mousePressed", 50.0), ("mouseReleased", 50.0)]));
        assert_eq!(sent.load(SeqCst), 1);

        // Something else came under the mouse at the last moment: it is not clicked.
        let (fake, cdp, frames, world) = page(|| false).await;
        assert_eq!(click(&cdp, &frames, &world, 1, "same", false, &|| ()).await, Ok(Done::Covered));
        assert_eq!(events(&fake).last().unwrap(), &("mouseReleased".to_string(), AWAY));

        // Another thing than the user was asked about is not even pressed.
        assert_eq!(click(&cdp, &frames, &world, 1, "other", false, &|| panic!("sent")).await, Ok(Done::Changed));
        assert_eq!(events(&fake).len(), 3);
    }

    #[tokio::test]
    async fn a_step_that_ends_in_the_middle_clicks_nothing() {
        let (fake, cdp, frames, world) = page(|| true).await;
        fake.hold("Input.dispatchMouseEvent");
        let moved = tokio::spawn({
            let (cdp, frames) = (cdp.clone(), frames.clone());
            async move { click(&cdp, &frames, &world, 1, "same", false, &|| ()).await }
        });
        while events(&fake).is_empty() {
            tokio::task::yield_now().await;
        }
        fake.release("Input.dispatchMouseEvent");
        while events(&fake).len() < 2 {
            fake.hold("Runtime.callFunctionOn");
            fake.release("Runtime.callFunctionOn");
            tokio::task::yield_now().await;
        }
        fake.hold("Runtime.callFunctionOn");
        moved.abort();
        _ = moved.await;
        let events = events(&fake);
        // Either it was over already, or the button went up far away.
        assert!(events.len() == 3 && [50.0, AWAY].contains(&events[2].1), "{events:?}");
    }

    #[tokio::test]
    async fn a_key_goes_down_and_up() {
        let fake = FakeCdp::default();
        press(&fake, Key::Enter).await.unwrap();
        press(&fake, Key::Tab).await.unwrap();
        let calls = fake.calls_of("Input.dispatchKeyEvent");
        assert_eq!((&calls[0]["type"], &calls[0]["text"], &calls[1]["type"]), (&json!("keyDown"), &json!("\r"), &json!("keyUp")));
        assert_eq!((&calls[2]["type"], &calls[2]["windowsVirtualKeyCode"]), (&json!("rawKeyDown"), &json!(9)));
        for key in Key::ALL {
            assert!(code_of(*key).1 > 0);
        }
    }

    #[tokio::test]
    async fn a_picture_is_never_larger_than_it_may_be() {
        let fake = FakeCdp::default();
        fake.say("Page.captureScreenshot", json!({ "data": BASE64.encode(b"jpeg") }));
        let area = Area { x: 0.0, y: 100.0, width: 1_000.0, height: 4_000.0 };
        assert_eq!(picture(&fake, area, 1.5, true).await.unwrap(), b"jpeg");
        let scale = fake.calls_of("Page.captureScreenshot")[0]["clip"]["scale"].as_f64().unwrap();
        assert!((scale * 4_000.0 * 1.5 - f64::from(MAX_PICTURE)).abs() < 1.0, "{scale}");
        fake.say("Page.captureScreenshot", json!({}));
        assert!(picture(&fake, area, 1.0, false).await.is_err());
    }
}
