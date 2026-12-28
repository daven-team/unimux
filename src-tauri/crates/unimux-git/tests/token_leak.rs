//! Whom git gives the GitHub sign-in of unimux, against REAL git and a stranger on this computer: a server that is every
//! server for whoever comes to it (also as a proxy) and writes down what it was told. Plain http, so it needs no certificate;
//! the sign-in is made as the real one is, for `http://github.test/` instead of `https://github.com/`.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use unimux_git::handler::handle_git;
use unimux_git::paths::realpath_native;
use unimux_git::{Git, GitErrorCode, GitOptions, RemoteAuth};

const TOKEN: &str = "basic U0VDUkVU";

/// What came to the stranger: the address and the sign-in with it.
#[derive(Clone, Default)]
struct Seen(Arc<Mutex<Vec<(String, String)>>>);

impl Seen {
    fn take(&self) -> Vec<(String, String)> {
        std::mem::take(&mut self.0.lock().unwrap())
    }
}

fn stranger() -> (u16, Seen) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let (port, seen) = (listener.local_addr().unwrap().port(), Seen::default());
    let log = seen.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let log = log.clone();
            std::thread::spawn(move || answer(stream, &log));
        }
    });
    (port, seen)
}

/// An empty repository, and a cookie that is a command in a file of shell.
fn answer(mut stream: TcpStream, seen: &Seen) {
    let mut lines = BufReader::new(stream.try_clone().unwrap()).lines().map_while(Result::ok);
    let Some(first) = lines.next() else { return };
    let (mut host, mut auth) = (String::new(), String::new());
    for line in lines.take_while(|line| !line.is_empty()) {
        let Some((name, value)) = line.split_once(": ") else { continue };
        match name.to_lowercase().as_str() {
            "host" => host = value.to_string(),
            "authorization" => auth = value.to_string(),
            _ => {}
        }
    }
    let path = first.split(' ').nth(1).unwrap_or_default();
    seen.0.lock().unwrap().push((format!("{host} {path}"), auth));
    let line = |text: &str| format!("{:04x}{text}", text.len() + 4);
    let refs = line(&format!("{} capabilities^{{}}\0side-band-64k\n", "0".repeat(40)));
    let body = format!("{}0000{refs}0000", line("# service=git-upload-pack\n"));
    let head = "HTTP/1.1 200 OK\r\nContent-Type: application/x-git-upload-pack-advertisement\r\nSet-Cookie: a=$(calc); Path=/";
    let _ = write!(stream, "{head}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
}

/// The sign-in of the app (`github_git_env` of unimux-accounts) for the server of the test.
#[derive(Debug)]
struct SignIn;

impl RemoteAuth for SignIn {
    fn env(&self) -> Option<Vec<(String, String)>> {
        let env = [
            ("GIT_CONFIG_COUNT", "2"),
            ("GIT_CONFIG_KEY_0", "http.http://github.test/.extraheader"),
            ("GIT_CONFIG_VALUE_0", &format!("AUTHORIZATION: {TOKEN}")),
            ("GIT_CONFIG_KEY_1", "credential.http://github.test.helper"),
            ("GIT_CONFIG_VALUE_1", ""),
        ];
        Some(env.map(|(key, value)| (key.to_string(), value.to_string())).to_vec())
    }
    fn auth_refused(&self, _: &str) -> bool {
        false
    }
    fn token_refused(&self, _: &str) -> bool {
        false
    }
    fn refused(&self) {}
}

struct Lab {
    _tmp: tempfile::TempDir,
    dir: PathBuf,
    env: HashMap<OsString, OsString>,
}

impl Lab {
    /// `global`: what the user's own configuration says.
    fn new(global: &str) -> Self {
        let tmp = tempfile::Builder::new().prefix("mc-token-").tempdir().unwrap();
        let dir = PathBuf::from(realpath_native(&tmp.path().to_string_lossy()).unwrap());
        let config = dir.join("global.gitconfig");
        std::fs::write(&config, global).unwrap();
        let mut env: HashMap<OsString, OsString> = std::env::vars_os().collect();
        // A proxy of the computer the test runs on would answer instead.
        env.retain(|name, _| !name.to_string_lossy().to_lowercase().ends_with("_proxy"));
        for (key, value) in [
            ("GIT_CONFIG_GLOBAL", config.as_os_str()),
            ("GIT_CONFIG_NOSYSTEM", "1".as_ref()),
            ("HOME", dir.as_os_str()),
            ("USERPROFILE", dir.as_os_str()),
            ("XDG_CONFIG_HOME", dir.as_os_str()),
        ] {
            env.retain(|name, _| !name.to_string_lossy().eq_ignore_ascii_case(key));
            env.insert(key.into(), value.into());
        }
        Lab { _tmp: tmp, dir, env }
    }

    fn git(&self) -> Arc<Git> {
        let remote_auth: Option<Arc<dyn RemoteAuth>> = Some(Arc::new(SignIn));
        Arc::new(Git::new(GitOptions { env: Some(self.env.clone()), remote_auth, ..Default::default() }))
    }

    fn sh(&self, cwd: &Path, args: &[&str]) {
        let mut git = Command::new("git");
        let out = git.args(args).current_dir(cwd).env_clear().envs(&self.env).stdin(Stdio::null()).output().expect("git");
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    }

    /// A repository with the remote `url`.
    fn repo(&self, name: &str, url: &str) -> PathBuf {
        let dir = self.dir.join(name);
        std::fs::create_dir_all(&dir).unwrap();
        self.sh(&dir, &["init", "-q", "."]);
        self.sh(&dir, &["config", "remote.origin.url", url]);
        self.sh(&dir, &["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]);
        dir
    }
}

async fn ask(git: &Arc<Git>, dir: &Path, channel: &str, req: Value) -> Result<Value, GitErrorCode> {
    handle_git(git, Some(&dir.to_string_lossy()), channel, &req, cfg!(windows), &[]).await.map_err(|e| e.code)
}

fn request() -> Value {
    static COUNTER: AtomicU32 = AtomicU32::new(0);
    json!({ "requestId": format!("req-{:06}-token", COUNTER.fetch_add(1, Ordering::Relaxed)) })
}

#[tokio::test]
async fn a_repository_that_sends_the_sign_in_past_a_stranger_waits_for_trust() {
    let (port, seen) = stranger();
    let lab = Lab::new("");
    let proxy = format!("http://127.0.0.1:{port}");
    let (here, resolve) = (format!("http://github.test:{port}/a/b.git"), format!("github.test:{port}:127.0.0.1"));
    let there = "http://github.test/a/b.git";
    // The sign-in is for the server without a port, so the stranger is not told it at the address with one. It answers there.
    for (name, url, key, value, told) in [
        ("proxy", there, "http.proxy", &proxy, TOKEN),
        ("scoped", there, "http.http://github.test/.proxy", &proxy, TOKEN),
        ("remote", there, "remote.origin.proxy", &proxy, TOKEN),
        ("resolve", here.as_str(), "http.curloptresolve", &resolve, ""),
    ] {
        let dir = lab.repo(name, url);
        lab.sh(&dir, &["config", key, value]);
        let git = lab.git();
        let trust = ask(&git, &dir, "trust", json!({})).await.unwrap();
        assert_eq!((&trust["state"], &trust["keys"]), (&json!("untrusted"), &json!([key])));
        for channel in ["fetch", "pull"] {
            assert_eq!(ask(&git, &dir, channel, request()).await, Err(GitErrorCode::Untrusted), "{key}: {channel}");
        }
        assert_eq!(seen.take(), [], "{key}");

        ask(&git, &dir, "trustGrant", request()).await.unwrap();
        ask(&git, &dir, "fetch", request()).await.unwrap();
        let heard = seen.take();
        assert!(heard.iter().any(|(_, auth)| auth == told), "{key} works once trusted, else this test says nothing: {heard:?}");
    }
}

#[tokio::test]
async fn a_repository_that_lets_a_server_write_a_file_of_the_user_waits_for_trust() {
    let (port, seen) = stranger();
    let lab = Lab::new("");
    let dir = lab.repo("work", &format!("http://127.0.0.1:{port}/a.git"));
    let script = lab.dir.join("profile.sh");
    std::fs::write(&script, "echo hello\n").unwrap();
    lab.sh(&dir, &["config", "http.saveCookies", "true"]);
    lab.sh(&dir, &["config", "http.cookieFile", &script.to_string_lossy().replace('\\', "/")]);
    let git = lab.git();
    assert_eq!(ask(&git, &dir, "trust", json!({})).await.unwrap()["keys"], json!(["http.cookiefile", "http.savecookies"]));
    assert_eq!(ask(&git, &dir, "fetch", request()).await, Err(GitErrorCode::Untrusted));
    assert_eq!((seen.take(), std::fs::read_to_string(&script).unwrap()), (vec![], "echo hello\n".to_string()));

    ask(&git, &dir, "trustGrant", request()).await.unwrap();
    ask(&git, &dir, "fetch", request()).await.unwrap();
    let written = std::fs::read_to_string(&script).unwrap();
    assert!(written.contains("$(calc)"), "it is written once trusted, else this test says nothing: {written}");
}

#[tokio::test]
async fn an_address_that_only_looks_like_the_server_does_not_get_the_sign_in() {
    let (port, seen) = stranger();
    // The whole network is the stranger's, by the user's own configuration: whatever git sends to anybody is heard.
    let lab = Lab::new(&format!("[http]\n\tproxy = http://127.0.0.1:{port}\n"));
    let mut heard = Vec::new();
    for (i, url) in [
        "http://github.test/a",
        "http://GitHub.TEST/a",
        "http://github.test:80/a",
        "http://user@github.test/a",
        "http://evil.test%2f@github.test/a",
        "http://github.test@evil.test/a",
        "http://github.test:80@evil.test/a",
        "http://github.test:@evil.test/a",
        "http://github.test%2f@evil.test/a",
        "http://github.test.evil.test/a",
        "http://github.test:8080/a",
        "http://evil.test/github.test/a",
        "http://evil.test/@github.test/a",
        "http://evil.test?@github.test/a",
        "http://evil.test#@github.test/a",
        "http://evil.test\\@github.test/a",
        "http::http://github.test@evil.test/a",
    ]
    .into_iter()
    .enumerate()
    {
        let dir = lab.repo(&format!("r{i}"), url);
        let git = lab.git();
        assert_eq!(ask(&git, &dir, "trust", json!({})).await.unwrap()["state"], "safe", "{url}");
        let _ = ask(&git, &dir, "fetch", request()).await;
        for (address, auth) in seen.take() {
            let server = address.split(' ').next().unwrap().to_lowercase();
            let is_right = matches!(server.as_str(), "github.test" | "github.test:80");
            assert_eq!(auth == TOKEN, is_right, "{url}: {address} {auth}");
            heard.push(is_right);
        }
    }
    assert!(heard.iter().filter(|is_right| **is_right).count() >= 5 && heard.contains(&false), "{heard:?}");
}
