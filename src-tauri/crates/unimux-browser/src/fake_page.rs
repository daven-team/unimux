//! What is on a fake page, for the tests: `page.js` and the browser as a table of elements that a test may change at any moment.

use std::collections::HashMap;
use std::sync::{Arc, Weak};

use parking_lot::Mutex;
use serde_json::{Value, json};

use crate::cdp::CdpError;
use crate::engine::TabState;
use crate::fake::{FakeCdp, FakeEngine, FakeTab};

/// The pages there are: an address, its elements and its words.
pub type Web = Arc<Mutex<HashMap<String, (Vec<El>, String)>>>;

#[derive(Clone)]
pub struct El {
    pub kind: &'static str,
    pub facts: Value,
}

pub fn el(kind: &'static str, name: &str, facts: Value) -> El {
    let mut all = json!({ "name": name, "seal": "" });
    all.as_object_mut().unwrap().extend(facts.as_object().unwrap().clone());
    El { kind, facts: all }
}

pub fn button(name: &str) -> El {
    el("button", name, json!({}))
}

pub fn field(name: &str) -> El {
    el("field", name, json!({ "isField": true }))
}

/// In a form that goes to `url`.
pub fn in_form(mut el: El, url: &str) -> El {
    el.facts["form"] = json!({ "url": url, "method": "post" });
    if el.kind == "button" {
        el.facts["sends"] = el.facts["form"].clone();
    }
    el
}

/// One document.
pub struct Doc {
    pub url: String,
    pub loader: u32,
    /// The number of the first element.
    pub base: u64,
    pub els: Vec<El>,
    pub words: String,
    /// The addresses of frames, each with one text in it.
    pub frames: Vec<(String, String)>,
}

type Hook = Arc<dyn Fn(&Model, &str) + Send + Sync>;

/// What `page.js` and the browser would say of one tab.
pub struct Model {
    pub engine: Weak<FakeEngine>,
    pub page: Arc<FakeCdp>,
    pub web: Web,
    pub doc: Mutex<Doc>,
    pub pointed: Mutex<Option<String>>,
    pub keyboard: Mutex<Option<usize>>,
    /// Everything that a person at the page would have seen happen.
    pub did: Mutex<Vec<String>>,
    /// Runs in the page after each of them.
    pub then: Mutex<Option<Hook>>,
}

impl Model {
    /// Answers for the page of `tab` as long as somebody has it.
    pub fn on(tab: &FakeTab, engine: &Weak<FakeEngine>, web: &Web) -> Arc<Self> {
        let doc = Doc { url: "about:blank".into(), loader: 1, base: 0, els: vec![], words: String::new(), frames: vec![] };
        let model = Arc::new(Self {
            engine: engine.clone(),
            page: tab.page.clone(),
            web: web.clone(),
            doc: Mutex::new(doc),
            pointed: Mutex::default(),
            keyboard: Mutex::default(),
            did: Mutex::default(),
            then: Mutex::default(),
        });
        for method in METHODS {
            let model = Arc::downgrade(&model);
            tab.page.on(method, move |_, params| model.upgrade().ok_or(CdpError::Closed)?.answer(method, params));
        }
        model
    }

    pub fn tab(&self) -> Arc<FakeTab> {
        let tabs = self.engine.upgrade().unwrap().tabs();
        tabs.into_iter().find(|tab| Arc::ptr_eq(&tab.page, &self.page)).unwrap()
    }

    /// Another document is there.
    pub fn goes(&self, url: &str) {
        let (els, words) = self.web.lock().get(url).cloned().unwrap_or_default();
        let loader = {
            let mut doc = self.doc.lock();
            let loader = doc.loader + 1;
            *doc = Doc { url: url.into(), loader, base: 0, els, words, frames: vec![] };
            loader
        };
        *self.keyboard.lock() = None;
        self.page.emit(
            "",
            "Page.frameNavigated",
            json!({ "frame": { "id": "F", "loaderId": format!("L{loader}"), "url": url } }),
        );
        self.tab().set(|state| *state = TabState { url: url.into(), title: format!("Title of {url}"), ..TabState::default() });
    }

    pub fn change(&self, change: impl FnOnce(&mut Doc)) {
        change(&mut self.doc.lock());
    }

    fn happens(&self, what: String) {
        self.did.lock().push(what.clone());
        let then = self.then.lock().clone();
        if let Some(then) = then {
            then(self, &what);
        }
    }

    pub fn did(&self) -> Vec<String> {
        self.did.lock().clone()
    }

    fn at(&self, number: &Value) -> Option<(usize, El)> {
        let doc = self.doc.lock();
        let at = usize::try_from(number.as_u64()?.checked_sub(doc.base)?).ok()?;
        doc.els.get(at).filter(|el| el.kind != "gone").map(|el| (at, el.clone()))
    }

    /// The whole of an element, as page.js seals it.
    fn facts(el: &El) -> Value {
        let mut facts = el.facts.clone();
        facts["seal"] = json!(el.facts.to_string());
        facts
    }

    /// `Err`: what page.js would answer instead of doing it.
    fn sealed(&self, args: &Value) -> Result<(usize, String), &'static str> {
        let (at, el) = self.at(&args[0]).ok_or("gone")?;
        let name = el.facts["name"].as_str().unwrap().to_string();
        if Self::facts(&el)["seal"] == args[1] { Ok((at, name)) } else { Err("changed") }
    }

    fn call(&self, frame: &str, name: &str, args: &Value) -> Value {
        if let Some(nth) = frame.strip_prefix("sub").and_then(|nth| nth.parse::<usize>().ok()) {
            let doc = self.doc.lock();
            let Some((_, words)) = doc.frames.get(nth) else { return Value::Null };
            return match name {
                "look" => {
                    let asks = words.contains("Password");
                    json!({ "lines": [{ "kind": "text", "name": words, "bottom": 10 }], "next": args[0], "asks": asks })
                }
                "has" => json!(words.contains(args[0].as_str().unwrap())),
                "cover" => json!(0),
                _ => Value::Null,
            };
        }
        match name {
            "look" => {
                let mut doc = self.doc.lock();
                if doc.base == 0 {
                    doc.base = args[0].as_u64().unwrap();
                }
                let base = doc.base;
                let mut lines = vec![json!({ "kind": "text", "name": doc.words, "bottom": 10 })];
                lines.extend(doc.els.iter().enumerate().filter(|(_, el)| el.kind != "gone").map(|(at, el)| {
                    let secret = el.facts["isSecret"] == true;
                    json!({ "kind": el.kind, "name": el.facts["name"], "number": base + at as u64, "isSecret": secret, "bottom": 20 })
                }));
                let asks = doc.els.iter().any(|el| el.facts["asks"] == true);
                json!({ "lines": lines, "next": base + doc.els.len() as u64, "asks": asks })
            }
            "facts" => self.at(&args[0]).map_or(Value::Null, |(_, el)| Self::facts(&el)),
            "point" => match self.sealed(args) {
                Ok((_, name)) => {
                    *self.pointed.lock() = Some(name);
                    json!({ "x": 50, "y": 60 })
                }
                Err(why) => json!({ "why": why }),
            },
            "isPressed" => json!(true),
            "focus" => match self.sealed(args) {
                Ok((at, _)) => {
                    *self.keyboard.lock() = Some(at);
                    json!("done")
                }
                Err(why) => json!(why),
            },
            "keyboard" => {
                let at = *self.keyboard.lock();
                let base = self.doc.lock().base;
                json!({ "number": at.map(|at| base + at as u64), "isFrame": false, "next": args[0] })
            }
            "isAtKeyboard" => json!(self.sealed(args).is_ok()),
            "put" => match self.sealed(args) {
                Ok((_, name)) => {
                    // Such a page takes the text and empties the field, or moves the keyboard away meanwhile.
                    let eats = self.at(&args[0]).map(|(_, el)| el.facts["eats"].clone()).filter(Value::is_string);
                    self.happens(format!("typed {} in {name}", args[2].as_str().unwrap()));
                    eats.unwrap_or(json!("done"))
                }
                Err(why) => json!(why),
            },
            "choose" => match self.sealed(args) {
                Ok((_, name)) => {
                    self.happens(format!("chose {} in {name}", args[2].as_str().unwrap()));
                    json!({ "name": args[2] })
                }
                Err(why) => json!({ "why": why }),
            },
            "scroll" => json!("done"),
            "has" => json!(self.doc.lock().words.contains(args[0].as_str().unwrap())),
            "size" => json!({ "width": 800, "height": 600, "pixels": 1, "x": 0, "y": 0, "whole": 9_000 }),
            "place" => json!({ "left": 5, "top": 6, "width": 70, "height": 20 }),
            _ => json!(0),
        }
    }

    fn answer(&self, method: &str, params: &Value) -> Result<Value, CdpError> {
        let value = |value: Value| json!({ "result": { "value": value } });
        Ok(match method {
            "Page.getFrameTree" => {
                let doc = self.doc.lock();
                let frame = |id: String, url: &str| json!({ "id": id, "loaderId": format!("L{}", doc.loader), "url": url, "securityOrigin": "://" });
                let children =
                    doc.frames.iter().enumerate().map(|(nth, (url, _))| json!({ "frame": frame(format!("sub{nth}"), url) }));
                json!({ "frameTree": { "frame": frame("F".into(), &doc.url), "childFrames": children.collect::<Vec<_>>() } })
            }
            // The object of a world is named after its frame and its document.
            "Page.createIsolatedWorld" => {
                let id = params["frameId"].as_str().unwrap();
                let nth = id.strip_prefix("sub").map_or(0, |nth| nth.parse::<i64>().unwrap() + 1);
                json!({ "executionContextId": i64::from(self.doc.lock().loader) * 100 + nth })
            }
            "Runtime.evaluate" => json!({ "result": { "objectId": params["contextId"].to_string() } }),
            "Runtime.callFunctionOn" => {
                let world: u32 = params["objectId"].as_str().unwrap().parse().unwrap();
                if world / 100 != self.doc.lock().loader {
                    return Err(CdpError::Failed("another document".into()));
                }
                let frame = if world.is_multiple_of(100) { "F".to_string() } else { format!("sub{}", world % 100 - 1) };
                let name = params["arguments"][0]["value"].as_str().unwrap_or_default();
                let answer = self.call(&frame, name, &params["arguments"][1]["value"]);
                match params["returnByValue"].as_bool() {
                    Some(true) => value(answer),
                    _ => json!({ "result": { "objectId": "element" } }),
                }
            }
            "Page.navigate" => {
                self.goes(params["url"].as_str().unwrap());
                json!({ "frameId": "F" })
            }
            "Input.dispatchMouseEvent" => {
                if params["type"] == "mouseReleased" && params["x"] == 50.0 {
                    let name = self.pointed.lock().clone().unwrap();
                    self.happens(format!("clicked {name}"));
                }
                json!({})
            }
            "Input.dispatchKeyEvent" => {
                if params["type"] != "keyUp" {
                    self.happens(format!("pressed {}", params["code"].as_str().unwrap()));
                }
                json!({})
            }
            "DOM.setFileInputFiles" => {
                self.happens(format!("got {} files", params["files"].as_array().unwrap().len()));
                json!({})
            }
            "DOM.getFrameOwner" => json!({ "backendNodeId": 7 }),
            "DOM.getBoxModel" => json!({ "model": { "content": [0, 0, 300, 0, 300, 200, 0, 200] } }),
            "DOM.resolveNode" => json!({ "object": { "objectId": "node" } }),
            "Page.captureScreenshot" => json!({ "data": "anBlZw==" }),
            _ => json!({}),
        })
    }
}

const METHODS: [&str; 14] = [
    "Page.getFrameTree",
    "Page.createIsolatedWorld",
    "Page.stopLoading",
    "Runtime.evaluate",
    "Runtime.callFunctionOn",
    "Page.navigate",
    "Page.reload",
    "Input.dispatchMouseEvent",
    "Input.dispatchKeyEvent",
    "DOM.setFileInputFiles",
    "DOM.getFrameOwner",
    "DOM.getBoxModel",
    "DOM.resolveNode",
    "Page.captureScreenshot",
];
