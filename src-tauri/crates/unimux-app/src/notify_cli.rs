//! `unimux --notify <wait id> [--payload-file <path>]`: an outside command wakes a wait of an agent. It only posts to the hook
//! server of the running app, whose port and token are in a file that only the user can read, so the token never shows up in a
//! command line. It is done before anything of the app starts.

use std::ffi::OsString;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, TcpStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;
use unimux_agents::hooks::MAX_NOTIFY_BODY;
use unimux_routines::is_wait_id;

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

/// What the command line asks for; the wait id may be anything.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NotifyArgs {
    pub wait_id: String,
    pub payload_file: Option<PathBuf>,
}

pub fn notify_arg() -> Option<NotifyArgs> {
    parse(std::env::args_os().skip(1))
}

/// `None` without `--notify`. Wrong arguments give an id that [`run`] refuses: the app must not start.
fn parse(mut args: impl Iterator<Item = OsString>) -> Option<NotifyArgs> {
    if args.next()? != "--notify" {
        return None;
    }
    let wait_id = args.next().unwrap_or_default().to_string_lossy().into_owned();
    let rest: Vec<OsString> = args.collect();
    Some(match rest.as_slice() {
        [] => NotifyArgs { wait_id, payload_file: None },
        [flag, file] if flag == "--payload-file" => NotifyArgs { wait_id, payload_file: Some(file.into()) },
        _ => NotifyArgs { wait_id: String::new(), payload_file: None },
    })
}

/// Posts the payload, says in one line how that went and answers the exit code: 0 delivered, 1 usage or payload error,
/// 2 refused by the app, 3 no app is running.
pub fn run(args: &NotifyArgs, data_dir: &Path) -> i32 {
    match notify(args, data_dir) {
        Ok(()) => {
            say(true, "unimux: delivered");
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
    match post(port, &token, &args.wait_id, &payload) {
        Ok(202) => Ok(()),
        Ok(status) => Err((REFUSED, format!("refused ({status})"))),
        Err(_) => Err((NOT_RUNNING, NO_APP.into())),
    }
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
    let text = std::fs::read_to_string(data_dir.join("hooks").join("notify.token")).ok()?;
    let file: Value = serde_json::from_str(&text).ok()?;
    let port = u16::try_from(file["port"].as_u64()?).ok()?;
    Some((port, file["token"].as_str()?.to_string()))
}

/// The status of the answer.
fn post(port: u16, token: &str, wait_id: &str, payload: &[u8]) -> io::Result<u16> {
    let mut stream = TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, port).into(), CONNECT_TIMEOUT)?;
    stream.set_read_timeout(Some(ANSWER_TIMEOUT))?;
    stream.set_write_timeout(Some(ANSWER_TIMEOUT))?;
    let head = format!(
        "POST /notify/{wait_id} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nx-unimux-token: {token}\r\nContent-Length: {}\r\n\
         Connection: close\r\n\r\n",
        payload.len()
    );
    stream.write_all(&[head.as_bytes(), payload].concat())?;
    let mut line = String::new();
    BufReader::new(stream.take(1024)).read_line(&mut line)?;
    let status = line.strip_prefix("HTTP/1.").and_then(|rest| rest.split(' ').nth(1)?.trim().parse().ok());
    status.ok_or_else(|| io::ErrorKind::InvalidData.into())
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
        let of = |words: &[&str]| parse(words.iter().map(OsString::from));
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
