//! fake-claude: stands in for `claude -p --input-format stream-json --output-format stream-json` and replays scenarios
//! (see the crate docs). It never calls a model, never touches a file outside `CLAUDE_CONFIG_DIR` and never reads the user's
//! config. It asks for an approval whenever the scenario does, whatever `--permission-mode` says.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::mpsc::{Receiver, RecvTimeoutError, TryRecvError, channel};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use unimux_fakeagents::claude::{self, Parent, ResultKind, Session, Totals, TurnResult, event};
use unimux_fakeagents::http::McpClient;
use unimux_fakeagents::transcript::{append_jsonl, claude_transcript_path};
use unimux_fakeagents::{
    Answer, Driver, FakeLog, Flow, Outcome, Script, Step, Summaries, Vars, random_uuid, run, stdin_messages, write_stdout,
};

const BINARY: &str = "fake-claude";
/// How long the fake waits between two looks at a running approval call.
const POLL: Duration = Duration::from_millis(10);

fn main() {
    let code = match FakeLog::from_env().and_then(Claude::start).and_then(Claude::serve) {
        Ok(code) => code,
        Err(e) => {
            eprintln!("{BINARY}: {e}");
            70
        }
    };
    std::process::exit(code);
}

/// The command line: the values after `flag` up to the next flag.
fn values(argv: &[String], flag: &str) -> Vec<String> {
    let at = argv.iter().position(|a| a == flag).map_or(argv.len(), |i| i + 1);
    argv[at..].iter().take_while(|a| !a.starts_with("--")).cloned().collect()
}

/// The servers of `--mcp-config` (files or JSON texts) by name.
fn mcp_servers(argv: &[String]) -> Result<Vec<(String, Value)>, String> {
    let mut out = Vec::new();
    for source in values(argv, "--mcp-config") {
        let text = if source.trim_start().starts_with('{') {
            source
        } else {
            std::fs::read_to_string(&source).map_err(|e| format!("{source}: {e}"))?
        };
        let config: Value = serde_json::from_str(&text).map_err(|e| format!("--mcp-config: {e}"))?;
        out.extend(config["mcpServers"].as_object().into_iter().flatten().map(|(name, server)| (name.clone(), server.clone())));
    }
    Ok(out)
}

/// The API message being written.
struct OpenMessage {
    id: String,
    /// Blocks finished so far.
    blocks: u64,
    has_tool: bool,
}

/// What a turn has written so far.
struct TurnState {
    number: u64,
    started: Instant,
    messages: u64,
    open: Option<OpenMessage>,
    /// Usage the frames of the turn show: its `end` step's.
    shown_usage: Value,
    last_text: String,
    /// The text of a failed API request: the turn ends with it.
    api_error: Option<String>,
    /// The last tool call: id, name and input.
    tool: Option<(String, String, Value)>,
    tools: u64,
    /// A tool call without its result.
    tool_open: bool,
    agent: Option<Parent>,
    denials: Vec<Value>,
    /// The content blocks for the session file.
    written: Vec<Value>,
    done: bool,
}

struct Claude {
    argv: Vec<String>,
    log: FakeLog,
    input: Receiver<Value>,
    input_open: bool,
    /// User messages that wait for their turn.
    queue: VecDeque<Value>,
    interrupted: bool,
    /// `{"keepsQueued":true}`: an older CLI, whose queue an interrupt cannot empty.
    keeps_queued: bool,
    /// `{"ownModel":"id"}`: the model the settings of the user name.
    own_model: Option<Value>,
    /// `{"lingersMs":n}`: it has that long to do after its stdin closed, and logs `ended` then.
    lingers_ms: Option<u64>,
    /// `{"answersNothing":true}`: it hangs, whatever it is asked.
    answers_nothing: bool,
    /// `{"noAsides":true}`: an older CLI, which answers no side questions.
    has_no_asides: bool,
    summaries: Summaries,
    /// The tokens of the conversation.
    context: u64,
    /// Nothing was said since the last summary.
    is_summed_up: bool,
    /// The steps of the start say how it behaves: nothing is read between them, or a fast client would be answered too early.
    starting: bool,
    session: Session,
    partial: bool,
    script: Script,
    vars: Vars,
    servers: Vec<(String, Value)>,
    mcp: Option<McpClient>,
    transcript: Option<PathBuf>,
    totals: Totals,
    turn: Option<TurnState>,
    turns: u64,
    results: u64,
    last_failed: bool,
}

impl Claude {
    fn start(log: FakeLog) -> Result<Claude, String> {
        let argv: Vec<String> = std::env::args_os().skip(1).map(|a| a.to_string_lossy().into_owned()).collect();
        let value = |flag: &str| values(&argv, flag).into_iter().next();
        let resumed = value("--resume");
        let fork = argv.iter().any(|a| a == "--fork-session");
        let id = match (&resumed, value("--session-id")) {
            (Some(old), _) if !fork => old.clone(),
            (_, new) => new.unwrap_or_else(random_uuid),
        };
        let cwd = std::env::current_dir().map_err(|e| e.to_string())?;
        let config = std::env::var_os("CLAUDE_CONFIG_DIR").filter(|d| !d.is_empty()).map(PathBuf::from);
        let file = |session: &str| config.as_ref().map(|dir| claude_transcript_path(dir, &cwd, session));
        let transcript = file(&id);
        if transcript.is_none() {
            log.write(&json!({ "transcript": null }));
        }
        let before = resumed.as_deref().and_then(file);
        let totals = match &before {
            Some(path) if claude::RESUME_CONTINUES_TOTALS => Totals::saved(path),
            _ => Totals::default(),
        };
        // CAPTURED from 2.1.358: it knows right after `--resume` how full the conversation is.
        let context = before.as_deref().and_then(claude::saved_context).unwrap_or(claude::EMPTY_CONTEXT);
        // Turns go on counting in a resumed session, so its message ids do not repeat.
        let turns = transcript.as_ref().and_then(|t| std::fs::read_to_string(t).ok()).map_or(0, |text| {
            text.lines().filter(|l| serde_json::from_str::<Value>(l).is_ok_and(|l| l["type"] == "user")).count() as u64
        });
        // DOCUMENTED: a `cd` of one command does not move the next.
        log.write(&json!({ "keepsFolder": std::env::var("CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR").is_ok_and(|v| v == "1") }));
        let servers = mcp_servers(&argv)?;
        let session = Session {
            id,
            model: value("--model").unwrap_or_else(|| "claude-fake".into()),
            cwd: cwd.to_string_lossy().into_owned(),
            permission_mode: value("--permission-mode").unwrap_or_else(|| "default".into()),
            mcp_servers: servers.iter().map(|(name, _)| name.clone()).collect(),
        };
        let mut vars = Vars::default();
        for (name, value) in [("session", &session.id), ("thread", &session.id), ("cwd", &session.cwd), ("model", &session.model)]
        {
            vars.set(name, value);
        }
        vars.set("sep", std::path::MAIN_SEPARATOR_STR);
        vars.set("resumed", resumed.unwrap_or_default());
        Ok(Claude {
            partial: argv.iter().any(|a| a == "--include-partial-messages"),
            input: stdin_messages(log.clone()),
            input_open: true,
            queue: VecDeque::new(),
            interrupted: false,
            keeps_queued: false,
            own_model: None,
            lingers_ms: None,
            answers_nothing: false,
            has_no_asides: false,
            summaries: Summaries::default(),
            context,
            is_summed_up: false,
            starting: true,
            script: Script::from_env(BINARY)?,
            mcp: None,
            turn: None,
            results: 0,
            last_failed: false,
            argv,
            log,
            session,
            vars,
            servers,
            transcript,
            totals,
            turns,
        })
    }

    /// Runs a turn per user message until stdin closes; the exit code then says whether the last turn failed, as the CLI's
    /// does.
    fn serve(mut self) -> Result<i32, String> {
        let mut rate = None;
        if let Outcome::Exit(code) = run(&self.script.init(), &self.vars.clone(), &mut rate, &mut self)? {
            return Ok(code);
        }
        self.starting = false;
        loop {
            if let Some(message) = self.queue.pop_front() {
                if let Some(code) = self.run_turn(&message, rate)? {
                    return Ok(code);
                }
            } else if self.input_open {
                match self.input.recv() {
                    Ok(message) => self.receive(message),
                    Err(_) => self.input_open = false,
                }
            } else {
                break;
            }
        }
        if self.results > 0 {
            self.write_transcript(&[claude::cost_state(&self.session.id, &self.totals)])?;
        }
        if let Some(ms) = self.lingers_ms {
            std::thread::sleep(Duration::from_millis(ms));
            self.log.write(&json!({ "ended": true }));
        }
        Ok(i32::from(self.last_failed))
    }

    /// Runs the turn of a user message; returns the exit code when the script ends the process.
    fn run_turn(&mut self, message: &Value, mut rate: Option<f64>) -> Result<Option<i32>, String> {
        let text = prompt_text(message);
        if text == "/compact" {
            self.compact();
            return Ok(None);
        }
        let turn = self.script.next_turn(&text)?;
        self.turns += 1;
        self.is_summed_up = false;
        self.begin(&turn.steps);
        self.write_transcript(&[claude::transcript_user(&self.session, &text)])?;
        write_stdout(&self.session.init());
        write_stdout(&self.session.requesting());
        self.vars.set("prompt", turn.prompt);
        self.vars.set("n", self.turns.to_string());
        let vars = self.vars.clone();
        match run(&turn.steps, &vars, &mut rate, self)? {
            Outcome::Exit(code) => return Ok(Some(code)),
            Outcome::Interrupted => self.finish(None),
            Outcome::Done { ended } if !ended => self.finish(Some(&json!({}))),
            Outcome::Done { .. } => {}
        }
        self.turn = None;
        Ok(None)
    }

    /// The user's own command: `/compact`. What it says comes in a turn, of which the session file has only the boundary here.
    fn compact(&mut self) {
        self.begin(&[]);
        write_stdout(&self.session.init());
        if self.turns == 0 || self.is_summed_up {
            let id = claude::message_id(&self.session.id, 0, self.results);
            let block = claude::text_block(claude::NOTHING_TO_COMPACT);
            write_stdout(&self.session.assistant(&id, &block, &claude::usage(&Value::Null), None, false));
            self.turn().last_text = claude::NOTHING_TO_COMPACT.into();
        } else {
            write_stdout(&self.session.compacting());
            if self.wait(Instant::now() + self.summaries.lasts) == Flow::Interrupted {
                self.finish(None);
                self.turn = None;
                return;
            }
            if let Some(why) = &self.summaries.fails {
                write_stdout(&self.session.compact_failed(why));
            } else {
                let before = std::mem::replace(&mut self.context, claude::EMPTY_CONTEXT);
                self.is_summed_up = true;
                let boundary = self.session.compact_boundary(before, claude::EMPTY_CONTEXT);
                write_stdout(&boundary);
                if let Err(e) = self.write_transcript(&[boundary]) {
                    eprintln!("{BINARY}: {e}");
                }
            }
        }
        self.finish(Some(&json!({})));
        self.turn = None;
    }

    fn begin(&mut self, steps: &[Step]) {
        self.interrupted = false;
        self.turn = Some(TurnState {
            number: self.turns,
            started: Instant::now(),
            messages: 0,
            open: None,
            shown_usage: claude::usage(find_end(steps).map_or(&Value::Null, |end| &end["usage"])),
            last_text: String::new(),
            api_error: None,
            tool: None,
            tools: 0,
            tool_open: false,
            agent: None,
            denials: Vec::new(),
            written: Vec::new(),
            done: false,
        });
    }

    /// The answer to a side question: the question again and how many came before it. "wait" gets none, "break" the error of
    /// an API that is not there.
    fn side_answer(&self, request: &Value) -> Option<Value> {
        let question = request["question"].as_str().unwrap_or_default();
        let before = request["history"].as_array().map_or(0, Vec::len);
        match question {
            "wait" => None,
            "break" => Some(claude::side_answer("(API error: 500)", true)),
            _ => Some(claude::side_answer(&format!("aside after {before}: {question}"), false)),
        }
    }

    fn turn(&mut self) -> &mut TurnState {
        self.turn.as_mut().expect("the step belongs to a turn block")
    }

    fn write_transcript(&self, lines: &[Value]) -> Result<(), String> {
        let Some(path) = &self.transcript else { return Ok(()) };
        append_jsonl(path, lines).map_err(|e| format!("{}: {e}", path.display()))
    }

    fn receive(&mut self, message: Value) {
        match message["type"].as_str() {
            Some("user") => self.queue.push_back(message),
            Some("control_request") if self.answers_nothing => {}
            Some("control_request") => {
                let queued: Vec<Value> = self.queue.iter().filter_map(|m| m.get("uuid").cloned()).collect();
                let is_interrupt = message["request"]["subtype"] == "interrupt";
                let cancels = is_interrupt && message["request"]["cancel_queued"] == true && !self.keeps_queued;
                let mut answer = claude::control_response(&message, &queued, cancels.then_some(queued.as_slice()));
                if let (Some(own), true) = (&self.own_model, message["request"]["subtype"] == "get_settings") {
                    answer["response"]["response"]["applied"]["model"] = own.clone();
                }
                let told = match message["request"]["subtype"].as_str() {
                    Some("initialize") if self.has_no_asides => {
                        answer["response"]["response"]["capabilities"] = json!([]);
                        None
                    }
                    Some("get_context_usage") => Some(claude::context_usage(self.context)),
                    Some("side_question") if !self.has_no_asides => match self.side_answer(&message["request"]) {
                        Some(told) => Some(told),
                        None => return,
                    },
                    _ => None,
                };
                if let Some(told) = told {
                    let id = &message["request_id"];
                    answer["response"] = json!({ "subtype": "success", "request_id": id, "response": told });
                }
                write_stdout(&answer);
                if cancels {
                    self.queue.clear();
                }
                if is_interrupt {
                    self.interrupted = self.turn.is_some();
                }
            }
            _ => {}
        }
    }

    fn stream(&self, event: Value) {
        if self.partial {
            write_stdout(&self.session.stream_event(event));
        }
    }

    /// The index of the next block, in the open API message or a new one.
    fn block_index(&mut self) -> u64 {
        let session = self.session.id.clone();
        let turn = self.turn();
        if let Some(open) = &turn.open {
            return open.blocks;
        }
        turn.messages += 1;
        let id = claude::message_id(&session, turn.number, turn.messages);
        turn.open = Some(OpenMessage { id: id.clone(), blocks: 0, has_tool: false });
        let mut usage = turn.shown_usage.clone();
        usage["output_tokens"] = json!(0);
        self.stream(event::message_start(&id, &self.session.model, &usage));
        0
    }

    /// Writes a finished block of the open message: the assistant frame comes before the block's stop event.
    fn finish_block(&mut self, block: Value, aborted: bool) {
        let turn = self.turn();
        turn.written.push(block.clone());
        let usage = turn.shown_usage.clone();
        let open = turn.open.as_mut().expect("a block starts in an open message");
        let (id, index) = (open.id.clone(), open.blocks);
        open.blocks += 1;
        open.has_tool |= block["type"] == "tool_use";
        write_stdout(&self.session.assistant(&id, &block, &usage, None, aborted));
        self.stream(event::block_stop(index));
    }

    fn close_message(&mut self, interrupted: bool) {
        let turn = self.turn();
        let usage = turn.shown_usage.clone();
        if let Some(open) = turn.open.take() {
            let reason = if open.has_tool { "tool_use" } else { "end_turn" };
            self.stream(event::message_delta((!interrupted).then_some(reason), &usage));
            self.stream(event::message_stop());
        }
    }

    /// Ends the turn with its `end` step, or as interrupted.
    fn finish(&mut self, end: Option<&Value>) {
        if self.turn().done {
            return;
        }
        self.close_message(end.is_none());
        let mut turn = self.turn.take().expect("a turn is running");
        let usage = claude::usage(end.map_or(&Value::Null, |e| &e["usage"]));
        if !claude::RESULT_TOTALS_CUMULATIVE {
            self.totals = Totals::default();
        }
        if usage != claude::usage(&Value::Null) {
            let cost = end.and_then(|e| e["costUsd"].as_f64()).unwrap_or(0.0);
            self.totals.add(&self.session.model, &usage, cost);
            self.context = claude::conversation(&usage);
        }
        let kind = match (end, &turn.api_error) {
            (None, _) => ResultKind::Interrupted(if turn.tool_open { "aborted_tools" } else { "aborted_streaming" }),
            (_, Some(text)) => ResultKind::ApiError(text),
            _ => ResultKind::Success(&turn.last_text),
        };
        self.last_failed = !matches!(kind, ResultKind::Success(_));
        let lines: Vec<Value> =
            turn.written.iter().map(|block| claude::transcript_assistant(&self.session, turn.number, block, &usage)).collect();
        if let Err(e) = self.write_transcript(&lines) {
            eprintln!("{BINARY}: {e}");
        }
        write_stdout(&self.session.result(&TurnResult {
            kind,
            index: self.results,
            duration_ms: turn.started.elapsed().as_millis() as u64,
            num_turns: turn.messages.max(1),
            usage,
            totals: &self.totals,
            denials: &turn.denials,
            queued: self.queue.len(),
        }));
        self.results += 1;
        turn.done = true;
        self.turn = Some(turn);
    }

    /// `{"toolUse":{"name","input","id"?,"inAgent"?}}`: a tool call of the main session, or of the running subagent.
    fn tool_use(&mut self, step: &Value) {
        let in_agent = step["inAgent"] == true;
        let turn = self.turn();
        turn.tools += 1;
        let own = format!("toolu_fake_{}_{}", turn.number, turn.tools);
        let id = step["id"].as_str().map_or(own, str::to_string);
        let name = step["name"].as_str().unwrap_or("").to_string();
        let input = step["input"].clone();
        let block = claude::tool_block(&id, &name, &input);
        turn.tool = Some((id.clone(), name.clone(), input.clone()));
        turn.tool_open = true;
        if let (true, Some(agent)) = (in_agent, turn.agent.clone()) {
            let (message, usage) = (format!("msg_fake_{}_{}", agent.agent_id, turn.tools), claude::usage(&Value::Null));
            write_stdout(&self.session.assistant(&message, &block, &usage, Some(&agent), false));
            return;
        }
        let index = self.block_index();
        self.stream(event::tool_start(index, &id, &name));
        self.stream(event::tool_delta(index, &input));
        self.finish_block(block, false);
        if name == claude::SUBAGENT_TOOL {
            self.close_message(false);
            let field = |key: &str| input[key].as_str().unwrap_or("").to_string();
            let agent = Parent {
                agent_id: format!("agent_fake_{}", self.turns),
                agent_type: field("subagent_type"),
                description: field("description"),
                tool_use_id: id,
            };
            for frame in self.session.subagent_start(&agent, &field("prompt")) {
                write_stdout(&frame);
            }
            self.turn().agent = Some(agent);
        }
    }

    /// `{"toolResult":{"content","isError"?,"output"?,"id"?,"inAgent"?}}`: the result of a tool call, the last one by default.
    fn tool_result(&mut self, step: &Value) -> Result<(), String> {
        self.close_message(false);
        let turn = self.turn();
        let id =
            step["id"].as_str().or(turn.tool.as_ref().map(|t| t.0.as_str())).ok_or("a toolResult needs a toolUse before it")?;
        let id = id.to_string();
        turn.tool_open = false;
        let agent = turn.agent.clone().filter(|_| step["inAgent"] == true);
        let content = step["content"].as_str().unwrap_or("");
        write_stdout(&self.session.tool_result(&id, content, step["isError"] == true, step.get("output"), agent.as_ref()));
        Ok(())
    }

    /// Asks the approval tool: `{"mcp":{"tool","arguments"?}}`, the arguments by default those of the last tool call.
    fn ask(&mut self, step: &Value) -> Result<Option<Value>, String> {
        let arguments = match (step.get("arguments"), &self.turn().tool) {
            (Some(own), _) => own.clone(),
            (None, Some((id, name, input))) => claude::approval_arguments(id, name, input),
            (None, None) => return Err("an mcp step needs arguments or a toolUse before it".into()),
        };
        let deny = |message: &str| Ok(Some(json!({ "behavior": "deny", "message": message })));
        let tool = step["tool"].as_str().unwrap_or("approval").to_string();
        let prompt_tool = values(&self.argv, "--permission-prompt-tool").into_iter().next().unwrap_or_default();
        let Some(server) = prompt_tool.strip_prefix("mcp__").and_then(|t| t.strip_suffix(&format!("__{tool}"))) else {
            return deny(claude::NO_APPROVAL);
        };
        let mut client = match self.mcp.take() {
            Some(client) => client,
            None => match self.servers.iter().find(|(name, _)| name == server) {
                Some((_, config)) => McpClient::new(config)?,
                None => return deny(claude::NO_APPROVAL),
            },
        };
        let cancel = client.cancel_handle();
        let (tx, rx) = channel();
        std::thread::spawn(move || {
            let answer = client.call_tool(&tool, arguments);
            let _ = tx.send((client, answer));
        });
        let (client, answer) = loop {
            if self.wait(Instant::now() + POLL) == Flow::Interrupted {
                cancel.cancel();
                return Ok(None);
            }
            match rx.try_recv() {
                Ok(done) => break done,
                Err(TryRecvError::Empty) => {}
                Err(TryRecvError::Disconnected) => return Err("the MCP call ended without an answer".into()),
            }
        };
        self.mcp = Some(client);
        match answer {
            Ok((request, response)) => {
                self.log.write(&json!({ "mcp": { "request": request, "response": response } }));
                Ok(Some(claude::approval_answer(&response)))
            }
            Err(e) => {
                eprintln!("{BINARY}: {tool_name}: {e}", tool_name = prompt_tool);
                self.mcp = None;
                deny(claude::NO_APPROVAL)
            }
        }
    }
}

impl Driver for Claude {
    fn emit(&mut self, message: Value) {
        write_stdout(&message);
    }

    fn text_start(&mut self) {
        let index = self.block_index();
        self.stream(event::text_start(index));
    }

    fn text_delta(&mut self, delta: &str) {
        let index = self.block_index();
        self.stream(event::text_delta(index, delta));
    }

    fn text_end(&mut self, text: &str, complete: bool) {
        self.turn().last_text = text.to_string();
        self.finish_block(claude::text_block(text), !complete);
    }

    fn end(&mut self, value: &Value) {
        self.finish(Some(value));
    }

    fn wait(&mut self, until: Instant) -> Flow {
        if self.starting && until <= Instant::now() {
            return Flow::Go;
        }
        loop {
            while let Ok(message) = self.input.try_recv() {
                self.receive(message);
            }
            if self.interrupted {
                self.interrupted = false;
                return Flow::Interrupted;
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Flow::Go;
            }
            match self.input.recv_timeout(left) {
                Ok(message) => self.receive(message),
                Err(RecvTimeoutError::Timeout) => {}
                // Closing stdin does not stop a running turn.
                Err(RecvTimeoutError::Disconnected) => std::thread::sleep(left),
            }
        }
    }

    fn call(&mut self, step: &str, value: &Value) -> Result<Option<Answer>, String> {
        if step != "mcp" {
            return Err(format!("unknown step \"{step}\""));
        }
        self.close_message(false);
        let Some(decision) = self.ask(value)? else { return Ok(None) };
        let turn = self.turn();
        if let (true, Some((id, name, input))) = (decision["behavior"] == "deny", &turn.tool) {
            turn.denials.push(json!({ "tool_name": name, "tool_use_id": id, "tool_input": input }));
        }
        Ok(Some(Answer { text: Some(claude::approval_text(&decision)), value: decision }))
    }

    fn custom(&mut self, step: &str, value: &Value) -> Result<(), String> {
        if self.summaries.set(step, value) {
            return Ok(());
        }
        match step {
            "toolUse" => self.tool_use(value),
            "toolResult" => self.tool_result(value)?,
            "keepsQueued" => self.keeps_queued = true,
            "ownModel" => self.own_model = Some(value.clone()),
            "answersNothing" => self.answers_nothing = true,
            "noAsides" => self.has_no_asides = true,
            "lingersMs" => self.lingers_ms = value.as_u64(),
            "rateLimit" => write_stdout(&self.session.rate_limit(value)),
            "apiError" => {
                self.close_message(false);
                let text = value["text"].as_str().unwrap_or("").to_string();
                write_stdout(&self.session.api_error(
                    value["error"].as_str().unwrap_or("unknown"),
                    value["apiError"].as_str(),
                    &text,
                ));
                self.turn().api_error = Some(text);
            }
            _ => return Err(format!("unknown step \"{step}\"")),
        }
        Ok(())
    }

    fn has_flag(&self, flag: &str) -> bool {
        self.argv.iter().any(|a| a == flag)
    }
}

/// The text of a user message: its string content or its text blocks.
fn prompt_text(message: &Value) -> String {
    match &message["message"]["content"] {
        Value::String(text) => text.clone(),
        Value::Array(blocks) => blocks.iter().filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    }
}

/// The first `end` step of a script: what its frames show as usage before the turn ends.
fn find_end(steps: &[unimux_fakeagents::Step]) -> Option<&Value> {
    steps.iter().find_map(|s| if s.name == "end" { Some(&s.value) } else { s.cases.iter().find_map(|(_, c)| find_end(c)) })
}
