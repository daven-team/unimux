//! The address that starts a routine from outside: a listener on this computer only, open while an enabled routine has one.
//! What a request may say is decided in `unimux_routines::hook`; no header here ever lets a web page in, and no line of the log
//! has more of a request than the port.

use std::convert::Infallible;
use std::io;
use std::net::{Ipv4Addr, TcpListener};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Weak, mpsc};
use std::time::Duration;

use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper::body::Incoming;
use hyper::header::{ALLOW, CACHE_CONTROL, CONNECTION, CONTENT_LENGTH, CONTENT_TYPE, HeaderValue};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use parking_lot::Mutex;
use serde_json::{Value, json};
use tokio::sync::{Notify, Semaphore, watch};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;
use unimux_core::json_file::{ensure_private_dir, write_private_file};
use unimux_routines::hook::{self, Answer, DEFAULT_PORT, Head, MAX_BODY};
use unimux_routines::{RoutineEngine, notify_command_line};

use super::RoutineService;
use crate::context::AppContext;

/// How long the head of a request may take, and how long its body.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 5 });
/// The longest a connection lasts, whatever it does.
const CONNECTION_TIMEOUT: Duration = Duration::from_secs(20);
/// More of them wait until one of these ends.
const CONNECTIONS: usize = 8;
/// So much of a body that is too large is read, so that its sender gets to read the answer.
const MAX_DRAIN: usize = 1024 * 1024;
const MAX_HEAD: usize = 16 * 1024;
/// When a port that another program had is tried again.
const TRY_AGAIN: Duration = Duration::from_secs(60);

/// What starts a routine with `Schedule::Webhook`. The only answer that carries its token.
pub struct HookAddress {
    pub url: String,
    /// The same as a command of unimux.
    pub command: String,
    pub token: String,
    pub port: u16,
    /// Another program has the port; this one is free.
    pub free_port: Option<u16>,
}

impl RoutineService {
    /// The address of a routine, with a new token when it has none or `renew` asks for one. `Err` is a message key.
    pub fn hook(&self, id: &str, renew: bool) -> Result<HookAddress, String> {
        let token = self.engine.hook_token(id, renew)?;
        self.listener.sync();
        let port = self.listener.port();
        let binary = std::env::current_exe().map_err(|e| e.to_string())?;
        let argv = [binary.to_string_lossy().into_owned(), "--run".into(), id.to_string()];
        Ok(HookAddress {
            url: format!("http://127.0.0.1:{port}/run/{id}"),
            command: notify_command_line(&argv, cfg!(windows)),
            token,
            port,
            free_port: self.listener.free_port(),
        })
    }
}

/// Where a `--run` process finds the listener of the running app.
pub fn port_file(data_dir: &Path) -> PathBuf {
    data_dir.join("hooks").join("webhook.port")
}

/// The port the user chose, else the usual one.
pub fn port_of(state: &Value) -> u16 {
    let chosen = state.pointer("/settings/webhookPort").and_then(Value::as_u64);
    chosen.and_then(|port| u16::try_from(port).ok()).filter(|port| *port > 0).unwrap_or(DEFAULT_PORT)
}

/// Keeps the listener as the routines and the settings want it.
pub struct HookListener {
    engine: Weak<RoutineEngine>,
    ctx: Weak<AppContext>,
    now: Mutex<Now>,
    poked: Notify,
}

#[derive(Default)]
struct Now {
    open: Option<Open>,
    /// The port that another program has, and a free one.
    taken: Option<(u16, Option<u16>)>,
    /// unimux quits.
    closed: bool,
}

struct Open {
    port: u16,
    stop: CancellationToken,
    /// Hears that the socket is gone.
    ended: mpsc::Receiver<()>,
}

impl HookListener {
    pub fn new(ctx: &Arc<AppContext>, engine: &Arc<RoutineEngine>) -> Arc<HookListener> {
        let (engine, ctx) = (Arc::downgrade(engine), Arc::downgrade(ctx));
        Arc::new(HookListener { engine, ctx, now: Mutex::default(), poked: Notify::new() })
    }

    /// The port that an address names, also while nobody listens there.
    fn port(&self) -> u16 {
        self.ctx.upgrade().map_or(DEFAULT_PORT, |ctx| port_of(&ctx.state.get()))
    }

    fn free_port(&self) -> Option<u16> {
        self.now.lock().taken.and_then(|(_, free)| free)
    }

    /// Where to listen; `None` while no request could start anything.
    fn wanted(&self) -> Option<u16> {
        self.engine.upgrade().is_some_and(|engine| engine.listens()).then(|| self.port())
    }

    fn is_as_wanted(&self) -> bool {
        let wanted = self.wanted();
        let now = self.now.lock();
        now.closed || (now.open.as_ref().map(|open| open.port) == wanted && (wanted.is_some() || now.taken.is_none()))
    }

    /// Opens or closes the address. Writes a file, so not on an async worker.
    pub fn sync(&self) {
        let wanted = self.wanted();
        let mut now = self.now.lock();
        if now.closed || (wanted.is_some() && now.open.as_ref().map(|open| open.port) == wanted) {
            return;
        }
        self.shut(&mut now);
        let before = now.taken.take();
        let (Some(port), Some(ctx)) = (wanted, self.ctx.upgrade()) else { return };
        match self.listen(port) {
            Ok(open) => {
                now.open = Some(open);
                let file = port_file(&ctx.data_dir);
                let written = ensure_private_dir(file.parent().unwrap_or(&ctx.data_dir))
                    .and_then(|()| write_private_file(&file, &json!({ "version": 1, "port": port }).to_string()));
                if let Err(e) = written {
                    ctx.crash.warn(&format!("routines: webhook.port was not written: {e}"));
                }
            }
            Err(e) => {
                if before.is_none_or(|(taken, _)| taken != port) {
                    ctx.crash.warn(&format!("routines: cannot listen for webhooks at port {port}: {e}"));
                }
                now.taken = Some((port, free_after(port)));
            }
        }
    }

    fn shut(&self, now: &mut Now) {
        let Some(open) = now.open.take() else { return };
        open.stop.cancel();
        // The same port may be opened again right away.
        let _ = open.ended.recv_timeout(Duration::from_secs(1));
        if let Some(ctx) = self.ctx.upgrade() {
            let _ = std::fs::remove_file(port_file(&ctx.data_dir));
        }
    }

    /// For good: unimux quits.
    pub fn close(&self) {
        let mut now = self.now.lock();
        now.closed = true;
        self.shut(&mut now);
    }

    /// The settings changed.
    pub fn poke(&self) {
        self.poked.notify_one();
    }

    /// Follows the routines, until there is no engine any more.
    pub async fn follow(self: Arc<Self>, mut changed: watch::Receiver<u64>) {
        loop {
            if !self.is_as_wanted() {
                let me = self.clone();
                let _ = tokio::task::spawn_blocking(move || me.sync()).await;
            }
            let is_taken = self.now.lock().taken.is_some();
            let again = async {
                match is_taken {
                    true => tokio::time::sleep(TRY_AGAIN).await,
                    false => std::future::pending().await,
                }
            };
            tokio::select! {
                answer = changed.changed() => {
                    if answer.is_err() {
                        break;
                    }
                }
                () = self.poked.notified() => {}
                () = again => {}
            }
        }
        self.close();
    }

    fn listen(&self, port: u16) -> io::Result<Open> {
        let listener = bind(port)?;
        listener.set_nonblocking(true)?;
        let (stop, (gone, ended)) = (CancellationToken::new(), mpsc::channel());
        let (engine, stopped) = (self.engine.clone(), stop.clone());
        tauri::async_runtime::spawn(async move {
            if let Ok(listener) = tokio::net::TcpListener::from_std(listener) {
                accept_loop(listener, port, engine, stopped).await;
            }
            let _ = gone.send(());
        });
        Ok(Open { port, stop, ended })
    }
}

/// Never an address that another computer can reach.
fn bind(port: u16) -> io::Result<TcpListener> {
    TcpListener::bind((Ipv4Addr::LOCALHOST, port))
}

/// The next port that is free, so that the user keeps a number that looks like the old one.
fn free_after(port: u16) -> Option<u16> {
    let near = (1..=20).filter_map(|n| port.checked_add(n)).find(|port| bind(*port).is_ok());
    near.or_else(|| bind(0).ok()?.local_addr().ok().map(|at| at.port()))
}

async fn accept_loop(listener: tokio::net::TcpListener, port: u16, engine: Weak<RoutineEngine>, stop: CancellationToken) {
    let places = Arc::new(Semaphore::new(CONNECTIONS));
    loop {
        let next = async {
            let place = places.clone().acquire_owned().await;
            (place, listener.accept().await)
        };
        let (place, accepted) = tokio::select! {
            next = next => next,
            () = stop.cancelled() => return,
        };
        let Ok((stream, _)) = accepted else {
            tokio::time::sleep(Duration::from_millis(10)).await;
            continue;
        };
        let engine = engine.clone();
        tokio::spawn(async move {
            let _place = place;
            let service = service_fn(move |request: Request<Incoming>| {
                let engine = engine.clone();
                async move { Ok::<_, Infallible>(respond(&answer(engine, port, request).await)) }
            });
            let mut http = http1::Builder::new();
            http.timer(TokioTimer::new()).header_read_timeout(REQUEST_TIMEOUT).keep_alive(false).max_buf_size(MAX_HEAD);
            let _ = tokio::time::timeout(CONNECTION_TIMEOUT, http.serve_connection(TokioIo::new(stream), service)).await;
        });
    }
}

async fn answer(engine: Weak<RoutineEngine>, port: u16, request: Request<Incoming>) -> Answer {
    let deadline = Instant::now() + REQUEST_TIMEOUT;
    let (head, mut body) = request.into_parts();
    let target = head.uri.to_string();
    let headers: Vec<(&str, &[u8])> = head.headers.iter().map(|(name, value)| (name.as_str(), value.as_bytes())).collect();
    let call = match hook::read(&Head { method: head.method.as_str(), target: &target, headers: &headers }, port) {
        Ok(call) => call,
        Err(refused) => {
            // An answer before the end of the request would reach its sender as a broken connection.
            let _ = read_body(&mut body, deadline).await;
            return refused;
        }
    };
    let told = head.headers.get(CONTENT_LENGTH).and_then(|size| size.to_str().ok()?.parse::<u64>().ok());
    if told.is_some_and(|size| size > MAX_DRAIN as u64) {
        return Answer::TooLarge;
    }
    let payload = match read_body(&mut body, deadline).await {
        Ok(payload) => payload,
        Err(refused) => return refused,
    };
    let (id, token) = (call.routine_id.to_string(), call.token.to_vec());
    let Some(engine) = engine.upgrade() else { return Answer::NotFound };
    // It writes the file of the routines.
    let start = move || engine.start_by_hook(&id, &token, &String::from_utf8_lossy(&payload));
    tokio::task::spawn_blocking(start).await.unwrap_or(Answer::Failed)
}

/// The whole body, whatever it is.
async fn read_body(body: &mut Incoming, deadline: Instant) -> Result<Vec<u8>, Answer> {
    let (mut kept, mut size) = (Vec::new(), 0);
    loop {
        let frame = match tokio::time::timeout_at(deadline, body.frame()).await {
            Ok(Some(Ok(frame))) => frame,
            Ok(None) if size > MAX_BODY => return Err(Answer::TooLarge),
            Ok(None) => return Ok(kept),
            Ok(Some(Err(_))) | Err(_) => return Err(Answer::TooSlow),
        };
        let Ok(data) = frame.into_data() else { continue };
        size += data.len();
        if size > MAX_DRAIN {
            return Err(Answer::TooLarge);
        }
        if size <= MAX_BODY {
            kept.extend_from_slice(&data);
        }
    }
}

fn respond(answer: &Answer) -> Response<Full<Bytes>> {
    let mut response = Response::new(Full::new(Bytes::from(answer.body().to_string())));
    *response.status_mut() = StatusCode::from_u16(answer.status()).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    let headers = response.headers_mut();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(CONNECTION, HeaderValue::from_static("close"));
    if *answer == Answer::OnlyPost {
        headers.insert(ALLOW, HeaderValue::from_static("POST"));
    }
    response
}

#[cfg(test)]
#[path = "webhook_tests.rs"]
mod tests;
