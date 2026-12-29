use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use tokio::io::{AsyncBufReadExt as _, AsyncReadExt as _, BufReader};
use tokio::net::TcpListener;

use super::*;

const BIG: usize = 300_000;

fn content(name: &str) -> Vec<u8> {
    let long = if name == "big.onnx" { BIG } else { 1000 };
    (0..long).map(|i| (i * 31 + name.len()) as u8).collect()
}

/// Two small files in place of the real ones; the third pack has one of them.
fn small(pack: Pack) -> PackFiles {
    let file = |name: &str| {
        let content = content(name);
        let sha256 = Sha256::digest(&content).iter().map(|byte| format!("{byte:02x}")).collect();
        ModelFile { name: name.into(), path: format!("repo/{name}"), bytes: content.len() as u64, sha256 }
    };
    let names: &[&str] = if pack == Pack::Supertonic { &["tokens.txt"] } else { &["big.onnx", "tokens.txt"] };
    PackFiles {
        folder: format!("{pack:?}-12345678").to_lowercase(),
        files: names.iter().map(|name| file(name)).collect(),
        old: &["old.onnx"],
    }
}

/// What the host does wrong.
#[derive(Default)]
struct Host {
    /// Ends the connection after this many bytes of a body, once.
    breaks_after: AtomicU64,
    /// Goes quiet instead of ending it.
    stalls: AtomicBool,
    wrong: AtomicBool,
    no_ranges: AtomicBool,
    /// The heads of all requests.
    asked: Mutex<Vec<String>>,
    /// Waits this long in the middle of a body, in ms.
    slow: AtomicU64,
}

async fn host(host: Arc<Host>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        while let Ok((socket, _)) = listener.accept().await {
            tokio::spawn(answer(host.clone(), BufReader::new(socket)));
        }
    });
    address
}

async fn answer(host: Arc<Host>, mut socket: BufReader<tokio::net::TcpStream>) {
    let mut head = String::new();
    while !head.ends_with("\r\n\r\n") {
        if socket.read_line(&mut head).await.unwrap_or(0) == 0 {
            return;
        }
    }
    host.asked.lock().push(head.clone());
    let path = head.split(' ').nth(1).unwrap().to_string();
    // As the real host: the file is somewhere else.
    if let Some(name) = path.strip_prefix("/repo/") {
        let to = format!("HTTP/1.1 302 Found\r\nLocation: /storage/{name}\r\nContent-Length: 0\r\n\r\n");
        let _ = socket.write_all(to.as_bytes()).await;
        return;
    }
    let mut body = content(path.trim_start_matches("/storage/"));
    if host.wrong.load(Ordering::SeqCst) {
        body[10] ^= 1;
    }
    let range = head.lines().find_map(|line| line.to_lowercase().strip_prefix("range: bytes=").map(str::to_string));
    let from: usize = range.map_or(0, |range| range.trim_end_matches('-').parse().unwrap());
    let from = if host.no_ranges.load(Ordering::SeqCst) { 0 } else { from };
    let status = if from > 0 {
        format!("206 Partial Content\r\nContent-Range: bytes {from}-{}/{}", body.len() - 1, body.len())
    } else {
        "200 OK".into()
    };
    let rest = &body[from..];
    let _ = socket.write_all(format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\n\r\n", rest.len()).as_bytes()).await;
    let breaks = host.breaks_after.swap(0, Ordering::SeqCst) as usize;
    if breaks > 0 {
        let _ = socket.write_all(&rest[..breaks]).await;
        let _ = socket.flush().await;
        if host.stalls.load(Ordering::SeqCst) {
            let _ = socket.read_u8().await;
        }
        return;
    }
    let half = rest.len() / 2;
    let _ = socket.write_all(&rest[..half]).await;
    tokio::time::sleep(Duration::from_millis(host.slow.load(Ordering::SeqCst))).await;
    let _ = socket.write_all(&rest[half..]).await;
}

async fn shelf(folder: &Path, server: &Arc<Host>) -> Arc<DiskShelf> {
    let address = host(server.clone()).await;
    let source = Source {
        host: address,
        may_ask: Arc::new(|url| url.host_str() == Some("127.0.0.1")),
        stall: Duration::from_millis(400),
        free_on: |_| Some(1 << 40),
        files_of: small,
    };
    DiskShelf::new(folder.into(), source)
}

fn state(shelf: &DiskShelf, pack: Pack) -> (PackState, u64, Option<Fault>) {
    let is = shelf.status().packs.into_iter().find(|p| p.id == pack).unwrap();
    (is.state, is.done, is.fault)
}

#[tokio::test]
async fn a_pack_is_fetched_checked_and_kept() {
    let folder = tempfile::tempdir().unwrap();
    // Names with spaces and Polish letters are quite usual.
    let folder = folder.path().join("Użytkownik ąę").join("voice");
    let server = Arc::new(Host::default());
    let shelf_ = shelf(&folder, &server).await;
    assert_eq!(state(&shelf_, Pack::Ultra), (PackState::Absent, 0, None));
    assert!(!folder.exists(), "asking makes nothing");
    let told = Arc::new(Mutex::new(Vec::new()));
    let into = told.clone();
    shelf_.watch(Arc::new(move |status: VoiceStatus| into.lock().push((Instant::now(), status.packs[0].clone()))));
    // Two at once are one download.
    assert_eq!(tokio::join!(shelf_.fetch(Pack::Ultra), shelf_.fetch(Pack::Ultra)), (Ok(()), Ok(())));
    assert_eq!(server.asked.lock().len(), 4, "two files with a redirect each");
    let whole = BIG as u64 + 1000;
    assert_eq!(state(&shelf_, Pack::Ultra), (PackState::Ready, whole, None));
    let ready = shelf_.ready(Pack::Ultra).unwrap();
    assert_eq!(std::fs::read(ready.join("big.onnx")).unwrap(), content("big.onnx"));
    assert!(!ready.join("big.onnx.part").exists());
    // Nothing about the user or the program goes out.
    for head in server.asked.lock().iter() {
        let names: Vec<_> =
            head.lines().skip(1).filter_map(|line| line.split_once(':')).map(|(name, _)| name.to_lowercase()).collect();
        assert_eq!(names, ["host"], "{head}");
    }
    tokio::time::sleep(TELL_EVERY * 2).await;
    let told = told.lock().clone();
    assert_eq!(told.last().unwrap().1.state, PackState::Ready);
    assert!(told.windows(2).all(|two| two[1].0 - two[0].0 >= TELL_EVERY - Duration::from_millis(20)), "at most 5 in a second");
    // The next run of the app knows it without a download.
    let again = shelf(&folder, &server).await;
    assert_eq!(state(&again, Pack::Ultra).0, PackState::Ready);
    assert_eq!(again.fetch(Pack::Ultra).await, Ok(()));
    assert_eq!(server.asked.lock().len(), 4);
}

#[tokio::test]
async fn a_broken_download_goes_on_where_it_was() {
    let folder = tempfile::tempdir().unwrap();
    let server = Arc::new(Host::default());
    let shelf = shelf(folder.path(), &server).await;
    server.breaks_after.store(100_000, Ordering::SeqCst);
    assert_eq!(shelf.fetch(Pack::Ultra).await, Err(Fault::Network));
    let (now, done, fault) = state(&shelf, Pack::Ultra);
    assert_eq!((now, fault), (PackState::Absent, Some(Fault::Network)));
    assert_eq!(done, 100_000);
    // Quiet for too long is a broken one too.
    server.breaks_after.store(50_000, Ordering::SeqCst);
    server.stalls.store(true, Ordering::SeqCst);
    assert_eq!(shelf.fetch(Pack::Ultra).await, Err(Fault::Network));
    assert_eq!(state(&shelf, Pack::Ultra).1, 150_000);
    assert_eq!(shelf.fetch(Pack::Ultra).await, Ok(()));
    let ranges: Vec<_> = server
        .asked
        .lock()
        .iter()
        .filter_map(|head| head.to_lowercase().split("range: ").nth(1).map(|r| r.lines().next().unwrap().to_string()))
        .collect();
    assert_eq!(ranges, ["bytes=100000-", "bytes=100000-", "bytes=150000-", "bytes=150000-"]);
    assert_eq!(state(&shelf, Pack::Ultra), (PackState::Ready, BIG as u64 + 1000, None));
}

#[tokio::test]
async fn a_host_that_cannot_go_on_starts_again() {
    let folder = tempfile::tempdir().unwrap();
    let server = Arc::new(Host::default());
    let shelf = shelf(folder.path(), &server).await;
    server.breaks_after.store(100_000, Ordering::SeqCst);
    assert_eq!(shelf.fetch(Pack::Redux).await, Err(Fault::Network));
    server.no_ranges.store(true, Ordering::SeqCst);
    assert_eq!(shelf.fetch(Pack::Redux).await, Ok(()));
    assert_eq!(std::fs::read(shelf.ready(Pack::Redux).unwrap().join("big.onnx")).unwrap(), content("big.onnx"));
}

#[tokio::test]
async fn a_wrong_file_is_deleted_and_never_ready() {
    let folder = tempfile::tempdir().unwrap();
    let server = Arc::new(Host::default());
    let shelf = shelf(folder.path(), &server).await;
    server.wrong.store(true, Ordering::SeqCst);
    assert_eq!(shelf.fetch(Pack::Ultra).await, Err(Fault::Damaged));
    assert_eq!(state(&shelf, Pack::Ultra), (PackState::Absent, 0, Some(Fault::Damaged)));
    assert_eq!(shelf.ready(Pack::Ultra), None);
    server.wrong.store(false, Ordering::SeqCst);
    assert_eq!(shelf.fetch(Pack::Ultra).await, Ok(()));
}

#[tokio::test]
async fn a_file_that_changed_is_checked_again_before_it_is_used() {
    let folder = tempfile::tempdir().unwrap();
    let server = Arc::new(Host::default());
    let shelf = shelf(folder.path(), &server).await;
    shelf.fetch(Pack::Ultra).await.unwrap();
    let ready = shelf.ready(Pack::Ultra).unwrap();
    let asked = server.asked.lock().len();
    // The list is gone, the files are right: nothing is fetched.
    std::fs::remove_file(ready.join(CHECKED)).unwrap();
    assert_eq!(state(&shelf, Pack::Ultra), (PackState::Absent, BIG as u64 + 1000, None));
    shelf.fetch(Pack::Ultra).await.unwrap();
    assert_eq!(server.asked.lock().len(), asked);
    // The same size, another content.
    let mut other = content("tokens.txt");
    other[5] ^= 1;
    std::fs::write(ready.join("tokens.txt"), other).unwrap();
    assert_eq!(shelf.ready(Pack::Ultra), None);
    shelf.fetch(Pack::Ultra).await.unwrap();
    assert_eq!(std::fs::read(ready.join("tokens.txt")).unwrap(), content("tokens.txt"));
    assert_eq!(server.asked.lock().len(), asked + 2);
    // The engine could not use it: right files are not to blame, wrong ones go.
    assert_eq!(shelf.look_again(Pack::Ultra).await, Fault::Engine);
    assert!(shelf.ready(Pack::Ultra).is_some());
    std::fs::write(ready.join("tokens.txt"), "x").unwrap();
    assert_eq!(shelf.look_again(Pack::Ultra).await, Fault::Damaged);
    assert_eq!(state(&shelf, Pack::Ultra), (PackState::Absent, BIG as u64, Some(Fault::Damaged)));
}

#[tokio::test]
async fn a_full_disk_is_said_before_the_first_byte() {
    let folder = tempfile::tempdir().unwrap();
    let server = Arc::new(Host::default());
    let source = Source { host: host(server.clone()).await, free_on: |_| Some(301_000), files_of: small, ..Source::default() };
    let shelf = DiskShelf::new(folder.path().into(), source);
    // 301,000 bytes and a tenth more.
    assert_eq!(shelf.fetch(Pack::Ultra).await, Err(Fault::Disk { missing: 30_100 }));
    assert_eq!(state(&shelf, Pack::Ultra).2, Some(Fault::Disk { missing: 30_100 }));
    assert!(server.asked.lock().is_empty());
    assert!(free_on(folder.path()).is_some_and(|free| free > 0));
}

#[tokio::test]
async fn only_encrypted_addresses_are_asked() {
    let may_ask = Source::default().may_ask;
    let may = |url: &str| may_ask(&unimux_net::Url::parse(url).unwrap());
    assert!(may("https://huggingface.co/x") && may("https://cdn.example/x") && !may("http://huggingface.co/x"));
    // Also where the host leads to.
    let folder = tempfile::tempdir().unwrap();
    let server = Arc::new(Host::default());
    let source = Source { host: host(server.clone()).await, files_of: small, ..Source::default() };
    assert_eq!(DiskShelf::new(folder.path().into(), source).fetch(Pack::Supertonic).await, Err(Fault::Network));
    assert!(server.asked.lock().is_empty());
}

#[tokio::test]
async fn cancelled_it_keeps_what_came_and_a_new_one_goes_on() {
    let folder = tempfile::tempdir().unwrap();
    let server = Arc::new(Host::default());
    server.slow.store(300, Ordering::SeqCst);
    let shelf = shelf(folder.path(), &server).await;
    let first = shelf.fetch(Pack::Ultra);
    let second = async {
        tokio::time::sleep(Duration::from_millis(150)).await;
        // One after the other, and what runs cannot be removed.
        assert_eq!(state(&shelf, Pack::Ultra).0, PackState::Loading);
        let waits = shelf.clone();
        let waits = tokio::spawn(async move { waits.fetch(Pack::Supertonic).await });
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert_eq!(state(&shelf, Pack::Supertonic).0, PackState::Waiting);
        assert_eq!(shelf.remove(Pack::Ultra), Err(Fault::Busy));
        shelf.cancel(Pack::Supertonic);
        assert_eq!(waits.await.unwrap(), Err(Fault::Cancelled));
        shelf.cancel(Pack::Ultra);
        assert_eq!(state(&shelf, Pack::Ultra).0, PackState::Absent);
        // Begun again at once.
        shelf.fetch(Pack::Ultra).await
    };
    assert_eq!(tokio::join!(first, second), (Err(Fault::Cancelled), Ok(())));
    assert!(server.asked.lock().iter().any(|head| head.to_lowercase().contains("range: bytes=1")), "it went on");
    assert_eq!(std::fs::read(shelf.ready(Pack::Ultra).unwrap().join("big.onnx")).unwrap(), content("big.onnx"));
}

#[tokio::test]
async fn removed_it_takes_no_room_and_the_engine_is_asked_first() {
    let folder = tempfile::tempdir().unwrap();
    let server = Arc::new(Host::default());
    let shelf = shelf(folder.path(), &server).await;
    shelf.ask_before_removal(Box::new(|pack| if pack == Pack::Ultra { Err(Fault::Busy) } else { Ok(()) }));
    for pack in [Pack::Ultra, Pack::Supertonic] {
        shelf.fetch(pack).await.unwrap();
    }
    assert_eq!(shelf.remove(Pack::Ultra), Err(Fault::Busy));
    assert!(shelf.ready(Pack::Ultra).is_some());
    // While another one loads.
    server.slow.store(200, Ordering::SeqCst);
    let loads = shelf.clone();
    let loads = tokio::spawn(async move { loads.fetch(Pack::Redux).await });
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(shelf.remove(Pack::Supertonic), Ok(()));
    assert_eq!(state(&shelf, Pack::Supertonic), (PackState::Absent, 0, None));
    assert!(!folder.path().join("supertonic-12345678").exists());
    assert_eq!(shelf.remove(Pack::Supertonic), Ok(()), "what is gone may go again");
    loads.await.unwrap().unwrap();
}

#[tokio::test]
async fn an_older_pack_gets_only_the_file_that_is_new_and_the_old_one_goes() {
    let folder = tempfile::tempdir().unwrap();
    let server = Arc::new(Host::default());
    let shelf = shelf(folder.path(), &server).await;
    let pack = folder.path().join("ultra-12345678");
    std::fs::create_dir_all(&pack).unwrap();
    std::fs::write(pack.join("tokens.txt"), content("tokens.txt")).unwrap();
    std::fs::write(pack.join("old.onnx"), "old").unwrap();
    server.wrong.store(true, Ordering::SeqCst);
    assert_eq!(shelf.fetch(Pack::Ultra).await, Err(Fault::Damaged));
    assert!(pack.join("old.onnx").exists(), "it stays as long as the new one is not there");
    server.wrong.store(false, Ordering::SeqCst);
    server.asked.lock().clear();
    shelf.fetch(Pack::Ultra).await.unwrap();
    assert!(server.asked.lock().iter().all(|head| head.contains("/big.onnx")), "{:?}", server.asked.lock());
    assert!(!pack.join("old.onnx").exists() && shelf.ready(Pack::Ultra).is_some());
}

#[test]
fn of_the_voice_of_the_test_builds_only_the_last_stage_is_missing() {
    let folder = tempfile::tempdir().unwrap();
    let voice = files_of(Pack::Supertonic);
    let pack = folder.path().join(&voice.folder);
    std::fs::create_dir_all(&pack).unwrap();
    let there = voice.files.iter().filter(|file| file.name != "vocoder.onnx").map(|file| (file.name.as_str(), file.bytes));
    for (name, bytes) in there.chain([("vocoder.int8.onnx", 25_991_073)]) {
        File::create(pack.join(name)).unwrap().set_len(bytes).unwrap();
    }
    let status = DiskShelf::new(folder.path().into(), Source::default()).status_of(Pack::Supertonic);
    // What the page says there is to load.
    assert_eq!((status.state, status.bytes - status.done), (PackState::Absent, 101_424_195));
}
