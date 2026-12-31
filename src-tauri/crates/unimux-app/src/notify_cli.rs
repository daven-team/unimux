//! `unimux --notify <wait id> [--payload-file <path>]`: an outside command wakes a wait of an agent. It only posts to the hook
//! server of the running app, whose port and token are in a file that only the user can read, so the token never shows up in a
//! command line. It is done before anything of the app starts.
//!
//! `unimux --run <automation id> [--payload-file <path>]` starts an automation with a webhook the same way: a script needs no
//! token for it, because the command reads it where only the user can.

use std::ffi::OsString;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, TcpStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;
use unimux_agents::hooks::MAX_NOTIFY_BODY;
use unimux_routines::hook::is_routine_id;
use unimux_routines::is_wait_id;

use crate::routines::webhook::port_file;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
/// How long the app has to take the payload and answer.
const ANSWER_TIMEOUT: Duration = Duration::from_secs(10);

// The exit codes.
const DELIVERED: i32 = 0;
const BAD_CALL: i32 = 1;
const REFUSED: i32 = 2;
const NOT_RUNNING: i32 = 3;

const USAGE: &str = "usage: unimux --notify <wait id> [--payload-file <path>]";
const NO_APP: &str = "unimux is not running";
const RUN_USAGE: &str = "usage: unimux --run <automation id> [--payload-file <path>]";
const NO_ROUTINE: &str = "no automation with a webhook has this id";
const NO_LISTENER: &str = "unimux is not running, or this automation is off";

/// What the command line asks for; the wait id may be anything.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NotifyArgs {
    pub wait_id: String,
    pub payload_file: Option<PathBuf>,
}

/// The same for `--run`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunArgs {
    pub routine_id: String,
    pub payload_file: Option<PathBuf>,
}

pub fn notify_arg() -> Option<NotifyArgs> {
    parse_notify(std::env::args_os().skip(1))
}

pub fn run_arg() -> Option<RunArgs> {
    parse_run(std::env::args_os().skip(1))
}

fn parse_notify(args: impl Iterator<Item = OsString>) -> Option<NotifyArgs> {
    parse(args, "--notify").map(|(wait_id, payload_file)| NotifyArgs { wait_id, payload_file })
}

fn parse_run(args: impl Iterator<Item = OsString>) -> Option<RunArgs> {
    parse(args, "--run").map(|(routine_id, payload_file)| RunArgs { routine_id, payload_file })
}

/// `None` without `mode`. Wrong arguments give an id that is refused: the app must not start.
fn parse(mut args: impl Iterator<Item = OsString>, mode: &str) -> Option<(String, Option<PathBuf>)> {
    if args.next()? != mode {
        return None;
    }
    let id = args.next().unwrap_or_default().to_string_lossy().into_owned();
    let rest: Vec<OsString> = args.collect();
    Some(match rest.as_slice() {
        [] => (id, None),
        [flag, file] if flag == "--payload-file" => (id, Some(file.into())),
        _ => (String::new(), None),
    })
}

/// Posts the payload, says in one line how that went and answers the exit code: 0 delivered, 1 usage or payload error,
/// 2 refused by the app, 3 no app is running.
pub fn run(args: &NotifyArgs, data_dir: &Path) -> i32 {
    told(notify(args, data_dir), "delivered")
}

/// Starts the automation, says in one line how that went and answers the exit code: 0 started, 1 usage or payload error or an
/// unknown automation, 2 refused by the app (it still works, is paused or has no runs left today), 3 nobody listens.
pub fn run_routine(args: &RunArgs, data_dir: &Path) -> i32 {
    told(start(args, data_dir), "started")
}

fn told(result: Result<(), (i32, String)>, done: &str) -> i32 {
    match result {
        Ok(()) => {
            say(true, &format!("unimux: {done}"));
            DELIVERED
        }
        Err((code, why)) => {
            say(false, &format!("unimux: {why}"));
            code
        }
    }
}

fn notify(args: &NotifyArgs, data_dir: &Path) -> Result<(), (i32, String)> {
    if !is_wait_id(&args.wait_id) {
        return Err((BAD_CALL, USAGE.into()));
    }
    let payload = args.payload_file.as_deref().map(read_payload).transpose().map_err(|why| (BAD_CALL, why))?.unwrap_or_default();
    let (port, token) = running_app(data_dir).ok_or_else(|| (NOT_RUNNING, NO_APP.to_string()))?;
    match post(port, &format!("/notify/{}", args.wait_id), &format!("x-unimux-token: {token}"), &payload) {
        Ok((202, _)) => Ok(()),
        Ok((status, _)) => Err((REFUSED, format!("refused ({status})"))),
        Err(_) => Err((NOT_RUNNING, NO_APP.into())),
    }
}

fn start(args: &RunArgs, data_dir: &Path) -> Result<(), (i32, String)> {
    let bad = |why: String| (BAD_CALL, why);
    if !is_routine_id(&args.routine_id) {
        return Err(bad(RUN_USAGE.into()));
    }
    let payload = args.payload_file.as_deref().map(read_payload).transpose().map_err(bad)?.unwrap_or_default();
    let token = routine_token(data_dir, &args.routine_id).ok_or_else(|| bad(NO_ROUTINE.into()))?;
    let nobody = || (NOT_RUNNING, NO_LISTENER.to_string());
    let port = read_json(&port_file(data_dir)).and_then(|file| port_in(&file)).ok_or_else(nobody)?;
    match post(port, &format!("/run/{}", args.routine_id), &format!("Authorization: Bearer {token}"), &payload) {
        Ok((202, _)) => Ok(()),
        // Turned off since.
        Ok((404, _)) => Err(nobody()),
        Ok((status, body)) => {
            let why = serde_json::from_str::<Value>(&body).ok().and_then(|answer| Some(answer["error"].as_str()?.to_string()));
            Err((REFUSED, why.unwrap_or_else(|| format!("refused ({status})"))))
        }
        Err(_) => Err(nobody()),
    }
}

/// The token of an automation with a webhook, from the file of the app.
fn routine_token(data_dir: &Path, id: &str) -> Option<String> {
    let file = read_json(&data_dir.join("automation").join("routines.json"))?;
    let routine = file["routines"].as_array()?.iter().find(|routine| routine["id"] == id)?;
    let token = routine["hookToken"].as_str().filter(|_| routine["schedule"]["kind"] == "webhook")?;
    // It goes into a header as it is.
    token.bytes().all(|b| b.is_ascii_hexdigit()).then(|| token.to_string())
}

fn read_json(file: &Path) -> Option<Value> {
    serde_json::from_str(&std::fs::read_to_string(file).ok()?).ok()
}

fn port_in(file: &Value) -> Option<u16> {
    u16::try_from(file["port"].as_u64()?).ok()
}

fn read_payload(file: &Path) -> Result<Vec<u8>, String> {
    let mut payload = Vec::new();
    let read = std::fs::File::open(file).and_then(|f| f.take(MAX_NOTIFY_BODY as u64 + 1).read_to_end(&mut payload));
    match read {
        Err(e) => Err(format!("cannot read the payload file: {e}")),
        Ok(size) if size > MAX_NOTIFY_BODY => Err("payload too large".into()),
        Ok(_) => Ok(payload),
    }
}

/// The port and the token of the running app.
fn running_app(data_dir: &Path) -> Option<(u16, String)> {
    let file = read_json(&data_dir.join("hooks").join("notify.token"))?;
    Some((port_in(&file)?, file["token"].as_str()?.to_string()))
}

/// The status and the body of the answer.
fn post(port: u16, path: &str, credential: &str, payload: &[u8]) -> io::Result<(u16, String)> {
    let mut stream = TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, port).into(), CONNECT_TIMEOUT)?;
    stream.set_read_timeout(Some(ANSWER_TIMEOUT))?;
    stream.set_write_timeout(Some(ANSWER_TIMEOUT))?;
    let head = format!(
        "POST {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{credential}\r\nContent-Length: {}\r\n\
         Connection: close\r\n\r\n",
        payload.len()
    );
    stream.write_all(&[head.as_bytes(), payload].concat())?;
    let (mut answer, mut line, mut rest) = (BufReader::new(stream.take(4096)), String::new(), String::new());
    answer.read_line(&mut line)?;
    let status = line.strip_prefix("HTTP/1.").and_then(|rest| rest.split(' ').nth(1)?.trim().parse().ok());
    // The status is what counts.
    let _ = answer.read_to_string(&mut rest);
    let body = rest.split_once("\r\n\r\n").map(|(_, body)| body.to_string()).unwrap_or_default();
    Ok((status.ok_or(io::ErrorKind::InvalidData)?, body))
}

/// One line for the user or the script that called.
fn say(ok: bool, line: &str) {
    #[cfg(windows)]
    if !console::has_output(ok) && console::say(line).is_ok() {
        return;
    }
    let _ = if ok { writeln!(io::stdout(), "{line}") } else { writeln!(io::stderr(), "{line}") };
}

/// The app is no console program: started from a console without a redirect it has no output of its own.
#[cfg(windows)]
mod console {
    use std::io::{self, Write};
    use std::os::windows::io::{AsHandle, AsRawHandle};

    use windows::Win32::System::Console::{ATTACH_PARENT_PROCESS, AttachConsole};

    pub fn has_output(ok: bool) -> bool {
        // A handle that is not valid cannot be cloned.
        fn is_open(output: &(impl AsHandle + AsRawHandle)) -> bool {
            !output.as_raw_handle().is_null() && output.as_handle().try_clone_to_owned().is_ok()
        }
        if ok { is_open(&io::stdout()) } else { is_open(&io::stderr()) }
    }

    pub fn say(line: &str) -> io::Result<()> {
        // SAFETY: takes no pointers; it fails when the caller has no console.
        unsafe { AttachConsole(ATTACH_PARENT_PROCESS) }.map_err(io::Error::other)?;
        let mut console = std::fs::OpenOptions::new().write(true).open("CONOUT$")?;
        writeln!(console, "{line}")
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use parking_lot::Mutex;
    use serde_json::json;
    use unimux_agents::hooks::{HookServer, HookSignal};

    use super::*;

    const ID: &str = "0f8e7a5c-8a8b-4c4d-9e9f-0a1b2c3d4e5f";

    fn args(wait_id: &str, payload_file: Option<PathBuf>) -> NotifyArgs {
        NotifyArgs { wait_id: wait_id.into(), payload_file }
    }

    #[test]
    fn only_the_notify_mode_takes_the_command_line() {
        let of = |words: &[&str]| parse_notify(words.iter().map(OsString::from));
        assert_eq!(of(&[]), None);
        assert_eq!(of(&["C:/notes.md"]), None);
        assert_eq!(of(&["--notify", ID]), Some(args(ID, None)));
        assert_eq!(of(&["--notify", ID, "--payload-file", "out.txt"]), Some(args(ID, Some("out.txt".into()))));
        for wrong in [&["--notify"][..], &["--notify", ID, "--payload-file"], &["--notify", ID, "out.txt"]] {
            let args = of(wrong).unwrap();
            assert_eq!(run(&args, Path::new("no-such-folder")), 1, "{wrong:?}");
        }
    }

    #[test]
    fn not_running_and_bad_args() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(run(&args(ID, None), dir.path()), 3);
        assert_eq!(run(&args("nope", None), dir.path()), 1);
        assert_eq!(run(&args(ID, Some(dir.path().join("missing.txt"))), dir.path()), 1);
        // The file of a run that ended without cleaning up: nobody listens there any more.
        let port = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap().local_addr().unwrap().port();
        write_token(dir.path(), port, "t");
        assert_eq!(run(&args(ID, None), dir.path()), 3);
    }

    fn write_token(data_dir: &Path, port: u16, token: &str) {
        let hooks = data_dir.join("hooks");
        std::fs::create_dir_all(&hooks).unwrap();
        let text = json!({ "version": 1, "port": port, "token": token }).to_string();
        std::fs::write(hooks.join("notify.token"), text).unwrap();
    }

    #[tokio::test]
    async fn oversize_and_binary_payloads() {
        let dir = tempfile::tempdir().unwrap();
        let server = HookServer::new();
        let signals: Arc<Mutex<Vec<HookSignal>>> = Arc::default();
        let heard = signals.clone();
        server.set_handler(Arc::new(move |signal| heard.lock().push(signal)));
        let port = server.start().await.unwrap();
        write_token(dir.path(), port, server.notify_token());
        let payload = |name: &str, bytes: &[u8]| {
            let file = dir.path().join(name);
            std::fs::write(&file, bytes).unwrap();
            Some(file)
        };
        let call = async |payload_file| {
            let (args, data_dir) = (args(ID, payload_file), dir.path().to_path_buf());
            tokio::task::spawn_blocking(move || run(&args, &data_dir)).await.unwrap()
        };
        assert_eq!(call(payload("big.bin", &[b'a'; 70_000])).await, 1);
        assert!(signals.lock().is_empty());
        assert_eq!(call(payload("bin.bin", &[0xff, 0xfe, b'o', b'k'])).await, 0);
        assert_eq!(call(payload("full.bin", &[b'a'; MAX_NOTIFY_BODY])).await, 0);
        assert_eq!(call(None).await, 0);
        let notify = |payload: &str| HookSignal::Notify { wait_id: ID.into(), payload: payload.into() };
        assert_eq!(*signals.lock(), [notify("\u{fffd}\u{fffd}ok"), notify(&"a".repeat(MAX_NOTIFY_BODY)), notify("")]);

        write_token(dir.path(), port, "00000000000000000000000000000000");
        assert_eq!(call(None).await, 2);
        assert_eq!(signals.lock().len(), 3);
        server.stop();
    }
}
