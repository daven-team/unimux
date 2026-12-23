//! The login core against a real OpenSSH server: the key exchange each version negotiates, commands, and later key
//! exchanges from both sides. The in-process server of the other tests is russh too, so it cannot tell whether russh and
//! OpenSSH agree on the post-quantum ones.
//!
//! `UNIMUX_TEST_SSHD` names the servers (full paths of `sshd`, separated like `PATH`); without it Linux takes
//! `/usr/sbin/sshd` when it is there. Elsewhere the test says that it was skipped. The server runs as the current user on
//! 127.0.0.1 with its own configuration and new keys from a temp folder, and is stopped at the end.
//!
//! On Windows an `sshd.exe` of MSYS2 works from an unpacked folder (`usr/bin`, `usr/lib/ssh`, the libraries it needs and
//! bash) whose `etc/fstab` says `none / cygdrive binary,posix=0,noacl,user 0 0`: nothing has to be installed.

use std::fs::File;
use std::io::{BufRead, BufReader};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use russh::ChannelMsg;
use unimux_ssh::keys::{KeyGenRequest, KeyType, generate_key_blocking};
use unimux_ssh::login::{LOGIN_TIMERS, LoginControl, LoginEvents, LoginHandle, LoginRequest, login};
use unimux_ssh::protocol::AuthPromptInfo;
use unimux_ssh::session::SshPhase;
use zeroize::Zeroizing;

const MLKEM: &str = "mlkem768x25519-sha256";
const SNTRUP: &str = "sntrup761x25519-sha512";
const SNTRUP_OPENSSH: &str = "sntrup761x25519-sha512@openssh.com";
const CLASSIC: &str = "curve25519-sha256@libssh.org";

fn servers() -> Vec<PathBuf> {
    if let Some(list) = std::env::var_os("UNIMUX_TEST_SSHD") {
        return std::env::split_paths(&list).filter(|p| !p.as_os_str().is_empty()).collect();
    }
    let system = Path::new("/usr/sbin/sshd");
    if cfg!(target_os = "linux") && system.exists() { vec![system.to_path_buf()] } else { Vec::new() }
}

/// `path` for the server's configuration: MSYS2 programs read `/proc/cygdrive/d/...`.
fn server_path(path: &Path) -> String {
    let text = path.to_str().unwrap().replace('\\', "/");
    match text.split_once(":/") {
        Some((drive, rest)) => format!("/proc/cygdrive/{}/{rest}", drive.to_lowercase()),
        None => text,
    }
}

struct Sshd {
    child: Child,
    port: u16,
    dir: tempfile::TempDir,
    key: Zeroizing<String>,
}

impl Drop for Sshd {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Sshd {
    fn start(program: &Path, extra: &str) -> Sshd {
        let dir = tempfile::tempdir().unwrap();
        let new_key = || {
            let req = KeyGenRequest { key_type: KeyType::Ed25519, bits: None, comment: "interop".into(), passphrase: None };
            generate_key_blocking(&req).unwrap()
        };
        let (host, user) = (new_key(), new_key());
        let file = |name: &str, text: &str| {
            let path = dir.path().join(name);
            std::fs::write(&path, text).unwrap();
            #[cfg(unix)]
            std::fs::set_permissions(&path, std::os::unix::fs::PermissionsExt::from_mode(0o600)).unwrap();
            server_path(&path)
        };
        let host_key = file("host_key", &host.private_key);
        let authorized = file("authorized_keys", &format!("{}\n", user.meta.public_key));
        let config = file(
            "sshd_config",
            &format!(
                "ListenAddress 127.0.0.1\nHostKey {host_key}\nAuthorizedKeysFile {authorized}\nPidFile none\nStrictModes no\n\
                 PasswordAuthentication no\nPermitUserRC no\nRekeyLimit 1M\n{extra}\n"
            ),
        );
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let mut command = Command::new(program);
        command.args(["-D", "-e", "-f", &config, "-p", &port.to_string()]);
        if cfg!(windows) {
            // Only what a program needs to start, and the server's own libraries first.
            let system = std::env::var("SystemRoot").unwrap();
            command.env_clear().env("SystemRoot", &system).env("USERNAME", user_name());
            command.env("PATH", format!("{};{system}\\System32", program.parent().unwrap().display()));
        }
        let log = File::create(dir.path().join("log")).unwrap();
        let child = command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(log).spawn().unwrap();
        Sshd { child, port, dir, key: user.private_key.clone() }
    }

    fn log(&self) -> String {
        std::fs::read_to_string(self.dir.path().join("log")).unwrap_or_default()
    }

    /// The version line of the server, once it listens: `SSH-2.0-OpenSSH_9.6p1 ...`.
    fn version(&mut self) -> (u32, u32) {
        let end = Instant::now() + Duration::from_secs(20);
        let line = loop {
            if let Ok(s) = TcpStream::connect(("127.0.0.1", self.port)) {
                s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
                let mut line = String::new();
                if BufReader::new(s).read_line(&mut line).is_ok() && !line.is_empty() {
                    break line;
                }
            }
            let ended = self.child.try_wait().unwrap();
            assert!(ended.is_none() && Instant::now() < end, "sshd did not start ({ended:?}): {}", self.log());
            std::thread::sleep(Duration::from_millis(100));
        };
        let number = line.split_once("OpenSSH_").unwrap_or_else(|| panic!("not OpenSSH: {line}")).1;
        let mut parts = number.split(|c: char| !c.is_ascii_digit()).map(|n| n.parse().unwrap());
        (parts.next().unwrap(), parts.next().unwrap())
    }
}

fn user_name() -> String {
    std::env::var(if cfg!(windows) { "USERNAME" } else { "USER" }).expect("the name of the current user")
}

struct Trust {
    control: Arc<LoginControl>,
    kex: Mutex<Vec<String>>,
}

impl LoginEvents for Trust {
    fn phase(&self, _: SshPhase) {}
    fn banner(&self, _: &str) {}
    fn host_key(&self, prompt_id: &str, _: &str) {
        self.control.answer_host_key(prompt_id, true, None);
    }
    fn auth_prompt(&self, prompt_id: &str, _: &AuthPromptInfo) {
        self.control.answer_auth(prompt_id, None);
    }
    fn kex(&self, name: &str) {
        self.kex.lock().push(name.to_string());
    }
}

async fn exec(handle: &LoginHandle, command: &str) -> Vec<u8> {
    let mut ch = handle.channel_open_session().await.unwrap();
    ch.exec(true, command).await.unwrap();
    let mut out = Vec::new();
    while let Some(msg) = ch.wait().await {
        if let ChannelMsg::Data { data } = msg {
            out.extend_from_slice(&data);
        }
    }
    out
}

/// Logs in and works on the connection; every key exchange has to be `want`.
async fn check(sshd: &Sshd, want: &str) {
    let control = LoginControl::new();
    let events = Arc::new(Trust { control: control.clone(), kex: Mutex::new(Vec::new()) });
    let req = LoginRequest {
        host: "127.0.0.1".into(),
        port: sshd.port,
        username: user_name(),
        private_key: Some(sshd.key.clone()),
        passphrase: None,
        password: None,
        allow_password_prompt: false,
        debug: false,
    };
    let handle = login(req, LOGIN_TIMERS, events.clone(), control)
        .await
        .unwrap_or_else(|e| panic!("{want}: {e:?}, key exchanges {:?}, sshd: {}", events.kex.lock(), sshd.log()));
    assert_eq!(*events.kex.lock(), [want]);
    assert_eq!(exec(&handle, "echo ok").await, b"ok\n", "{want}: {}", sshd.log());
    // The client asks for new keys.
    handle.rekey_soon().await.unwrap();
    assert_eq!(exec(&handle, "echo again").await, b"again\n", "{want}: {}", sshd.log());
    let before = events.kex.lock().len();
    assert!(before >= 2, "{want}: no second key exchange");
    // The server asks for them after each megabyte (`RekeyLimit`).
    assert_eq!(exec(&handle, "printf '%*s' 5000000 ''").await.len(), 5_000_000, "{want}: {}", sshd.log());
    let all = events.kex.lock().clone();
    assert!(all.len() > before, "{want}: no key exchange from the server");
    assert!(all.iter().all(|k| k == want), "{all:?}");
    println!("  {want}: login, commands and {} later key exchanges", all.len() - 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_real_openssh_negotiates_the_best_key_exchange_it_knows() {
    let programs = servers();
    if programs.is_empty() {
        println!("skipped: no OpenSSH server here (set UNIMUX_TEST_SSHD to the full path of an sshd)");
        return;
    }
    for program in programs {
        let mut sshd = Sshd::start(&program, "");
        let version = sshd.version();
        println!("OpenSSH {}.{} ({})", version.0, version.1, program.display());
        // What each version offers unless its configuration says otherwise.
        let known: &[&str] = match version {
            v if v >= (9, 9) => &[MLKEM, SNTRUP, SNTRUP_OPENSSH, CLASSIC],
            v if v >= (9, 0) => &[SNTRUP_OPENSSH, CLASSIC],
            _ => &[CLASSIC],
        };
        check(&sshd, known[0]).await;
        drop(sshd);
        for only in &known[1..] {
            let mut sshd = Sshd::start(&program, &format!("KexAlgorithms {only}"));
            sshd.version();
            check(&sshd, only).await;
        }
    }
}
