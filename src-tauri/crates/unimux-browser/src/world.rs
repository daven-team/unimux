//! The frames of a page, and `page.js` in each of them: a world of its own, so the scripts of the page neither see nor change
//! what is asked there.

use std::sync::Arc;
use std::sync::atomic::AtomicU32;

use serde::Deserialize;
use serde_json::{Value, json};
use url::Url;

use crate::cdp::{Cdp, CdpError};
use crate::site::Site;

const PAGE: &str = include_str!("page.js");
/// The name of the world. The engine has one called `unimux` for the keys of the user.
const WORLD: &str = "unimux-agent";
const CALL: &str = "function (name, args) { return this[name](...args); }";

/// A frame of another site, which speaks for itself.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Attached {
    pub session: String,
    /// The session of the page around it.
    pub around: String,
}

/// One frame of a page, the page itself first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    pub session: String,
    pub id: String,
    /// Another one for each document that opens in it.
    pub document: String,
    pub url: String,
    origin: String,
    /// The session of the page around it; `None`: it is the page itself.
    pub around: Option<String>,
}

impl Frame {
    /// `None`: an empty page, or one that belongs to nobody. A page that another one wrote has the site of that one.
    pub fn site(&self) -> Option<Site> {
        let of = |url: &str| Url::parse(url).ok().and_then(|url| Site::of(&url));
        of(&self.url).or_else(|| of(&self.origin))
    }
}

fn collect(session: &str, tree: &Value, around: Option<&str>, all: &mut Vec<Frame>) {
    let text = |key: &str| tree["frame"][key].as_str().unwrap_or_default().to_string();
    let id = text("id");
    if id.is_empty() {
        return;
    }
    all.push(Frame {
        session: session.into(),
        id,
        document: text("loaderId"),
        url: text("url"),
        origin: text("securityOrigin"),
        around: around.map(String::from),
    });
    for child in tree["childFrames"].as_array().into_iter().flatten() {
        collect(session, child, Some(session), all);
    }
}

/// Every frame there is. A frame of another site that went meanwhile is left out; without the page itself it is an error.
pub async fn frames(cdp: &dyn Cdp, attached: &[Attached]) -> Result<Vec<Frame>, CdpError> {
    let mut all = Vec::new();
    let tree = cdp.call("", "Page.getFrameTree", json!({})).await?;
    collect("", &tree["frameTree"], None, &mut all);
    if all.is_empty() {
        return Err(CdpError::Failed("no page".into()));
    }
    for Attached { session, around } in attached {
        match cdp.call(session, "Page.getFrameTree", json!({})).await {
            Ok(tree) => collect(session, &tree["frameTree"], Some(around), &mut all),
            Err(CdpError::Closed) => return Err(CdpError::Closed),
            Err(_) => {}
        }
    }
    Ok(all)
}

/// `page.js` in one document.
pub struct World {
    cdp: Arc<dyn Cdp>,
    pub frame: Frame,
    /// Until which time of the user it knows what they may have filled in ([`crate::page::Page::is_back`]).
    pub period: AtomicU32,
    /// Known to nobody else and good for this document alone: a call in it after another one opened is an error.
    object: String,
}

fn object_of(answer: &Value) -> Result<Option<String>, CdpError> {
    if let Some(why) = answer.get("exceptionDetails") {
        let why = why["exception"]["description"].as_str().or_else(|| why["text"].as_str()).unwrap_or("an exception");
        return Err(CdpError::Failed(why.chars().take(500).collect()));
    }
    Ok(answer["result"]["objectId"].as_str().map(String::from))
}

impl World {
    pub async fn open(cdp: Arc<dyn Cdp>, frame: &Frame) -> Result<Self, CdpError> {
        let failed = |why: &str| CdpError::Failed(why.into());
        let world = json!({ "frameId": frame.id, "worldName": WORLD });
        let made = cdp.call(&frame.session, "Page.createIsolatedWorld", world).await?;
        let context = made["executionContextId"].as_i64().ok_or_else(|| failed("no world"))?;
        let answer = cdp.call(&frame.session, "Runtime.evaluate", json!({ "expression": PAGE, "contextId": context })).await?;
        let object = object_of(&answer)?.ok_or_else(|| failed("no page.js"))?;
        // The number of a world may belong to a page that opened meanwhile, and then this ran among its scripts.
        let tree = cdp.call(&frame.session, "Page.getFrameTree", json!({})).await?;
        let mut now = Vec::new();
        collect(&frame.session, &tree["frameTree"], None, &mut now);
        if !now.iter().any(|one| one.id == frame.id && one.document == frame.document) {
            return Err(failed("another document"));
        }
        let world = Self { cdp, frame: frame.clone(), period: AtomicU32::new(0), object };
        world.open_closed().await?;
        Ok(world)
    }

    /// Shadow roots that the page keeps to itself: the user sees what is in them, so the agent does too.
    pub async fn open_closed(&self) -> Result<(), CdpError> {
        let count = self.call("closedHosts", json!([])).await?.as_u64().unwrap_or(0);
        for i in 0..count {
            let Some(host) = self.object("host", json!([i])).await? else { continue };
            let node =
                self.cdp.call(&self.frame.session, "DOM.describeNode", json!({ "objectId": host, "pierce": true })).await?;
            let root =
                node["node"]["shadowRoots"].as_array().into_iter().flatten().find(|root| root["shadowRootType"] == "closed");
            let Some(root) = root.and_then(|root| root["backendNodeId"].as_i64()) else { continue };
            let Some(root) = self.object_of_node(root).await? else { continue };
            let adopt = "function (host, root) { this.adopt(host, root); }";
            self.run(adopt, json!([{ "objectId": host }, { "objectId": root }]), true).await?;
        }
        Ok(())
    }

    /// A node of this document as an object of this world.
    pub async fn object_of_node(&self, node: i64) -> Result<Option<String>, CdpError> {
        let context = json!({ "frameId": self.frame.id, "worldName": WORLD });
        let made = self.cdp.call(&self.frame.session, "Page.createIsolatedWorld", context).await?;
        let params = json!({ "backendNodeId": node, "executionContextId": made["executionContextId"] });
        let node = self.cdp.call(&self.frame.session, "DOM.resolveNode", params).await?;
        Ok(node["object"]["objectId"].as_str().map(String::from))
    }

    async fn run(&self, function: &str, arguments: Value, by_value: bool) -> Result<Value, CdpError> {
        let params = json!({
            "objectId": self.object, "functionDeclaration": function, "arguments": arguments, "returnByValue": by_value,
        });
        self.cdp.call(&self.frame.session, "Runtime.callFunctionOn", params).await
    }

    /// One function of `page.js`; its answer as a value.
    pub async fn call(&self, name: &str, args: Value) -> Result<Value, CdpError> {
        let mut answer = self.run(CALL, json!([{ "value": name }, { "value": args }]), true).await?;
        object_of(&answer)?;
        Ok(answer["result"]["value"].take())
    }

    /// Waits until the document was drawn, a second at most: before that the browser throws clicks and keys away.
    pub async fn drawn(&self) -> Result<(), CdpError> {
        let params = json!({
            "objectId": self.object, "functionDeclaration": CALL, "returnByValue": true, "awaitPromise": true,
            "arguments": [{ "value": "drawn" }, { "value": [] }],
        });
        self.cdp.call(&self.frame.session, "Runtime.callFunctionOn", params).await.map(drop)
    }

    /// The same without an answer, sent when this returns.
    pub fn send(&self, name: &str) {
        let params = json!({
            "objectId": self.object, "functionDeclaration": CALL, "returnByValue": true,
            "arguments": [{ "value": name }, { "value": [] }],
        });
        drop(self.cdp.call(&self.frame.session, "Runtime.callFunctionOn", params));
    }

    /// The same with an answer that is an object of the page.
    pub async fn object(&self, name: &str, args: Value) -> Result<Option<String>, CdpError> {
        object_of(&self.run(CALL, json!([{ "value": name }, { "value": args }]), false).await?)
    }

    /// `coverOne` of an element that is known by its node.
    pub async fn cover_node(&self, node: i64) -> Result<(), CdpError> {
        let Some(object) = self.object_of_node(node).await? else { return Err(CdpError::Failed("no node".into())) };
        self.run("function (el) { this.coverOne(el); }", json!([{ "objectId": object }]), true).await.map(drop)
    }
}

/// Where a frame lies: the node that shows it, in the session of the page around it, and its box there. `None`: nothing is shown.
pub async fn owner(cdp: &dyn Cdp, frame: &Frame) -> Result<Option<(i64, [f64; 4])>, CdpError> {
    let Some(around) = &frame.around else { return Ok(None) };
    cdp.call(around, "DOM.enable", json!({})).await?;
    let owner = cdp.call(around, "DOM.getFrameOwner", json!({ "frameId": frame.id })).await?;
    let Some(node) = owner["backendNodeId"].as_i64() else { return Ok(None) };
    let shape = match cdp.call(around, "DOM.getBoxModel", json!({ "backendNodeId": node })).await {
        Ok(shape) => shape,
        // It has no box.
        Err(CdpError::Failed(_)) => return Ok(None),
        Err(why) => return Err(why),
    };
    #[derive(Deserialize)]
    struct Model {
        content: Vec<f64>,
    }
    let Ok(Model { content }) = Model::deserialize(&shape["model"]) else { return Ok(None) };
    let &[x, y, right, _, _, bottom, ..] = content.as_slice() else { return Ok(None) };
    Ok(Some((node, [x, y, right - x, bottom - y])))
}

/// The corner of `frame` in the page itself.
pub async fn corner(cdp: &dyn Cdp, frames: &[Frame], frame: &Frame) -> Result<Option<(f64, f64)>, CdpError> {
    let (mut x, mut y, mut at) = (0.0, 0.0, frame);
    for _ in 0..frames.len() {
        let Some(around) = &at.around else { return Ok(Some((x, y))) };
        let Some((_, [left, top, ..])) = owner(cdp, at).await? else { return Ok(None) };
        (x, y) = (x + left, y + top);
        // A box is told from the corner of its whole session, so the frames between are in it already.
        let Some(outer) = frames.iter().find(|one| one.session == *around) else { return Ok(None) };
        at = outer;
    }
    Ok(at.around.is_none().then_some((x, y)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fake::FakeCdp;

    fn frame(id: &str, url: &str) -> Value {
        json!({ "id": id, "loaderId": format!("L{id}"), "url": url, "securityOrigin": "https://opener.test" })
    }

    #[tokio::test]
    async fn the_page_comes_first_and_then_its_frames_also_of_other_sites() {
        let cdp = FakeCdp::default();
        cdp.on("Page.getFrameTree", |session, _| {
            Ok(match session {
                "" => json!({ "frameTree": { "frame": frame("1", "https://a.test/"), "childFrames": [{ "frame": frame("2", "about:blank") }] } }),
                "s" => json!({ "frameTree": { "frame": frame("3", "https://b.test/"), "childFrames": [{ "frame": frame("4", "https://c.test/") }] } }),
                _ => return Err(CdpError::Failed("gone".into())),
            })
        });
        let attached = ["s", "gone"].map(|session| Attached { session: session.into(), around: String::new() });
        let all = frames(&cdp, &attached).await.unwrap();
        let told: Vec<_> = all.iter().map(|one| (one.id.as_str(), one.session.as_str(), one.around.as_deref())).collect();
        assert_eq!(told, [("1", "", None), ("2", "", Some("")), ("3", "s", Some("")), ("4", "s", Some("s"))]);
        // An empty page is of whoever wrote it.
        assert_eq!(all[1].site().unwrap().key(), "https://opener.test");

        cdp.say("DOM.getFrameOwner", json!({ "backendNodeId": 7 }));
        cdp.on("DOM.getBoxModel", |session, _| {
            let x = if session.is_empty() { 100 } else { 10 };
            Ok(json!({ "model": { "content": [x, 20, x + 300, 20, x + 300, 220, x, 220] } }))
        });
        assert_eq!(corner(&cdp, &all, &all[0]).await, Ok(Some((0.0, 0.0))));
        assert_eq!(corner(&cdp, &all, &all[2]).await, Ok(Some((100.0, 20.0))));
        assert_eq!(corner(&cdp, &all, &all[3]).await, Ok(Some((110.0, 40.0))));
        assert_eq!(owner(&cdp, &all[3]).await.unwrap().unwrap().1, [10.0, 20.0, 300.0, 200.0]);
    }

    #[tokio::test]
    async fn a_world_is_not_used_when_another_document_opened_meanwhile() {
        let cdp = Arc::new(FakeCdp::default());
        cdp.say("Page.createIsolatedWorld", json!({ "executionContextId": 5 }));
        cdp.say("Runtime.evaluate", json!({ "result": { "objectId": "o" } }));
        cdp.say("Runtime.callFunctionOn", json!({ "result": { "value": 0 } }));
        cdp.say("Page.getFrameTree", json!({ "frameTree": { "frame": frame("1", "https://a.test/") } }));
        let first = frames(&*cdp, &[]).await.unwrap().remove(0);
        assert!(World::open(cdp.clone(), &first).await.is_ok());
        let other = Frame { document: "older".into(), ..first };
        assert!(World::open(cdp, &other).await.is_err());
    }
}
