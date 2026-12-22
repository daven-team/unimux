//! JSON-RPC over stdio, one JSON object per line, for the fakes that serve it: the client's messages, the answers, and the
//! requests a turn sends to the client and waits for.
//!
//! Every turn runs on its own thread, so one process serves several sessions side by side. The main thread reads stdin and
//! passes interrupts and answers on to the turn they belong to.
//!
//! The answer a `request` step branches on is the `result` of the client's response. When the client answered with an error it
//! is `{"failed":true,"error":{...}}`, so `"branch":"/failed"` with the cases `true` and `*` tells the two apart.

use std::collections::HashMap;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde_json::{Value, json};

use crate::{Answer, Driver, Flow, Outcome, Script, Step, Vars, run, write_stdout};

pub const INVALID_REQUEST: i64 = -32600;
pub const METHOD_NOT_FOUND: i64 = -32601;
pub const INVALID_PARAMS: i64 = -32602;

/// The error member of a response.
#[derive(Debug, Clone, PartialEq)]
pub struct RpcError(pub Value);

impl RpcError {
    pub fn new(code: i64, message: impl Into<String>) -> RpcError {
        RpcError(json!({ "code": code, "message": message.into() }))
    }

    pub fn with_data(code: i64, message: &str, data: Value) -> RpcError {
        RpcError(json!({ "code": code, "message": message, "data": data }))
    }

    pub fn unknown_method(method: &str) -> RpcError {
        RpcError::new(METHOD_NOT_FOUND, format!("Method not found: {method}"))
    }
}

/// One message of the client.
#[derive(Debug, Clone, PartialEq)]
pub enum Incoming {
    Request {
        id: Value,
        method: String,
        params: Value,
    },
    Notification {
        method: String,
        params: Value,
    },
    /// An answer to a request of ours, its error already as `{"failed":true,"error":{...}}`.
    Response {
        id: Value,
        answer: Value,
    },
    /// Not a JSON-RPC message.
    Invalid(Value),
}

impl Incoming {
    pub fn parse(mut message: Value) -> Incoming {
        let id = message.get("id").filter(|id| !id.is_null()).cloned();
        match (id, message["method"].as_str().map(str::to_string)) {
            (Some(id), Some(method)) => Incoming::Request { id, method, params: message["params"].take() },
            (None, Some(method)) => Incoming::Notification { method, params: message["params"].take() },
            (Some(id), None) if message.get("error").is_some() => {
                Incoming::Response { id, answer: json!({ "failed": true, "error": message["error"] }) }
            }
            (Some(id), None) if message.get("result").is_some() => Incoming::Response { id, answer: message["result"].take() },
            _ => Incoming::Invalid(message),
        }
    }
}

/// What the main thread tells a running turn.
#[derive(Debug)]
pub enum Signal {
    Interrupt,
    Answer(i64, Value),
}

/// The outgoing side, shared by the main thread and the turns.
pub struct Wire {
    /// Whether messages carry `"jsonrpc":"2.0"`.
    version: bool,
    next_id: AtomicI64,
    /// The turns that wait for an answer, by request id.
    waiting: Mutex<HashMap<i64, Sender<Signal>>>,
}

impl Wire {
    pub fn new(version: bool) -> Arc<Wire> {
        Arc::new(Wire { version, next_id: AtomicI64::new(0), waiting: Mutex::default() })
    }

    fn write(&self, message: Value) {
        let Value::Object(mut fields) = message else { return write_stdout(&message) };
        if self.version {
            fields.shift_insert(0, "jsonrpc".into(), "2.0".into());
        }
        write_stdout(&Value::Object(fields));
    }

    pub fn answer(&self, id: &Value, result: Result<Value, RpcError>) {
        self.write(match result {
            Ok(result) => json!({ "id": id, "result": result }),
            Err(RpcError(error)) => json!({ "id": id, "error": error }),
        });
    }

    pub fn notify(&self, method: &str, params: Value) {
        self.write(json!({ "method": method, "params": params }));
    }

    /// Hands the client's answer to the turn that waits for it. An answer nobody waits for any more is dropped.
    pub fn deliver(&self, id: &Value, answer: Value) {
        let turn = id.as_i64().and_then(|id| Some((id, self.waiting.lock().unwrap().remove(&id)?)));
        if let Some((id, turn)) = turn {
            let _ = turn.send(Signal::Answer(id, answer));
        }
    }
}

/// A turn's end of the connection.
pub struct Link {
    pub wire: Arc<Wire>,
    sender: Sender<Signal>,
    signals: Receiver<Signal>,
}

impl Link {
    pub fn new(wire: Arc<Wire>) -> Link {
        let (sender, signals) = channel();
        Link { wire, sender, signals }
    }

    /// Where the main thread sends this turn's signals.
    pub fn sender(&self) -> Sender<Signal> {
        self.sender.clone()
    }

    /// [`Driver::wait`]. The link holds a sender itself, so the channel never closes.
    pub fn wait(&self, until: Instant) -> Flow {
        loop {
            match self.signals.recv_timeout(until.saturating_duration_since(Instant::now())) {
                Ok(Signal::Interrupt) => return Flow::Interrupted,
                // The answer to a request that is over.
                Ok(Signal::Answer(..)) => {}
                Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => return Flow::Go,
            }
        }
    }

    /// Sends a request and waits for its answer; returns the request's id, and no answer when the turn was interrupted.
    pub fn ask(&self, method: &str, params: Value) -> (i64, Option<Value>) {
        let id = self.wire.next_id.fetch_add(1, Ordering::Relaxed);
        self.wire.waiting.lock().unwrap().insert(id, self.sender());
        self.wire.write(json!({ "id": id, "method": method, "params": params }));
        loop {
            match self.signals.recv() {
                Ok(Signal::Answer(of, answer)) if of == id => return (id, Some(answer)),
                Ok(Signal::Answer(..)) => {}
                Ok(Signal::Interrupt) | Err(_) => {
                    self.wire.waiting.lock().unwrap().remove(&id);
                    return (id, None);
                }
            }
        }
    }
}

/// Ends the process between two lines of stdout, whatever the other turns are writing.
pub fn exit(code: i32) -> ! {
    let _whole_lines = std::io::stdout().lock();
    std::process::exit(code)
}

/// Runs a turn's steps on a thread of their own; `finish` gets how they ended. An `exit` step or a broken script ends the
/// process.
pub fn spawn_turn<D: Driver + Send + 'static>(
    binary: &'static str,
    steps: Vec<Step>,
    vars: Vars,
    mut rate: Option<f64>,
    mut driver: D,
    finish: impl FnOnce(&mut D, Outcome) + Send + 'static,
) {
    std::thread::spawn(move || match run(&steps, &vars, &mut rate, &mut driver) {
        Ok(Outcome::Exit(code)) => exit(code),
        Ok(outcome) => finish(&mut driver, outcome),
        Err(e) => {
            eprintln!("{binary}: {e}");
            exit(70);
        }
    });
}

/// What the init block of a scenario set.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Init {
    /// `{"signedOut":true}`: the account calls and new sessions behave as without a sign-in.
    pub signed_out: bool,
    /// Words per second for the `text` steps of every turn.
    pub rate: Option<f64>,
}

/// Runs the init block. No session exists yet, so it knows only the steps that need none.
pub fn run_init(script: &Script, argv: &[String]) -> Result<Init, String> {
    const KNOWN: [&str; 7] = ["emit", "rate", "sleepMs", "stderr", "exit", "flag", "signedOut"];
    fn check(steps: &[Step]) -> Result<(), String> {
        steps.iter().try_for_each(|s| {
            let known = KNOWN.contains(&s.name.as_str());
            known.then_some(()).ok_or_else(|| format!("an init block cannot run the step \"{}\"", s.name))?;
            s.cases.iter().try_for_each(|(_, steps)| check(steps))
        })
    }
    let steps = script.init();
    check(&steps)?;
    let mut driver = InitDriver { argv, signed_out: false };
    let mut rate = None;
    match run(&steps, &Vars::default(), &mut rate, &mut driver)? {
        Outcome::Exit(code) => exit(code),
        _ => Ok(Init { signed_out: driver.signed_out, rate }),
    }
}

struct InitDriver<'a> {
    argv: &'a [String],
    signed_out: bool,
}

impl Driver for InitDriver<'_> {
    fn emit(&mut self, message: Value) {
        write_stdout(&message);
    }
    fn text_start(&mut self) {}
    fn text_delta(&mut self, _: &str) {}
    fn text_end(&mut self, _: &str, _: bool) {}
    fn end(&mut self, _: &Value) {}
    fn wait(&mut self, until: Instant) -> Flow {
        std::thread::sleep(until.saturating_duration_since(Instant::now()));
        Flow::Go
    }
    fn call(&mut self, step: &str, _: &Value) -> Result<Option<Answer>, String> {
        Err(format!("unknown step \"{step}\""))
    }
    fn custom(&mut self, _: &str, value: &Value) -> Result<(), String> {
        self.signed_out = value == &json!(true);
        Ok(())
    }
    fn has_flag(&self, flag: &str) -> bool {
        self.argv.iter().any(|a| a == flag)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Scenario;

    #[test]
    fn messages_are_told_apart() {
        let parse = |text: &str| Incoming::parse(serde_json::from_str(text).unwrap());
        let request = Incoming::Request { id: json!("a"), method: "m".into(), params: Value::Null };
        assert_eq!(parse(r#"{"id":"a","method":"m"}"#), request);
        assert!(matches!(parse(r#"{"method":"m","params":[1]}"#), Incoming::Notification { params, .. } if params == json!([1])));
        assert_eq!(parse(r#"{"id":0,"result":null}"#), Incoming::Response { id: json!(0), answer: Value::Null });
        let failed = json!({ "failed": true, "error": { "code": 1 } });
        assert_eq!(parse(r#"{"id":0,"error":{"code":1}}"#), Incoming::Response { id: json!(0), answer: failed });
        for bad in ["\"x\"", "{}", r#"{"id":1}"#, "[]"] {
            assert!(matches!(parse(bad), Incoming::Invalid(_)), "{bad}");
        }
    }

    #[test]
    fn an_init_block_refuses_the_steps_of_a_turn() {
        let init = |steps: &str| {
            let text = format!("{{\"phase\":\"init\",\"steps\":[{steps}]}}");
            run_init(&Script::new("fake-acp", Scenario::parse("s", &text).unwrap()), &["acp".into()])
        };
        let nested = r#"{"rate":9},{"flag":"acp","cases":{"present":[{"signedOut":true}]}}"#;
        assert_eq!(init(nested), Ok(Init { signed_out: true, rate: Some(9.0) }));
        assert!(init(r#"{"flag":"acp","cases":{"present":[{"text":"x"}]}}"#).is_err());
    }
}
