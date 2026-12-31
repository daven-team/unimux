//! The login core against a real OpenSSH server: the key exchange each version negotiates, commands, and later key
//! exchanges from both sides; and, with OpenSSH 10.6 or newer, the `ssh-mldsa44-ed25519` keys of each side at the other. The
//! in-process server of the other tests is russh too, so it cannot tell whether russh and OpenSSH agree on the post-quantum
//! algorithms.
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
use unimux_ssh::keys::{GeneratedKey, KeyAlgo, KeyGenRequest, KeyType, generate_key_blocking, parse_private_key};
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

/// `program` (or a tool installed beside it) with only the environment it needs on Windows, its own libraries first.
fn openssh(program: &Path) -> Command {
    let mut command = unimux_exec::quiet(program);
    if cfg!(windows) {
        let system = std::env::var("SystemRoot").unwrap();
        command.env_clear().env("SystemRoot", &system).env("USERNAME", user_name());
        command.env("PATH", format!("{};{system}\\System32", program.parent().unwrap().display()));
    }
    command
}

/// `ssh` or `ssh-keygen` of the same OpenSSH as `sshd`.
fn tool(sshd: &Path, name: &str) -> PathBuf {
    let beside = sshd.with_file_name(format!("{name}{}", std::env::consts::EXE_SUFFIX));
    if beside.exists() { beside } else { Path::new("/usr/bin").join(name) }
}

/// Runs `command` to its end: its output, or a panic with what it said.
fn output(command: &mut Command) -> String {
    let out = command.stdin(Stdio::null()).output().unwrap();
    let text = String::from_utf8_lossy(&out.stdout).trim_end().to_string();
    assert!(out.status.success(), "{command:?}: {text} {}", String::from_utf8_lossy(&out.stderr));
    text
}

/// A file only its owner reads (OpenSSH asks for that), as a path for its programs.
fn private_file(dir: &Path, name: &str, text: &str) -> String {
    let path = dir.join(name);
    std::fs::write(&path, text).unwrap();
    #[cfg(unix)]
    std::fs::set_permissions(&path, std::os::unix::fs::PermissionsExt::from_mode(0o600)).unwrap();
    server_path(&path)
}

fn new_key(key_type: KeyType, passphrase: Option<&str>) -> GeneratedKey {
    let passphrase = passphrase.map(|p| Zeroizing::new(p.to_string()));
    generate_key_blocking(&KeyGenRequest { key_type, bits: None, comment: "interop".into(), passphrase }).unwrap()
}

struct Sshd {
    child: Child,
    port: u16,
    dir: tempfile::TempDir,
    key: Zeroizing<String>,
    passphrase: Option<Zeroizing<String>>,
}

impl Drop for Sshd {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Sshd {
    fn start(program: &Path, extra: &str) -> Sshd {
        let (host, user) = (new_key(KeyType::Ed25519, None), new_key(KeyType::Ed25519, None));
        Sshd::start_with(program, &[&host.private_key], &user.meta.public_key, (&user.private_key, None), extra)
    }

    /// A server with these host keys that lets `public` in; [`check`] signs in with `key` and its passphrase.
    fn start_with(program: &Path, host_keys: &[&str], public: &str, key: (&str, Option<&str>), extra: &str) -> Sshd {
        let dir = tempfile::tempdir().unwrap();
        let host_keys: String = host_keys
            .iter()
            .enumerate()
            .map(|(i, text)| format!("HostKey {}\n", private_file(dir.path(), &format!("host_key{i}"), text)))
            .collect();
        let authorized = private_file(dir.path(), "authorized_keys", &format!("{public}\n"));
        let config = private_file(
            dir.path(),
            "sshd_config",
            &format!(
                "ListenAddress 127.0.0.1\n{host_keys}AuthorizedKeysFile {authorized}\nPidFile none\nStrictModes no\n\
                 PasswordAuthentication no\nPermitUserRC no\nRekeyLimit 1M\n{extra}\n"
            ),
        );
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let mut command = openssh(program);
        command.args(["-D", "-e", "-f", &config, "-p", &port.to_string()]);
        let log = File::create(dir.path().join("log")).unwrap();
        let child = command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(log).spawn().unwrap();
        let secret = |text: &str| Zeroizing::new(text.to_string());
        Sshd { child, port, dir, key: secret(key.0), passphrase: key.1.map(secret) }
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
    host_key: Mutex<Option<String>>,
}

impl LoginEvents for Trust {
    fn phase(&self, _: SshPhase) {}
    fn banner(&self, _: &str) {}
    fn host_key(&self, prompt_id: &str, key: &str) {
        *self.host_key.lock() = Some(key.to_string());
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

/// Logs in and works on the connection; every key exchange has to be `want`. Returns the host key the server showed (base64),
/// asked for with `known` first.
async fn check(sshd: &Sshd, want: &str, known: &[&str]) -> String {
    let control = LoginControl::new();
    let events = Arc::new(Trust { control: control.clone(), kex: Mutex::new(Vec::new()), host_key: Mutex::new(None) });
    let req = LoginRequest {
        host: "127.0.0.1".into(),
        port: sshd.port,
        username: user_name(),
        known_key_types: known.iter().map(|k| k.to_string()).collect(),
        private_key: Some(sshd.key.clone()),
        passphrase: sshd.passphrase.clone(),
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
    let shown = events.host_key.lock().clone();
    shown.unwrap()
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
        check(&sshd, known[0], &[]).await;
        drop(sshd);
        for only in &known[1..] {
            let mut sshd = Sshd::start(&program, &format!("KexAlgorithms {only}"));
            sshd.version();
            check(&sshd, only, &[]).await;
        }
    }
}

/// The base64 blob of a public key line.
fn blob(public: &str) -> &str {
    public.split(' ').nth(1).unwrap()
}

/// `ssh-mldsa44-ed25519` in both directions: keys made by ssh-keygen in unimux, keys made by unimux in OpenSSH, each as the
/// user's key (with and without a passphrase) and as the host's. Every login proves both signatures: the server checks the one
/// of the user's key, the client the one of the host key.
#[tokio::test(flavor = "multi_thread")]
async fn a_real_openssh_and_unimux_take_the_mldsa_keys_of_each_other() {
    const NAME: &str = "ssh-mldsa44-ed25519";
    const PASS: &str = "pass phrase";
    let mut tried = 0;
    for program in servers() {
        let version = {
            let mut sshd = Sshd::start(&program, "");
            sshd.version()
        };
        if version < (10, 6) {
            continue;
        }
        tried += 1;
        println!("OpenSSH {}.{} ({})", version.0, version.1, program.display());
        let keygen = tool(&program, "ssh-keygen");
        let dir = tempfile::tempdir().unwrap();
        let ed25519_host = new_key(KeyType::Ed25519, None);

        for pass in [None, Some(PASS)] {
            // Made by OpenSSH: the user's key and the host's.
            let made = |name: &str, pass: &str| {
                let path = dir.path().join(format!("{name}{}", pass.len()));
                output(
                    openssh(&keygen)
                        .args(["-q", "-t", "mldsa44-ed25519", "-C", "by openssh", "-N", pass, "-f"])
                        .arg(server_path(&path)),
                );
                let public = std::fs::read_to_string(path.with_extension("pub")).unwrap().trim().to_string();
                (std::fs::read_to_string(&path).unwrap(), public, server_path(&path))
            };
            let (user, user_public, user_path) = made("user", pass.unwrap_or(""));
            let host_name = if pass.is_some() { "host-b" } else { "host-a" };
            let (host, host_public, _) = made(host_name, "");
            let read = parse_private_key(&user, pass).unwrap();
            assert_eq!((read.meta.key_type, read.encrypted), (KeyAlgo::MlDsa44Ed25519, pass.is_some()));
            assert_eq!(read.meta.public_key, user_public);
            let listed = output(openssh(&keygen).args(["-l", "-f", &user_path]));
            assert!(listed.starts_with(&format!("{} {} ", read.meta.bits, read.meta.fingerprint)), "{listed}: {:?}", read.meta);
            let mut sshd = Sshd::start_with(&program, &[&host], &user_public, (&user, pass), "");
            sshd.version();
            assert_eq!(check(&sshd, MLKEM, &[]).await, blob(&host_public), "{}", sshd.log());
            drop(sshd);
            println!("  keys of ssh-keygen (passphrase: {}): unimux signed in and checked the host key", pass.is_some());

            // Made by unimux: read by ssh-keygen, taken by sshd as both, and used by OpenSSH's own client.
            let (user, host) = (new_key(KeyType::MlDsa44Ed25519, pass), new_key(KeyType::MlDsa44Ed25519, None));
            let path = private_file(dir.path(), "from-unimux", &user.private_key);
            let public = output(openssh(&keygen).args(["-y", "-P", pass.unwrap_or(""), "-f", &path]));
            assert_eq!(public, user.meta.public_key);
            let mut sshd = Sshd::start_with(
                &program,
                &[&ed25519_host.private_key, &host.private_key],
                &user.meta.public_key,
                (&user.private_key, pass),
                "",
            );
            sshd.version();
            assert_eq!(check(&sshd, MLKEM, &[NAME]).await, blob(&host.meta.public_key));
            assert_eq!(check(&sshd, MLKEM, &[]).await, blob(&ed25519_host.meta.public_key), "a new host shows the classic key");
            assert!(sshd.log().contains("MLDSA44-ED25519"), "{}", sshd.log());
            println!("  keys of unimux (passphrase: {}): sshd took both", pass.is_some());
            if pass.is_none() {
                let known = format!("[127.0.0.1]:{} {}\n", sshd.port, host.meta.public_key);
                let known = private_file(dir.path(), "known_hosts", &known);
                let mut ssh = openssh(&tool(&program, "ssh"));
                ssh.args(["-F", "none", "-i", &path, "-p", &sshd.port.to_string(), "-l", &user_name()]);
                for option in [
                    "BatchMode=yes",
                    "IdentitiesOnly=yes",
                    "IdentityAgent=none",
                    "StrictHostKeyChecking=yes",
                    "GlobalKnownHostsFile=none",
                    "HostKeyAlgorithms=ssh-mldsa44-ed25519",
                    "PubkeyAcceptedAlgorithms=ssh-mldsa44-ed25519",
                    &format!("UserKnownHostsFile={known}"),
                ] {
                    ssh.args(["-o", option]);
                }
                assert_eq!(output(ssh.args(["127.0.0.1", "echo from-ssh"])), "from-ssh", "{}", sshd.log());
                println!("  keys of unimux: the ssh of OpenSSH signed in with one and checked the other as the host key");
            }
        }
    }
    if tried == 0 {
        println!("skipped: no OpenSSH server of version 10.6 or newer here (set UNIMUX_TEST_SSHD to the full path of an sshd)");
    }
}
