//! The login core (S3) against the in-process server: every method, the 1.1.4 auth order as the server saw it, the host
//! key bytes, exec and SFTP on the logged-in connection.

use std::sync::Arc;

use parking_lot::Mutex;
use russh::keys::HashAlg;
use russh::{ChannelMsg, Preferred, cipher, kex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use zeroize::Zeroizing;

use super::sftp::{self, FXP_INIT, FXP_NAME, FXP_OPEN, FXP_STATUS, FXP_VERSION, FXP_WRITE, put_bytes, put_u32};
use super::*;
use crate::algorithms::{client_preferred, ssh2_preferred};
use crate::keys::{KeyGenRequest, KeyType, generate_key_blocking};
use crate::login::{LOGIN_TIMERS, LoginControl, LoginEvents, LoginHandle, LoginRequest, login};
use crate::protocol::{AuthPromptInfo, AuthPromptKind};
use crate::session::{SshErrorCode, SshPhase};

/// Accepts the host key and answers prompts: passwords with `password`, keyboard prompts with `answers`.
struct Auto {
    control: Arc<LoginControl>,
    password: Option<String>,
    answers: Vec<String>,
    host_key: Mutex<Option<String>>,
    prompts: Mutex<Vec<AuthPromptKind>>,
    methods: Mutex<Vec<String>>,
    banner: Mutex<Option<String>>,
    kex: Mutex<Vec<String>>,
}

impl Auto {
    fn new(control: Arc<LoginControl>, password: Option<&str>, answers: &[&str]) -> Arc<Auto> {
        Arc::new(Auto {
            control,
            password: password.map(str::to_string),
            answers: answers.iter().map(|s| s.to_string()).collect(),
            host_key: Mutex::new(None),
            prompts: Mutex::new(Vec::new()),
            methods: Mutex::new(Vec::new()),
            banner: Mutex::new(None),
            kex: Mutex::new(Vec::new()),
        })
    }
}

impl LoginEvents for Auto {
    fn phase(&self, _: SshPhase) {}
    fn banner(&self, text: &str) {
        *self.banner.lock() = Some(text.to_string());
    }
    fn host_key(&self, prompt_id: &str, key_base64: &str) {
        *self.host_key.lock() = Some(key_base64.to_string());
        self.control.answer_host_key(prompt_id, true, None);
    }
    fn auth_prompt(&self, prompt_id: &str, prompt: &AuthPromptInfo) {
        self.prompts.lock().push(prompt.kind);
        let values: Option<Vec<Zeroizing<String>>> = match prompt.kind {
            AuthPromptKind::Password => self.password.clone().map(|p| vec![Zeroizing::new(p)]),
            _ => Some(self.answers.iter().map(|a| Zeroizing::new(a.clone())).collect()),
        };
        self.control.answer_auth(prompt_id, values);
    }
    fn kex(&self, name: &str) {
        self.kex.lock().push(name.to_string());
    }
    fn auth_method(&self, method: &str) {
        self.methods.lock().push(method.to_string());
    }
}

fn request(port: u16, user: &str) -> LoginRequest {
    LoginRequest {
        host: "127.0.0.1".into(),
        port,
        username: user.into(),
        known_key_types: Vec::new(),
        private_key: None,
        passphrase: None,
        password: None,
        allow_password_prompt: false,
        debug: false,
    }
}

async fn run(req: LoginRequest, events: &Arc<Auto>) -> Result<LoginHandle, SshErrorCode> {
    login(req, LOGIN_TIMERS, events.clone(), events.control.clone()).await
}

async fn exec(handle: &LoginHandle, command: &str) -> (String, Option<u32>) {
    let mut ch = handle.channel_open_session().await.unwrap();
    ch.exec(true, command).await.unwrap();
    let (mut out, mut status) = (Vec::new(), None);
    while let Some(msg) = ch.wait().await {
        match msg {
            ChannelMsg::Data { data } => out.extend_from_slice(&data),
            ChannelMsg::ExitStatus { exit_status } => status = Some(exit_status),
            _ => {}
        }
    }
    (String::from_utf8_lossy(&out).into_owned(), status)
}

fn echo() -> ExecHandler {
    Arc::new(|cmd: &str| ExecOutput {
        stdout: cmd.strip_prefix("echo ").map(|s| format!("{s}\n")).unwrap_or_default().into_bytes(),
        stderr: Vec::new(),
        status: if cmd.starts_with("echo ") { 0 } else { 127 },
    })
}

#[tokio::test(flavor = "multi_thread")]
async fn a_saved_password_logs_in_and_the_host_key_is_the_servers() {
    let server = TestServer::start(TestServerConfig {
        users: vec![TestUser::new("u").password("pw")],
        exec: Some(echo()),
        banner: Some("Welcome\x1b[31m!\n".into()),
        ..TestServerConfig::default()
    })
    .await
    .unwrap();
    let events = Auto::new(LoginControl::new(), None, &[]);
    let mut req = request(server.port(), "u");
    req.password = Some(Zeroizing::new("pw".into()));
    let handle = run(req, &events).await.expect("login");
    assert_eq!(events.host_key.lock().as_deref(), Some(server.host_keys_base64()[0].as_str()));
    assert_eq!(server.attempts(), ["password:u", "password:u:ok"]);
    assert_eq!(*events.methods.lock(), ["password"]);
    assert!(events.banner.lock().as_deref().is_some_and(|b| b.starts_with("Welcome") && !b.contains('\x1b')));
    assert_eq!(exec(&handle, "echo sp7-ok").await, ("sp7-ok\n".to_string(), Some(0)));
    assert_eq!(server.execs(), ["echo sp7-ok"]);
}

/// An encrypted key signs in with its passphrase; a key the server will not take falls through to the saved password
/// (1.1.4's W4: a key that cannot sign never ends the login while a password is there).
#[tokio::test(flavor = "multi_thread")]
async fn an_encrypted_key_signs_in_and_a_key_that_is_not_taken_falls_through_to_the_saved_password() {
    let pass = Some(Zeroizing::new("secret".to_string()));
    let key = generate_key_blocking(&KeyGenRequest {
        key_type: KeyType::Ed25519,
        bits: None,
        comment: "t@x".into(),
        passphrase: pass.clone(),
    })
    .unwrap();
    let server = TestServer::start(TestServerConfig {
        users: vec![TestUser::new("k").key_line(&key.meta.public_key), TestUser::new("p").password("pw")],
        ..TestServerConfig::default()
    })
    .await
    .unwrap();
    let events = Auto::new(LoginControl::new(), None, &[]);
    let mut req = request(server.port(), "k");
    req.private_key = Some(key.private_key.clone());
    req.passphrase = pass;
    run(req, &events).await.expect("encrypted key");
    assert_eq!(server.attempts().last().map(String::as_str), Some("publickey:k:ok"));
    assert!(events.prompts.lock().is_empty());

    let events = Auto::new(LoginControl::new(), None, &[]);
    let mut req = request(server.port(), "p");
    req.private_key = Some(key.private_key.clone());
    req.passphrase = Some(Zeroizing::new("secret".into()));
    req.password = Some(Zeroizing::new("pw".into()));
    run(req, &events).await.expect("falls through to the password");
    assert_eq!(*events.methods.lock(), ["publickey", "password"]);
    assert_eq!(server.attempts().last().map(String::as_str), Some("password:p:ok"));
}

#[tokio::test(flavor = "multi_thread")]
async fn publickey_logs_in_with_a_generated_key_of_every_type() {
    for (key_type, bits) in
        [(KeyType::Ed25519, None), (KeyType::Ecdsa, Some(384)), (KeyType::Rsa, Some(2048)), (KeyType::MlDsa44Ed25519, None)]
    {
        let key = generate_key_blocking(&KeyGenRequest { key_type, bits, comment: "t@x".into(), passphrase: None }).unwrap();
        let server = TestServer::start(TestServerConfig {
            users: vec![TestUser::new("k").key_line(&key.meta.public_key)],
            ..TestServerConfig::default()
        })
        .await
        .unwrap();
        let events = Auto::new(LoginControl::new(), None, &[]);
        let mut req = request(server.port(), "k");
        req.private_key = Some(key.private_key.clone());
        run(req, &events).await.unwrap_or_else(|e| panic!("{key_type:?}: {e:?}"));
        assert_eq!(server.attempts().last().map(String::as_str), Some("publickey:k:ok"), "{key_type:?}");
        assert_eq!(*events.methods.lock(), ["publickey"]);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn keyboard_interactive_asks_after_an_empty_info_request() {
    let kbd = Keyboard {
        name: "PAM".into(),
        instructions: String::new(),
        prompts: vec![("Password: ".into(), false)],
        answers: vec!["kbd-pw".into()],
        empty_first: true,
    };
    let server = TestServer::start(TestServerConfig {
        users: vec![TestUser::new("kbd").keyboard(kbd)],
        methods: vec![MethodKind::KeyboardInteractive],
        ..TestServerConfig::default()
    })
    .await
    .unwrap();
    let events = Auto::new(LoginControl::new(), None, &["kbd-pw"]);
    run(request(server.port(), "kbd"), &events).await.expect("login");
    assert_eq!(server.attempts(), ["none:kbd", "keyboard-interactive:kbd", "keyboard-interactive:kbd:ok"]);
    assert_eq!(*events.methods.lock(), ["none", "keyboard-interactive"]);
    // The empty request was answered without a prompt: one question reached the user.
    assert_eq!(*events.prompts.lock(), [AuthPromptKind::Keyboard]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_wrong_saved_password_goes_on_like_ssh_login_and_ends_with_auth() {
    let kbd = Keyboard { prompts: vec![("Password: ".into(), false)], answers: vec!["right".into()], ..Keyboard::default() };
    let server = TestServer::start(TestServerConfig {
        users: vec![TestUser::new("u").password("right").keyboard(kbd)],
        ..TestServerConfig::default()
    })
    .await
    .unwrap();
    let events = Auto::new(LoginControl::new(), Some("still-wrong"), &["nope"]);
    let mut req = request(server.port(), "u");
    req.password = Some(Zeroizing::new("wrong".into()));
    req.allow_password_prompt = true;
    let r = run(req, &events).await;
    assert_eq!(r.err(), Some(SshErrorCode::Auth));
    assert_eq!(
        *events.methods.lock(),
        [
            "password",
            "password",
            "password",
            "password",
            "keyboard-interactive",
            "keyboard-interactive",
            "keyboard-interactive",
            "false"
        ]
    );
    assert_eq!(server.attempts().iter().filter(|a| a.ends_with(":ok")).count(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_password_prompt_is_answered_once_the_server_names_password() {
    let server = TestServer::start(TestServerConfig {
        users: vec![TestUser::new("u").password("pw")],
        methods: vec![MethodKind::Password],
        ..TestServerConfig::default()
    })
    .await
    .unwrap();
    let events = Auto::new(LoginControl::new(), Some("pw"), &[]);
    let mut req = request(server.port(), "u");
    req.allow_password_prompt = true;
    run(req, &events).await.expect("login");
    assert_eq!(*events.methods.lock(), ["none", "password"]);
    assert_eq!(*events.prompts.lock(), [AuthPromptKind::Password]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refused_host_key_ends_the_login_with_the_reason_main_gave() {
    struct Refuse(Arc<LoginControl>);
    impl LoginEvents for Refuse {
        fn phase(&self, _: SshPhase) {}
        fn banner(&self, _: &str) {}
        fn host_key(&self, prompt_id: &str, _: &str) {
            self.0.answer_host_key(prompt_id, false, Some(SshErrorCode::HostKeyChanged));
        }
        fn auth_prompt(&self, _: &str, _: &AuthPromptInfo) {}
    }
    let server = TestServer::start(TestServerConfig { users: vec![TestUser::new("u").password("pw")], ..Default::default() })
        .await
        .unwrap();
    let control = LoginControl::new();
    let r = login(request(server.port(), "u"), LOGIN_TIMERS, Arc::new(Refuse(control.clone())), control).await;
    assert_eq!(r.err(), Some(SshErrorCode::HostKeyChanged));
    assert!(server.attempts().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn every_host_key_type_is_shown_as_its_blob() {
    for alg in ["ssh-ed25519", "ecdsa-sha2-nistp256", "ecdsa-sha2-nistp521", "ssh-rsa", "ssh-mldsa44-ed25519"] {
        let server = TestServer::start(TestServerConfig {
            users: vec![TestUser::new("u").password("pw")],
            host_keys: vec![host_key(alg)],
            ..TestServerConfig::default()
        })
        .await
        .unwrap();
        let events = Auto::new(LoginControl::new(), None, &[]);
        let mut req = request(server.port(), "u");
        req.password = Some(Zeroizing::new("pw".into()));
        run(req, &events).await.unwrap_or_else(|e| panic!("{alg}: {e:?}"));
        let shown = events.host_key.lock().clone().unwrap();
        assert_eq!(shown, server.host_keys_base64()[0], "{alg}");
        assert_eq!(crate::keys::key_type_of_blob(&STANDARD.decode(&shown).unwrap()).as_deref(), Some(alg));
    }
}

/// A server that got a second host key still shows the one the user trusts; one that nobody knows shows the classic key.
#[tokio::test(flavor = "multi_thread")]
async fn a_known_host_shows_the_key_type_it_is_known_by() {
    let (ed25519, rsa, mldsa) = ("ssh-ed25519", "ssh-rsa", "ssh-mldsa44-ed25519");
    let server = TestServer::start(TestServerConfig {
        users: vec![TestUser::new("u").password("pw")],
        host_keys: vec![host_key(mldsa), host_key(rsa), host_key(ed25519)],
        ..TestServerConfig::default()
    })
    .await
    .unwrap();
    for (known, want) in [(None, ed25519), (Some(ed25519), ed25519), (Some(rsa), rsa), (Some(mldsa), mldsa)] {
        let events = Auto::new(LoginControl::new(), None, &[]);
        let mut req = request(server.port(), "u");
        req.password = Some(Zeroizing::new("pw".into()));
        req.known_key_types = known.iter().map(|k| k.to_string()).collect();
        run(req, &events).await.unwrap_or_else(|e| panic!("{known:?}: {e:?}"));
        let shown = STANDARD.decode(events.host_key.lock().clone().unwrap()).unwrap();
        assert_eq!(crate::keys::key_type_of_blob(&shown).as_deref(), Some(want), "{known:?}");
    }
}

/// A minimal SFTP client step: send one packet, read one answer.
async fn sftp_call(stream: &mut russh::ChannelStream<russh::client::Msg>, kind: u8, body: &[u8]) -> (u8, Vec<u8>) {
    stream.write_all(&sftp::packet(kind, body)).await.unwrap();
    sftp::read_packet(stream).await.expect("sftp answer")
}

#[tokio::test(flavor = "multi_thread")]
async fn sftp_serves_the_folder_as_root() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("hello.txt"), b"hi").unwrap();
    let server = TestServer::start(TestServerConfig {
        users: vec![TestUser::new("u").password("pw")],
        sftp_root: Some(dir.path().to_path_buf()),
        ..TestServerConfig::default()
    })
    .await
    .unwrap();
    let events = Auto::new(LoginControl::new(), None, &[]);
    let mut req = request(server.port(), "u");
    req.password = Some(Zeroizing::new("pw".into()));
    let handle = run(req, &events).await.expect("login");
    let ch = handle.channel_open_session().await.unwrap();
    ch.request_subsystem(true, "sftp").await.unwrap();
    let mut s = ch.into_stream();
    let mut init = Vec::new();
    put_u32(&mut init, 3);
    let (kind, body) = sftp_call(&mut s, FXP_INIT, &init).await;
    assert_eq!((kind, &body[..]), (FXP_VERSION, &[0, 0, 0, 3][..]));
    // realpath "..": still the root.
    let mut rp = Vec::new();
    put_u32(&mut rp, 1);
    put_bytes(&mut rp, b"..");
    let (kind, body) = sftp_call(&mut s, sftp::FXP_REALPATH, &rp).await;
    assert_eq!(kind, FXP_NAME);
    assert_eq!(&body[8..8 + 4 + 1], &[0, 0, 0, 1, b'/']);
    // open + write + close a new file.
    let mut open = Vec::new();
    put_u32(&mut open, 2);
    put_bytes(&mut open, b"/new.txt");
    put_u32(&mut open, 0x2 | 0x8 | 0x10);
    put_u32(&mut open, 0);
    let (kind, body) = sftp_call(&mut s, FXP_OPEN, &open).await;
    assert_eq!(kind, sftp::FXP_HANDLE);
    let handle_id = body[8..].to_vec();
    let mut write = Vec::new();
    put_u32(&mut write, 3);
    put_bytes(&mut write, &handle_id);
    write.extend_from_slice(&0u64.to_be_bytes());
    put_bytes(&mut write, b"data");
    let (kind, body) = sftp_call(&mut s, FXP_WRITE, &write).await;
    assert_eq!((kind, &body[4..8]), (FXP_STATUS, &[0, 0, 0, 0][..]));
    let mut close = Vec::new();
    put_u32(&mut close, 4);
    put_bytes(&mut close, &handle_id);
    sftp_call(&mut s, sftp::FXP_CLOSE, &close).await;
    assert_eq!(std::fs::read(dir.path().join("new.txt")).unwrap(), b"data");
    // A missing file: NO_SUCH_FILE.
    let mut stat = Vec::new();
    put_u32(&mut stat, 5);
    put_bytes(&mut stat, b"/missing");
    let (kind, body) = sftp_call(&mut s, sftp::FXP_STAT, &stat).await;
    assert_eq!((kind, &body[4..8]), (FXP_STATUS, &[0, 0, 0, 2][..]));
    let _ = s.shutdown().await;
    let mut rest = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(1), s.read_to_end(&mut rest)).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn direct_tcpip_reaches_only_loopback_targets() {
    let target = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = target.local_addr().unwrap().port();
    tokio::spawn(async move {
        let (mut s, _) = target.accept().await.unwrap();
        let mut buf = [0u8; 4];
        s.read_exact(&mut buf).await.unwrap();
        s.write_all(&buf).await.unwrap();
    });
    let server = TestServer::start(TestServerConfig {
        users: vec![TestUser::new("u").password("pw")],
        forwarding: true,
        ..TestServerConfig::default()
    })
    .await
    .unwrap();
    let events = Auto::new(LoginControl::new(), None, &[]);
    let mut req = request(server.port(), "u");
    req.password = Some(Zeroizing::new("pw".into()));
    let handle = run(req, &events).await.expect("login");
    assert!(handle.channel_open_direct_tcpip("example.com", 80, "127.0.0.1", 0).await.is_err());
    let ch = handle.channel_open_direct_tcpip("127.0.0.1", port as u32, "127.0.0.1", 0).await.unwrap();
    let mut s = ch.into_stream();
    s.write_all(b"ping").await.unwrap();
    let mut back = [0u8; 4];
    s.read_exact(&mut back).await.unwrap();
    assert_eq!(&back, b"ping");
}

/// Reads the client's KEXINIT off a bare socket: the ten name lists of RFC 4253 7.1, as they go over the wire.
async fn offered_lists() -> Vec<String> {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let control = LoginControl::new();
    let events = Auto::new(control.clone(), None, &[]);
    let client = tokio::spawn(async move { run(request(port, "u"), &events).await.map(|_| ()) });
    let (mut s, _) = listener.accept().await.unwrap();
    s.write_all(b"SSH-2.0-OpenSSH_6.6\r\n").await.unwrap();
    while s.read_u8().await.unwrap() != b'\n' {}
    let mut packet = vec![0u8; s.read_u32().await.unwrap() as usize];
    s.read_exact(&mut packet).await.unwrap();
    control.abort();
    let _ = client.await;
    // Padding length, SSH_MSG_KEXINIT, 16 bytes of cookie.
    assert_eq!(packet[1], 20);
    let mut rest = &packet[18..];
    (0..10)
        .map(|_| {
            let (len, tail) = rest.split_at(4);
            let (list, tail) = tail.split_at(u32::from_be_bytes(len.try_into().unwrap()) as usize);
            rest = tail;
            String::from_utf8(list.to_vec()).unwrap()
        })
        .collect()
}

/// What a server is offered, byte for byte: the three post-quantum key exchanges, then 1.1.4's lists, taken with russh
/// 0.65.1, and the post-quantum host key type after its own. A new russh must not drop, add or reorder an entry (its
/// algorithms are behind crate features since 0.66).
#[tokio::test(flavor = "multi_thread")]
async fn the_offer_on_the_wire_is_post_quantum_first_then_the_one_of_1_1_4() {
    let ciphers = "aes128-gcm@openssh.com,aes256-gcm@openssh.com,aes128-ctr,aes192-ctr,aes256-ctr";
    let macs = "hmac-sha2-256-etm@openssh.com,hmac-sha2-512-etm@openssh.com,hmac-sha1-etm@openssh.com,\
                hmac-sha2-256,hmac-sha2-512,hmac-sha1";
    let compression = "none,zlib@openssh.com,zlib";
    assert_eq!(
        offered_lists().await,
        [
            "mlkem768x25519-sha256,sntrup761x25519-sha512,sntrup761x25519-sha512@openssh.com,\
             curve25519-sha256@libssh.org,curve25519-sha256,ecdh-sha2-nistp256,ecdh-sha2-nistp384,ecdh-sha2-nistp521,\
             diffie-hellman-group-exchange-sha256,diffie-hellman-group14-sha256,diffie-hellman-group15-sha512,\
             diffie-hellman-group16-sha512,diffie-hellman-group17-sha512,diffie-hellman-group18-sha512,ext-info-c,\
             kex-strict-c-v00@openssh.com",
            "ssh-ed25519,ecdsa-sha2-nistp256,ecdsa-sha2-nistp384,ecdsa-sha2-nistp521,rsa-sha2-512,rsa-sha2-256,ssh-rsa,\
             ssh-mldsa44-ed25519",
            ciphers,
            ciphers,
            macs,
            macs,
            compression,
            compression,
            "",
            "",
        ]
    );
}

/// Every offered algorithm really works: a server that knows nothing else takes a login and runs a command.
#[tokio::test(flavor = "multi_thread")]
async fn every_offered_algorithm_carries_a_login() {
    let offer = client_preferred();
    let only = |f: &dyn Fn(&mut Preferred)| {
        let mut p = Preferred::default();
        f(&mut p);
        p
    };
    let mut servers: Vec<(String, &str, Preferred)> = Vec::new();
    for k in offer.kex.iter().filter(|k| !k.as_ref().starts_with("ext-info") && !k.as_ref().starts_with("kex-strict")) {
        servers.push((k.as_ref().into(), "ssh-ed25519", only(&|p| p.kex = vec![*k, kex::EXTENSION_SUPPORT_AS_SERVER].into())));
    }
    for alg in offer.key.iter() {
        let host_key = if matches!(alg, Algorithm::Rsa { .. }) { "ssh-rsa" } else { alg.as_str() };
        servers.push((format!("host key {alg}"), host_key, only(&|p| p.key = vec![alg.clone()].into())));
    }
    for c in offer.cipher.iter() {
        servers.push((c.as_ref().into(), "ssh-ed25519", only(&|p| p.cipher = vec![*c].into())));
    }
    for m in offer.mac.iter() {
        let p = only(&|p| {
            p.cipher = vec![cipher::AES_128_CTR].into();
            p.mac = vec![*m].into();
        });
        servers.push((m.as_ref().into(), "ssh-ed25519", p));
    }
    for z in offer.compression.iter() {
        servers.push((z.as_ref().into(), "ssh-ed25519", only(&|p| p.compression = vec![*z].into())));
    }
    assert_eq!(servers.len(), 3 + 11 + 8 + 5 + 6 + 3);
    for (what, key, preferred) in servers {
        let server = TestServer::start(TestServerConfig {
            users: vec![TestUser::new("u").password("pw")],
            host_keys: vec![host_key(key)],
            exec: Some(echo()),
            preferred,
            ..TestServerConfig::default()
        })
        .await
        .unwrap();
        let events = Auto::new(LoginControl::new(), None, &[]);
        let mut req = request(server.port(), "u");
        req.password = Some(Zeroizing::new("pw".into()));
        let handle = run(req, &events).await.unwrap_or_else(|e| panic!("{what}: {e:?}"));
        assert_eq!(exec(&handle, "echo ok").await, ("ok\n".to_string(), Some(0)), "{what}");
    }
}

/// A login with a saved password; the server's lists are `kex` (its other lists are russh's).
async fn login_with_kex(kex: Vec<kex::Name>) -> (TestServer, Arc<Auto>, LoginHandle) {
    let server = TestServer::start(TestServerConfig {
        users: vec![TestUser::new("u").password("pw")],
        exec: Some(echo()),
        preferred: Preferred { kex: kex.into(), ..Preferred::default() },
        ..TestServerConfig::default()
    })
    .await
    .unwrap();
    let events = Auto::new(LoginControl::new(), None, &[]);
    let mut req = request(server.port(), "u");
    req.password = Some(Zeroizing::new("pw".into()));
    let handle = run(req, &events).await.expect("login");
    (server, events, handle)
}

/// A server that knows a post-quantum key exchange gets it, whatever its own order; one that knows none negotiates what
/// 1.1.4 got from it. The name reaches the owner of the login.
#[tokio::test(flavor = "multi_thread")]
async fn the_key_exchange_is_post_quantum_where_the_server_knows_one_and_as_before_elsewhere() {
    let old = ssh2_preferred().kex.to_vec();
    let with = |new: &[kex::Name]| old.iter().chain(new).copied().collect::<Vec<_>>();
    for (server, want) in [
        // In turn: like OpenSSH since 9.9, a server without ML-KEM, like OpenSSH 9.0 to 9.8, two older ones.
        (
            with(&[kex::SNTRUP761X25519_SHA512_OPENSSH, kex::SNTRUP761X25519_SHA512, kex::MLKEM768X25519_SHA256]),
            "mlkem768x25519-sha256",
        ),
        (with(&[kex::SNTRUP761X25519_SHA512_OPENSSH, kex::SNTRUP761X25519_SHA512]), "sntrup761x25519-sha512"),
        (with(&[kex::SNTRUP761X25519_SHA512_OPENSSH]), "sntrup761x25519-sha512@openssh.com"),
        (old.clone(), "curve25519-sha256@libssh.org"),
        (vec![kex::DH_GEX_SHA256, kex::DH_G14_SHA256], "diffie-hellman-group-exchange-sha256"),
    ] {
        let (_server, events, handle) = login_with_kex(server).await;
        assert_eq!(*events.kex.lock(), [want]);
        assert_eq!(exec(&handle, "echo ok").await, ("ok\n".to_string(), Some(0)), "{want}");
    }
}

/// A later key exchange works with the post-quantum ones too, and stays with the one of the first.
#[tokio::test(flavor = "multi_thread")]
async fn a_second_post_quantum_key_exchange_keeps_the_connection() {
    for kex in crate::algorithms::POST_QUANTUM_KEX {
        let (_server, events, handle) = login_with_kex(vec![kex, kex::CURVE25519]).await;
        handle.rekey_soon().await.unwrap();
        assert_eq!(exec(&handle, "echo again").await, ("again\n".to_string(), Some(0)), "{kex:?}");
        for _ in 0..100 {
            if events.kex.lock().len() > 1 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert_eq!(*events.kex.lock(), [kex.as_ref(), kex.as_ref()]);
        assert!(!handle.end.ended());
    }
}

/// A connection cut during the key exchange fails: a second try with the old list would let whoever cut it choose a key
/// exchange that is not post-quantum.
#[tokio::test(flavor = "multi_thread")]
async fn a_connection_cut_during_the_key_exchange_is_not_tried_again_with_a_weaker_offer() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let events = Auto::new(LoginControl::new(), None, &[]);
    let client = tokio::spawn(async move { run(request(port, "u"), &events).await.map(|_| ()) });
    let (mut s, _) = listener.accept().await.unwrap();
    s.write_all(b"SSH-2.0-OpenSSH_6.6\r\n").await.unwrap();
    while s.read_u8().await.unwrap() != b'\n' {}
    let _ = s.read_u32().await.unwrap();
    drop(s);
    assert!(client.await.unwrap().is_err());
    assert!(tokio::time::timeout(Duration::from_millis(300), listener.accept()).await.is_err());
}

/// An RSA user key signs with SHA-2 where the server names it, and with ssh-rsa where the server knows nothing newer.
#[tokio::test(flavor = "multi_thread")]
async fn an_rsa_user_key_signs_with_the_best_hash_the_server_names() {
    let key =
        generate_key_blocking(&KeyGenRequest { key_type: KeyType::Rsa, bits: Some(2048), comment: "t".into(), passphrase: None })
            .unwrap();
    let rsa = |hash| Algorithm::Rsa { hash };
    for (algorithms, want) in [
        (vec![rsa(None), rsa(Some(HashAlg::Sha256)), rsa(Some(HashAlg::Sha512))], Some(HashAlg::Sha512)),
        (vec![rsa(None), rsa(Some(HashAlg::Sha256))], Some(HashAlg::Sha256)),
        (vec![rsa(None)], None),
    ] {
        let server = TestServer::start(TestServerConfig {
            users: vec![TestUser::new("k").key_line(&key.meta.public_key)],
            host_keys: vec![host_key("ssh-rsa")],
            preferred: Preferred { key: algorithms.into(), ..Preferred::default() },
            ..TestServerConfig::default()
        })
        .await
        .unwrap();
        let events = Auto::new(LoginControl::new(), None, &[]);
        let mut req = request(server.port(), "k");
        req.private_key = Some(key.private_key.clone());
        let handle = run(req, &events).await.unwrap_or_else(|e| panic!("{want:?}: {e:?}"));
        assert_eq!(handle.best_supported_rsa_hash().await.unwrap().flatten(), want);
        assert_eq!(server.attempts().last().map(String::as_str), Some("publickey:k:ok"), "{want:?}");
    }
}

/// A later key exchange with the same host key keeps the connection and asks nobody again.
#[tokio::test(flavor = "multi_thread")]
async fn a_second_key_exchange_keeps_the_connection_without_a_new_question() {
    let server = TestServer::start(TestServerConfig {
        users: vec![TestUser::new("u").password("pw")],
        host_keys: vec![host_key("ssh-rsa")],
        exec: Some(echo()),
        ..TestServerConfig::default()
    })
    .await
    .unwrap();
    let events = Auto::new(LoginControl::new(), None, &[]);
    let mut req = request(server.port(), "u");
    req.password = Some(Zeroizing::new("pw".into()));
    let handle = run(req, &events).await.expect("login");
    assert!(events.host_key.lock().take().is_some());
    for _ in 0..3 {
        handle.rekey_soon().await.unwrap();
        assert_eq!(exec(&handle, "echo again").await, ("again\n".to_string(), Some(0)));
    }
    assert!(events.host_key.lock().is_none());
    assert!(!handle.end.ended());
}
