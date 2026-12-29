//! The scenario engine of the fake provider CLIs: a fake replays a scenario file through its own protocol, so every test
//! and real-app check of Agent mode runs without an account.
//!
//! A scenario is a JSONL file, one block per line:
//! - `{"phase":"init","steps":[...]}` runs once after the start,
//! - `{"phase":"turn","n":1,"steps":[...]}` runs for the first turn, `"n":"*"` for every turn without its own block.
//!
//! Steps every fake knows:
//! - `{"emit":<json>}` one protocol message as it stands,
//! - `{"text":"...","chunks":n}` text streamed in n parts, then the protocol's final message,
//! - `{"rate":150}` words per second for the `text` steps after it (in the init block: for every turn),
//! - `{"sleepMs":n}`, `{"stderr":"..."}`, `{"exit":code}`,
//! - `{"flag":"--resume","cases":{"present":[...],"absent":[...]}}` branches on a command line flag,
//! - `{"prompt":"ends","cases":{"slow":[...],"*":[...]}}` runs the case the prompt ends with, else the case `*` if there is one,
//! - `{"compactMs":n}` how long the summaries take that the client asks for later, `{"compactFails":"..."}` why there is none
//!   (`null`: there is one),
//! - `{"end":{...}}` the protocol's turn end, with its usage fields. A turn without one ends with an empty `end`.
//!
//! The steps only one fake knows are described where it runs them: in its binary, and for `signedOut` in [`rpc`].
//!
//! A step with `"branch":"<json pointer>"` and `cases` (`mcp`, `request`) runs the case named by the answer's value there, else
//! the case `*`. Strings may hold the placeholders the fake defines (`$session`, `$thread`, `$cwd`, `$prompt`, `$model`,
//! `$n`; `${n}` before a letter), and `$answer` inside the cases of such a step.

pub mod acp;
pub mod claude;
pub mod codex;
pub mod http;
pub mod rpc;
pub mod scenarios;
pub mod transcript;

use std::collections::{BTreeMap, HashMap};
use std::fs::{File, OpenOptions};
use std::io::{BufRead, Write};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};

pub use scenarios::SCENARIO_NAMES;

/// The scenario a fake runs, by name.
pub const SCENARIO_ENV: &str = "UNIMUX_FAKE_SCENARIO";
/// A scenario file to run instead of an embedded one.
pub const SCENARIO_FILE_ENV: &str = "UNIMUX_FAKE_SCENARIO_FILE";
/// The file every fake appends its argv, stdin lines and MCP calls to.
pub const LOG_ENV: &str = "UNIMUX_FAKE_LOG";
/// The provider an ACP fake stands in for.
pub const PROVIDER_ENV: &str = "UNIMUX_FAKE_PROVIDER";
pub const DEFAULT_SCENARIO: &str = "stream-text";

/// The steps `binary` runs; empty for an unknown one.
pub fn known_steps(binary: &str) -> &'static [&'static str] {
    match binary {
        "fake-claude" => &[
            "emit",
            "text",
            "rate",
            "sleepMs",
            "stderr",
            "exit",
            "flag",
            "prompt",
            "end",
            "compactMs",
            "compactFails",
            "mcp",
            "toolUse",
            "toolResult",
            "rateLimit",
            "apiError",
            "keepsQueued",
            "ownModel",
            "lingersMs",
            "answersNothing",
            "noAsides",
        ],
        "fake-codex-app-server" => &[
            "emit",
            "text",
            "rate",
            "sleepMs",
            "stderr",
            "exit",
            "flag",
            "prompt",
            "end",
            "compactMs",
            "compactFails",
            "request",
            "signedOut",
            "itemStart",
            "itemDelta",
            "itemDone",
            "rateLimits",
            "ignoreStop",
            "forkMs",
        ],
        "fake-acp" => &[
            "emit",
            "text",
            "rate",
            "sleepMs",
            "stderr",
            "exit",
            "flag",
            "prompt",
            "end",
            "compactMs",
            "compactFails",
            "request",
            "signedOut",
            "update",
            "mcp",
        ],
        "fake-pi" => &[
            "emit",
            "text",
            "rate",
            "sleepMs",
            "stderr",
            "exit",
            "flag",
            "prompt",
            "end",
            "compactMs",
            "compactFails",
            "signedOut",
            "thinking",
            "toolStart",
            "toolOutput",
            "toolEnd",
            "lateSteer",
            "summary",
        ],
        _ => &[],
    }
}

/// Keys of a step that qualify it instead of naming it.
const MODIFIERS: [&str; 3] = ["branch", "cases", "chunks"];

/// One step: its name, its value and, for a branching step, the cases.
#[derive(Debug, Clone, PartialEq)]
pub struct Step {
    pub name: String,
    pub value: Value,
    pub chunks: Option<usize>,
    /// The JSON pointer into the answer that picks the case.
    pub branch: Option<String>,
    pub cases: Vec<(String, Vec<Step>)>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Phase {
    Init,
    /// The turn with this number (from 1), or every turn without its own block.
    Turn(Option<u64>),
}

/// A parsed scenario file.
#[derive(Debug, Clone, PartialEq)]
pub struct Scenario {
    pub name: String,
    blocks: Vec<(Phase, Vec<Step>)>,
}

/// The embedded scenario `name` of `binary`.
pub fn load(binary: &str, name: &str) -> Result<Scenario, String> {
    let text = scenarios::text(binary, name).ok_or_else(|| format!("{binary} has no scenario \"{name}\""))?;
    Scenario::parse(name, text)
}

impl Scenario {
    pub fn parse(name: &str, text: &str) -> Result<Scenario, String> {
        let mut blocks = Vec::new();
        for (i, line) in text.lines().enumerate().filter(|(_, l)| !l.trim().is_empty()) {
            blocks.push(parse_block(line).map_err(|e| format!("scenario \"{name}\" line {}: {e}", i + 1))?);
        }
        Ok(Scenario { name: name.to_string(), blocks })
    }

    /// The steps that run once after the start.
    pub fn init(&self) -> Vec<Step> {
        self.blocks.iter().filter(|(p, _)| *p == Phase::Init).flat_map(|(_, s)| s.clone()).collect()
    }

    /// The steps of turn `n` (from 1).
    pub fn turn(&self, n: u64) -> Option<&[Step]> {
        let block = |phase| self.blocks.iter().find(|(p, _)| *p == phase).map(|(_, s)| s.as_slice());
        block(Phase::Turn(Some(n))).or_else(|| block(Phase::Turn(None)))
    }

    /// Whether every step, also in the cases, is in `known`.
    pub fn uses_only(&self, known: &[&str]) -> bool {
        fn all(steps: &[Step], known: &[&str]) -> bool {
            steps.iter().all(|s| known.contains(&s.name.as_str()) && s.cases.iter().all(|(_, c)| all(c, known)))
        }
        self.blocks.iter().all(|(_, steps)| all(steps, known))
    }
}

fn parse_block(line: &str) -> Result<(Phase, Vec<Step>), String> {
    let block: Value = serde_json::from_str(line).map_err(|e| e.to_string())?;
    let phase = match (block["phase"].as_str(), &block["n"]) {
        (Some("init"), Value::Null) => Phase::Init,
        (Some("turn"), Value::String(n)) if n == "*" => Phase::Turn(None),
        (Some("turn"), Value::Number(n)) if n.as_u64().is_some_and(|n| n > 0) => Phase::Turn(n.as_u64()),
        _ => return Err("a block needs \"phase\":\"init\", or \"phase\":\"turn\" with \"n\" as a number from 1 or \"*\"".into()),
    };
    Ok((phase, parse_steps(&block["steps"])?))
}

fn parse_steps(steps: &Value) -> Result<Vec<Step>, String> {
    steps.as_array().ok_or("steps must be an array")?.iter().map(parse_step).collect()
}

fn parse_step(step: &Value) -> Result<Step, String> {
    let fail = |why: &str| Err(format!("{why}: {step}"));
    let Some(fields) = step.as_object() else { return fail("a step must be an object") };
    let mut names = fields.iter().filter(|(k, _)| !MODIFIERS.contains(&k.as_str()));
    let (Some((name, value)), None) = (names.next(), names.next()) else { return fail("a step must have one name") };
    let valid = match name.as_str() {
        "text" | "stderr" | "flag" | "prompt" => value.is_string(),
        "rate" => value.as_f64().is_some_and(|r| r > 0.0),
        "sleepMs" => value.is_u64(),
        "exit" => value.as_i64().is_some_and(|c| i32::try_from(c).is_ok()),
        "end" => value.is_object(),
        _ => true,
    };
    if !valid {
        return fail("wrong value");
    }
    let chunks = match fields.get("chunks") {
        None => None,
        Some(c) => match c.as_u64().and_then(|c| usize::try_from(c).ok()) {
            Some(c) if c > 0 => Some(c),
            _ => return fail("chunks must be a number from 1"),
        },
    };
    let mut cases = Vec::new();
    match fields.get("cases") {
        None => {}
        Some(Value::Object(c)) => {
            for (key, steps) in c {
                cases.push((key.clone(), parse_steps(steps)?));
            }
        }
        Some(_) => return fail("cases must be an object"),
    }
    let branch = match fields.get("branch") {
        None => None,
        Some(Value::String(b)) => Some(b.clone()),
        Some(_) => return fail("branch must be a JSON pointer"),
    };
    if branch.is_some() == cases.is_empty() && !matches!(name.as_str(), "flag" | "prompt") {
        return fail("branch and cases go together");
    }
    Ok(Step { name: name.clone(), value: value.clone(), chunks, branch, cases })
}

/// The placeholder values of a run.
#[derive(Debug, Clone, Default)]
pub struct Vars(BTreeMap<String, String>);

impl Vars {
    pub fn set(&mut self, name: &str, value: impl Into<String>) {
        self.0.insert(name.to_string(), value.into());
    }

    /// `text` with every `$name` or `${name}` of a known name replaced. A bare name is the longest run of ASCII letters after
    /// `$`; the inserted text is not read again.
    pub fn fill(&self, text: &str) -> String {
        let mut out = String::with_capacity(text.len());
        let mut rest = text;
        while let Some(at) = rest.find('$') {
            let (before, from) = rest.split_at(at);
            out.push_str(before);
            let braced = from[1..].strip_prefix('{').and_then(|r| r.split_once('}')).map(|(name, _)| (name, name.len() + 3));
            let (name, end) = braced.unwrap_or_else(|| {
                let end = from[1..].find(|c: char| !c.is_ascii_alphabetic()).map_or(from.len(), |e| e + 1);
                (&from[1..end], end)
            });
            // An unknown name stays; what follows its `$` is read on.
            let (value, end) = self.0.get(name).map_or(("$", 1), |v| (v.as_str(), end));
            out.push_str(value);
            rest = &from[end..];
        }
        out + rest
    }

    /// `value` with the placeholders of every string in it replaced (keys stay as they are).
    pub fn expand(&self, value: &Value) -> Value {
        match value {
            Value::String(s) => Value::String(self.fill(s)),
            Value::Array(items) => Value::Array(items.iter().map(|v| self.expand(v)).collect()),
            Value::Object(fields) => {
                Value::Object(fields.iter().map(|(k, v)| (k.clone(), self.expand(v))).collect::<Map<_, _>>())
            }
            other => other.clone(),
        }
    }
}

/// Whether the client stopped the turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Flow {
    Go,
    Interrupted,
}

/// The answer of a branching step.
#[derive(Debug, Clone, Default)]
pub struct Answer {
    /// What `branch` points into.
    pub value: Value,
    /// `$answer` inside the cases; without one they keep the `$answer` of the step around them.
    pub text: Option<String>,
}

/// The summaries the client asks for, as the last `compactMs` and `compactFails` steps say.
#[derive(Debug, Clone, Default)]
pub struct Summaries {
    pub lasts: Duration,
    /// Why there is none.
    pub fails: Option<String>,
}

impl Summaries {
    /// Takes `step` when it is one of the two.
    pub fn set(&mut self, step: &str, value: &Value) -> bool {
        match step {
            "compactMs" => self.lasts = Duration::from_millis(value.as_u64().unwrap_or(0)),
            "compactFails" => self.fails = value.as_str().map(str::to_string),
            _ => return false,
        }
        true
    }
}

/// How a script ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// Every step ran; `ended` when an `end` step was one of them.
    Done {
        ended: bool,
    },
    Interrupted,
    Exit(i32),
}

/// What a fake does with a step in its own protocol.
pub trait Driver {
    fn emit(&mut self, message: Value);
    fn text_start(&mut self);
    fn text_delta(&mut self, delta: &str);
    /// The whole text, or what was streamed of it when the turn was interrupted (`complete` false).
    fn text_end(&mut self, text: &str, complete: bool);
    fn end(&mut self, value: &Value);
    /// Waits until `until` while it keeps reading the client's messages; at least one look at them, also when `until` is over.
    fn wait(&mut self, until: Instant) -> Flow;
    /// Runs a branching step; `None` when the client interrupted the turn meanwhile.
    fn call(&mut self, step: &str, value: &Value) -> Result<Option<Answer>, String>;
    /// Runs a step only this fake knows.
    fn custom(&mut self, step: &str, value: &Value) -> Result<(), String>;
    fn has_flag(&self, flag: &str) -> bool;
}

/// Runs `steps`. `rate` is the words per second of `text` steps, changed by `rate` steps.
pub fn run(steps: &[Step], vars: &Vars, rate: &mut Option<f64>, driver: &mut dyn Driver) -> Result<Outcome, String> {
    let mut ended = false;
    for step in steps {
        if driver.wait(Instant::now()) == Flow::Interrupted {
            return Ok(Outcome::Interrupted);
        }
        let value = vars.expand(&step.value);
        match step.name.as_str() {
            "emit" => driver.emit(value),
            "text" => {
                if stream_text(value.as_str().unwrap_or(""), step.chunks.unwrap_or(1), *rate, driver) == Flow::Interrupted {
                    return Ok(Outcome::Interrupted);
                }
            }
            "rate" => *rate = value.as_f64(),
            "sleepMs" => {
                if driver.wait(Instant::now() + Duration::from_millis(value.as_u64().unwrap_or(0))) == Flow::Interrupted {
                    return Ok(Outcome::Interrupted);
                }
            }
            "stderr" => eprintln!("{}", value.as_str().unwrap_or("")),
            "exit" => return Ok(Outcome::Exit(value.as_i64().and_then(|c| i32::try_from(c).ok()).unwrap_or(1))),
            "end" => {
                driver.end(&value);
                ended = true;
            }
            "flag" => {
                let key = if driver.has_flag(value.as_str().unwrap_or("")) { "present" } else { "absent" };
                let case = step.cases.iter().find(|(k, _)| k == key).map_or(&[][..], |(_, s)| s);
                match run(case, vars, rate, driver)? {
                    Outcome::Done { ended: e } => ended |= e,
                    other => return Ok(other),
                }
            }
            "prompt" => {
                let asked = vars.0.get("prompt").map_or("", |prompt| prompt.trim_end());
                let named = step.cases.iter().find(|(end, _)| end != "*" && asked.ends_with(end.as_str()));
                let case = named.or_else(|| step.cases.iter().find(|(end, _)| end == "*")).map_or(&[][..], |(_, s)| s);
                match run(case, vars, rate, driver)? {
                    Outcome::Done { ended: e } => ended |= e,
                    other => return Ok(other),
                }
            }
            name if step.branch.is_some() || matches!(name, "mcp" | "request") => {
                let Some(answer) = driver.call(name, &value)? else { return Ok(Outcome::Interrupted) };
                let Some(pointer) = &step.branch else { continue };
                let key = match answer.value.pointer(pointer) {
                    Some(Value::String(s)) => s.clone(),
                    Some(other) => other.to_string(),
                    None => "*".into(),
                };
                let case = |key: &str| step.cases.iter().find(|(k, _)| k == key).map(|(_, s)| s);
                let case = case(&key).or_else(|| case("*")).ok_or_else(|| format!("no case for \"{key}\" at {pointer}"))?;
                let mut vars = vars.clone();
                if let Some(text) = answer.text {
                    vars.set("answer", text);
                }
                match run(case, &vars, rate, driver)? {
                    Outcome::Done { ended: e } => ended |= e,
                    other => return Ok(other),
                }
            }
            name => driver.custom(name, &value)?,
        }
    }
    Ok(Outcome::Done { ended })
}

/// Streams `text` in `chunks` parts cut between words, at `rate` words per second when one is set.
fn stream_text(text: &str, chunks: usize, rate: Option<f64>, driver: &mut dyn Driver) -> Flow {
    let words: Vec<&str> = text.split_inclusive(char::is_whitespace).collect();
    let chunks = chunks.min(words.len()).max(1);
    let start = Instant::now();
    let mut sent = 0;
    driver.text_start();
    for i in 1..=chunks {
        let to = words.len() * i / chunks;
        let part = words[words.len() * (i - 1) / chunks..to].concat();
        // Every part is due at its own time from the start, so a coarse timer does not slow the stream down.
        let due = rate.map_or(start, |r| start + Duration::from_secs_f64(to as f64 / r));
        if driver.wait(due) == Flow::Interrupted {
            driver.text_end(&text[..sent], false);
            return Flow::Interrupted;
        }
        driver.text_delta(&part);
        sent += part.len();
    }
    driver.text_end(text, true);
    Flow::Go
}

/// One turn to run.
#[derive(Debug, Clone)]
pub struct Turn {
    pub steps: Vec<Step>,
    /// The prompt without its `/scenario <name>` line: `$prompt`.
    pub prompt: String,
}

/// The scenarios of one session: the main one and those its prompts ask for.
#[derive(Clone)]
pub struct Script {
    binary: &'static str,
    main: Scenario,
    /// Turns run so far per scenario, for the `n` of the blocks.
    turns: HashMap<String, u64>,
}

impl Script {
    /// The scenario [`SCENARIO_FILE_ENV`] or [`SCENARIO_ENV`] names, else the default one.
    pub fn from_env(binary: &'static str) -> Result<Script, String> {
        let main = match std::env::var_os(SCENARIO_FILE_ENV).filter(|f| !f.is_empty()) {
            Some(file) => {
                let file = file.to_string_lossy();
                let text = std::fs::read_to_string(&*file).map_err(|e| format!("{file}: {e}"))?;
                Scenario::parse(&file, &text)?
            }
            None => {
                let name = std::env::var(SCENARIO_ENV).ok().filter(|n| !n.is_empty());
                load(binary, name.as_deref().unwrap_or(DEFAULT_SCENARIO))?
            }
        };
        Ok(Self::new(binary, main))
    }

    pub fn new(binary: &'static str, main: Scenario) -> Script {
        Script { binary, main, turns: HashMap::new() }
    }

    pub fn init(&self) -> Vec<Step> {
        self.main.init()
    }

    /// The script of the turn `text` starts. A first line `/scenario <name>` runs that scenario's turn; each scenario counts
    /// its own turns.
    pub fn next_turn(&mut self, text: &str) -> Result<Turn, String> {
        let (first, rest) = text.split_once('\n').unwrap_or((text, ""));
        let asked = first.strip_prefix("/scenario ").map(str::trim).filter(|n| !n.is_empty());
        let other;
        let (scenario, prompt) = match asked {
            Some(name) => {
                other = load(self.binary, name)?;
                (&other, rest)
            }
            None => (&self.main, text),
        };
        let n = self.turns.entry(scenario.name.clone()).or_insert(0);
        *n += 1;
        let steps = scenario.turn(*n).ok_or_else(|| format!("scenario \"{}\" has no block for turn {n}", scenario.name))?;
        Ok(Turn { steps: steps.to_vec(), prompt: prompt.to_string() })
    }
}

/// The JSON lines file of [`LOG_ENV`]; writes nothing without it.
#[derive(Clone, Default)]
pub struct FakeLog(Option<Arc<Mutex<File>>>);

impl FakeLog {
    /// Opens the log and writes this process's argv, id and folder to it.
    pub fn from_env() -> Result<FakeLog, String> {
        let Some(path) = std::env::var_os(LOG_ENV).filter(|p| !p.is_empty()) else { return Ok(FakeLog(None)) };
        let file = OpenOptions::new().create(true).append(true).open(&path);
        let log = FakeLog(Some(Arc::new(Mutex::new(file.map_err(|e| format!("{}: {e}", path.to_string_lossy()))?))));
        let argv: Vec<_> = std::env::args_os().map(|a| a.to_string_lossy().into_owned()).collect();
        let cwd = std::env::current_dir().unwrap_or_default();
        log.write(&json!({ "argv": argv, "pid": std::process::id(), "cwd": cwd }));
        Ok(log)
    }

    /// Appends one line in one write, so several fakes can share the file.
    pub fn write(&self, line: &Value) {
        if let Some(file) = &self.0
            && let Err(e) = file.lock().unwrap().write_all(format!("{line}\n").as_bytes())
        {
            eprintln!("{LOG_ENV}: {e}");
        }
    }
}

/// The client's messages, each logged as `{"in":<line>}` when it arrives; the channel closes with stdin. A line that is not
/// JSON comes as a string.
pub fn stdin_messages(log: FakeLog) -> mpsc::Receiver<Value> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut stdin = std::io::stdin().lock();
        let mut line = Vec::new();
        while stdin.read_until(b'\n', &mut line).is_ok_and(|n| n > 0) {
            let text = String::from_utf8_lossy(&line);
            let text = text.trim();
            if !text.is_empty() {
                let message = serde_json::from_str(text).unwrap_or_else(|_| Value::String(text.to_string()));
                log.write(&json!({ "in": message }));
                if tx.send(message).is_err() {
                    return;
                }
            }
            line.clear();
        }
    });
    rx
}

/// Writes one protocol line to stdout. A client that is gone ends the process, as it does for the real CLIs.
pub fn write_stdout(message: &Value) {
    let mut out = std::io::stdout().lock();
    if out.write_all(format!("{message}\n").as_bytes()).and_then(|()| out.flush()).is_err() {
        std::process::exit(1);
    }
}

/// A random UUID (version 4 layout) from the standard library's hash seeds; unique enough for a test session.
pub fn random_uuid() -> String {
    use std::hash::{BuildHasher, Hasher};
    let half = || std::collections::hash_map::RandomState::new().build_hasher().finish();
    let (a, b) = (half(), half());
    let (c, d) = (a & 0xfff, (b >> 48) & 0x3fff | 0x8000);
    format!("{:08x}-{:04x}-4{c:03x}-{d:04x}-{:012x}", a >> 32, (a >> 16) & 0xffff, b & 0xffff_ffff_ffff)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Records what the engine asks for; interrupts at the `stop_at`-th wait.
    #[derive(Default)]
    struct Recorder {
        seen: Vec<String>,
        waits: usize,
        stop_at: Option<usize>,
        answer: Value,
    }

    impl Driver for Recorder {
        fn emit(&mut self, message: Value) {
            self.seen.push(format!("emit {message}"));
        }
        fn text_start(&mut self) {}
        fn text_delta(&mut self, delta: &str) {
            self.seen.push(format!("delta {delta}"));
        }
        fn text_end(&mut self, text: &str, complete: bool) {
            self.seen.push(format!("text {text} {complete}"));
        }
        fn end(&mut self, value: &Value) {
            self.seen.push(format!("end {value}"));
        }
        fn wait(&mut self, until: Instant) -> Flow {
            std::thread::sleep(until.saturating_duration_since(Instant::now()));
            self.waits += 1;
            if self.stop_at == Some(self.waits) { Flow::Interrupted } else { Flow::Go }
        }
        fn call(&mut self, step: &str, value: &Value) -> Result<Option<Answer>, String> {
            self.seen.push(format!("{step} {value}"));
            Ok(Some(Answer { value: self.answer.clone(), text: Some("because".into()) }))
        }
        fn custom(&mut self, step: &str, _: &Value) -> Result<(), String> {
            Err(format!("unknown step {step}"))
        }
        fn has_flag(&self, flag: &str) -> bool {
            flag == "--resume"
        }
    }

    fn scenario(steps: Value) -> Scenario {
        Scenario::parse("t", &json!({ "phase": "turn", "n": "*", "steps": steps }).to_string()).unwrap()
    }

    fn play(steps: Value, driver: &mut Recorder) -> Result<Outcome, String> {
        let mut vars = Vars::default();
        vars.set("session", "s1");
        vars.set("prompt", "say $session");
        run(scenario(steps).turn(1).unwrap(), &vars, &mut None, driver)
    }

    #[test]
    fn every_embedded_scenario_parses() {
        for name in SCENARIO_NAMES {
            for binary in ["fake-claude", "fake-codex-app-server", "fake-acp", "fake-pi"] {
                let not_in_pi = ["approval", "question", "plan", "rate-limits", "auth-required", "subagent"];
                if binary == "fake-pi" && not_in_pi.contains(name) {
                    assert!(load(binary, name).is_err(), "Pi has no messages for {name}");
                    continue;
                }
                if binary == "fake-acp" && ["rate-limits", "subagent"].contains(name) {
                    assert!(load(binary, name).is_err(), "ACP has no messages for {name}");
                    continue;
                }
                let s = load(binary, name).unwrap();
                assert!(s.uses_only(known_steps(binary)), "{binary} {name}");
            }
        }
        assert!(load("fake-claude", "nope").is_err());
    }

    #[test]
    fn a_prompt_step_runs_the_case_the_prompt_ends_with() {
        let steps = json!([{ "prompt": "ends", "cases": { "slow": [{ "text": "a" }], "*": [{ "text": "b" }] } }, { "end": {} }]);
        let said = |prompt: &str, steps: &Value| {
            let (mut d, mut vars) = (Recorder::default(), Vars::default());
            vars.set("prompt", prompt);
            run(&scenario(steps.clone()).turn(1).unwrap().to_vec(), &vars, &mut None, &mut d).unwrap();
            d.seen.join(" ")
        };
        assert_eq!(said("do it slow\n", &steps), said("", &json!([{ "text": "a" }, { "end": {} }])));
        assert_eq!(said("slow or not", &steps), said("", &json!([{ "text": "b" }, { "end": {} }])));
        assert_eq!(said("x", &json!([{ "prompt": "ends", "cases": { "slow": [{ "text": "a" }] } }])), "");
    }

    #[test]
    fn placeholders_are_filled_once_and_unknown_ones_stay() {
        let mut d = Recorder::default();
        play(json!([{ "emit": { "$session": ["$session/$prompt", "$sessions $5 ${no$session} ${session}x$"] } }]), &mut d)
            .unwrap();
        assert_eq!(d.seen, [r#"emit {"$session":["s1/say $session","$sessions $5 ${nos1} s1x$"]}"#]);
    }

    #[test]
    fn blocks_are_picked_by_turn_and_a_directive_counts_its_own_turns() {
        let main = concat!(
            "{\"phase\":\"init\",\"steps\":[{\"stderr\":\"up\"}]}\n\n",
            "{\"phase\":\"turn\",\"n\":\"*\",\"steps\":[{\"exit\":9}]}\n",
            "{\"phase\":\"turn\",\"n\":2,\"steps\":[{\"exit\":2}]}\n",
        );
        let mut script = Script::new("fake-claude", Scenario::parse("m", main).unwrap());
        assert_eq!(script.init()[0].name, "stderr");
        let exit = |t: Turn| t.steps[0].value.clone();
        assert_eq!(exit(script.next_turn("a").unwrap()), 9);
        let other = script.next_turn("/scenario stream-text \nhello\nthere").unwrap();
        assert_eq!((other.steps[0].name.as_str(), other.prompt.as_str()), ("text", "hello\nthere"));
        assert_eq!(exit(script.next_turn("b").unwrap()), 2);
        assert_eq!(exit(script.next_turn("c").unwrap()), 9);
        assert!(script.next_turn("/scenario nope").is_err());
    }

    #[test]
    fn a_branch_follows_the_answer_and_falls_back_to_the_star_case() {
        let steps = json!([{ "mcp": { "tool": "approval" }, "branch": "/behavior", "cases": { "allow": [{ "end": {} }], "*": [{ "text": "$answer" }] } }]);
        let mut d = Recorder { answer: json!({ "behavior": "allow" }), ..Default::default() };
        assert_eq!(play(steps.clone(), &mut d), Ok(Outcome::Done { ended: true }));
        for answer in [json!({ "behavior": "deny" }), json!({})] {
            let mut d = Recorder { answer, ..Default::default() };
            assert_eq!(play(steps.clone(), &mut d), Ok(Outcome::Done { ended: false }));
            assert_eq!(d.seen.last().unwrap(), "text because true");
        }
        let only_allow = json!([{ "mcp": {}, "branch": "/behavior", "cases": { "allow": [] } }]);
        assert!(play(only_allow, &mut Recorder::default()).is_err());
        let mut d = Recorder::default();
        play(json!([{ "flag": "--resume", "cases": { "present": [{ "text": "a" }], "absent": [{ "text": "b" }] } }]), &mut d)
            .unwrap();
        assert_eq!(d.seen.last().unwrap(), "text a true");
    }

    #[test]
    fn text_keeps_every_character_in_the_asked_chunks_at_the_asked_rate() {
        let mut d = Recorder::default();
        let started = Instant::now();
        play(json!([{ "rate": 100 }, { "text": "ząb  b\nc d e", "chunks": 3 }]), &mut d).unwrap();
        assert!(started.elapsed() >= Duration::from_millis(50), "6 words at 100 a second");
        let deltas: Vec<&str> = d.seen.iter().filter_map(|s| s.strip_prefix("delta ")).collect();
        assert_eq!((deltas.len(), deltas.concat().as_str()), (3, "ząb  b\nc d e"));
        let mut d = Recorder::default();
        play(json!([{ "text": "one two", "chunks": 9 }, { "text": "" }]), &mut d).unwrap();
        assert_eq!(d.seen, ["delta one ", "delta two", "text one two true", "delta ", "text  true"]);
    }

    #[test]
    fn an_interrupt_stops_mid_text_with_what_was_sent() {
        // Wait 1 is before the step, 2 to 4 before the parts.
        let mut d = Recorder { stop_at: Some(4), ..Default::default() };
        assert_eq!(play(json!([{ "text": "a b c", "chunks": 3 }, { "end": {} }]), &mut d), Ok(Outcome::Interrupted));
        assert_eq!(d.seen, ["delta a ", "delta b ", "text a b  false"]);
    }

    #[test]
    fn broken_scenarios_name_their_line() {
        let bad = [
            "nope",
            r#"{"phase":"turn","steps":[]}"#,
            r#"{"phase":"turn","n":0,"steps":[]}"#,
            r#"{"phase":"init"}"#,
            r#"{"phase":"init","steps":[{}]}"#,
            r#"{"phase":"init","steps":[{"text":"a","emit":1}]}"#,
            r#"{"phase":"init","steps":[{"rate":0}]}"#,
            r#"{"phase":"init","steps":[{"text":"a","chunks":0}]}"#,
            r#"{"phase":"init","steps":[{"mcp":{},"branch":"/a"}]}"#,
            r#"{"phase":"init","steps":[{"mcp":{},"branch":"/a","cases":{"*":[{"exit":"x"}]}}]}"#,
        ];
        for line in bad {
            let e = Scenario::parse("b", &format!("\n{line}")).unwrap_err();
            assert!(e.starts_with("scenario \"b\" line 2: "), "{e}");
        }
        assert!(!scenario(json!([{ "mcp": {}, "branch": "/a", "cases": { "*": [{ "new": 1 }] } }])).uses_only(&["mcp"]));
    }

    #[test]
    fn uuids_have_the_version_4_layout_and_differ() {
        let id = random_uuid();
        assert_eq!(id.split('-').map(str::len).collect::<Vec<_>>(), [8, 4, 4, 4, 12]);
        assert!(id.as_bytes()[14] == b'4' && matches!(id.as_bytes()[19], b'8' | b'9' | b'a' | b'b'), "{id}");
        assert_ne!(id, random_uuid());
    }
}
