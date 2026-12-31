//! The models on the disk: `<folder>/<pack>-<revision>/`. A file that is not whole yet is `<name>.part`; a download that was
//! broken off goes on there. `checked.json` holds the size and the time of every file whose content was checked, so that it is
//! hashed again only when it changed. A file that is not in it is never handed to the engine.

use std::collections::HashMap;
use std::fs::File;
use std::io::{self, ErrorKind, Read as _};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock, Weak};
use std::time::{Duration, Instant, UNIX_EPOCH};

use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncWriteExt as _, BufWriter};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;
use unimux_net::{HttpClient, Redirect, Request, UrlCheck};

use crate::models::{HOST, ModelFile, PackFiles, files_of};
use crate::{Fault, Pack, PackState, PackStatus, Shelf, VoiceStatus};

/// This long without a byte is no network.
const STALL: Duration = Duration::from_secs(60);
/// Who watches hears of changes this often.
const TELL_EVERY: Duration = Duration::from_millis(200);
const CHECKED: &str = "checked.json";
/// A redirect or two lead from the host to its storage.
const MAX_REDIRECTS: u32 = 5;
const CHUNK: usize = 1024 * 1024;

type Tell = Arc<dyn Fn(VoiceStatus) + Send + Sync>;
type LetGo = Box<dyn Fn(Pack) -> Result<(), Fault> + Send + Sync>;
type Outcome = Result<(), Fault>;

/// Where the files come from and what the disk says; the tests have their own.
pub(crate) struct Source {
    pub host: String,
    pub may_ask: UrlCheck,
    pub stall: Duration,
    pub free_on: fn(&Path) -> Option<u64>,
    pub files_of: fn(Pack) -> PackFiles,
}

impl Default for Source {
    fn default() -> Self {
        // The storage behind the host has changing names, so only the way there is held: every hop is encrypted, and what
        // comes is checked against its sha256.
        let may_ask: UrlCheck = Arc::new(|url| url.scheme() == "https");
        Source { host: HOST.into(), may_ask, stall: STALL, free_on, files_of }
    }
}

/// A download that waits or runs.
struct Running {
    number: u64,
    state: PackState,
    done: u64,
    cancel: CancellationToken,
    ends: watch::Receiver<Option<Outcome>>,
}

#[derive(Default)]
struct Told {
    to: Option<Tell>,
    last: Option<Instant>,
    /// One more is on its way.
    is_due: bool,
}

pub(crate) struct DiskShelf {
    folder: PathBuf,
    source: Source,
    running: Mutex<HashMap<Pack, Running>>,
    faults: Mutex<HashMap<Pack, Fault>>,
    numbers: Mutex<u64>,
    /// One download after the other: two would only share the line.
    turn: tokio::sync::Mutex<()>,
    /// Whoever changes the files of a pack; in the order of [`Pack::ALL`].
    hands: [tokio::sync::Mutex<()>; Pack::ALL.len()],
    told: Mutex<Told>,
    client: OnceLock<HttpClient>,
    /// Asks the engine to let go of the files of a pack.
    let_go: OnceLock<LetGo>,
    me: Weak<DiskShelf>,
}

/// What a file was when its content was checked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Mark {
    size: u64,
    /// Nanoseconds; text, as JSON has no such numbers.
    time: String,
    sha256: String,
}

type Marks = HashMap<String, Mark>;

fn mark_of(path: &Path, sha256: &str) -> Option<Mark> {
    let about = std::fs::metadata(path).ok().filter(|about| about.is_file())?;
    let time = about.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_nanos().to_string();
    Some(Mark { size: about.len(), time, sha256: sha256.into() })
}

fn marks_in(folder: &Path) -> Marks {
    std::fs::read(folder.join(CHECKED)).ok().and_then(|text| serde_json::from_slice(&text).ok()).unwrap_or_default()
}

fn is_checked(folder: &Path, marks: &Marks, file: &ModelFile) -> bool {
    let known = marks.get(&file.name).filter(|mark| mark.size == file.bytes && mark.sha256 == file.sha256);
    known.is_some() && mark_of(&folder.join(&file.name), &file.sha256).as_ref() == known
}

fn size_of(path: &Path) -> u64 {
    std::fs::metadata(path).map_or(0, |about| about.len())
}

fn part_of(folder: &Path, file: &ModelFile) -> PathBuf {
    folder.join(format!("{}.part", file.name))
}

/// Whether the content is the one it must be.
fn is_right(path: &Path, file: &ModelFile, cancel: &CancellationToken) -> Result<bool, Fault> {
    let hash = || -> io::Result<Option<String>> {
        let (mut from, mut hasher, mut buffer) = (File::open(path)?, Sha256::new(), vec![0; CHUNK]);
        loop {
            if cancel.is_cancelled() {
                return Ok(None);
            }
            match from.read(&mut buffer)? {
                0 => return Ok(Some(hasher.finalize().iter().map(|byte| format!("{byte:02x}")).collect())),
                n => hasher.update(&buffer[..n]),
            }
        }
    };
    let hash = hash().map_err(|_| Fault::Engine)?.ok_or(Fault::Cancelled)?;
    Ok(size_of(path) == file.bytes && hash == file.sha256)
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, Fault> {
    tokio::task::spawn_blocking(work).await.map_err(|_| Fault::Engine)
}

/// A virus scanner may hold a file that was just written.
fn patiently(mut work: impl FnMut() -> io::Result<()>) -> io::Result<()> {
    let mut last = work();
    for _ in 0..20 {
        match &last {
            Err(e)
                if matches!(e.kind(), ErrorKind::PermissionDenied | ErrorKind::ResourceBusy) || e.raw_os_error() == Some(32) =>
            {
                std::thread::sleep(Duration::from_millis(50));
                last = work();
            }
            _ => break,
        }
    }
    last
}

impl DiskShelf {
    pub fn new(folder: PathBuf, source: Source) -> Arc<Self> {
        Arc::new_cyclic(|me| Self {
            folder,
            source,
            running: Mutex::default(),
            faults: Mutex::default(),
            numbers: Mutex::default(),
            turn: tokio::sync::Mutex::default(),
            hands: Default::default(),
            told: Mutex::default(),
            client: OnceLock::new(),
            let_go: OnceLock::new(),
            me: me.clone(),
        })
    }

    /// Who is asked before the files of a pack go.
    pub fn ask_before_removal(&self, let_go: LetGo) {
        let _ = self.let_go.set(let_go);
    }

    fn hand(&self, pack: Pack) -> &tokio::sync::Mutex<()> {
        &self.hands[Pack::ALL.iter().position(|p| *p == pack).unwrap_or_default()]
    }

    fn folder_of(&self, files: &PackFiles) -> PathBuf {
        self.folder.join(&files.folder)
    }

    /// The folder of a pack that is whole and checked.
    pub fn ready(&self, pack: Pack) -> Option<PathBuf> {
        let files = (self.source.files_of)(pack);
        let folder = self.folder_of(&files);
        let marks = marks_in(&folder);
        files.files.iter().all(|file| is_checked(&folder, &marks, file)).then_some(folder)
    }

    fn status_of(&self, pack: Pack) -> PackStatus {
        let files = (self.source.files_of)(pack);
        let bytes = files.bytes();
        if let Some(run) = self.running.lock().get(&pack) {
            return PackStatus { id: pack, bytes, done: run.done.min(bytes), state: run.state, fault: None };
        }
        let folder = self.folder_of(&files);
        let marks = marks_in(&folder);
        let mut is_ready = true;
        let done = files.files.iter().map(|file| {
            if is_checked(&folder, &marks, file) {
                return file.bytes;
            }
            is_ready = false;
            size_of(&folder.join(&file.name)).max(size_of(&part_of(&folder, file))).min(file.bytes)
        });
        let done = done.sum();
        let state = if is_ready { PackState::Ready } else { PackState::Absent };
        let fault = if is_ready { None } else { self.faults.lock().get(&pack).copied() };
        PackStatus { id: pack, bytes, done, state, fault }
    }

    /// Tells who watches, now or when the last time is long enough ago.
    fn changed(&self) {
        let wait = {
            let mut told = self.told.lock();
            if told.to.is_none() || told.is_due {
                return;
            }
            let wait = told.last.map_or(Duration::ZERO, |last| TELL_EVERY.saturating_sub(last.elapsed()));
            told.is_due = !wait.is_zero();
            wait
        };
        match (tokio::runtime::Handle::try_current(), self.me.upgrade()) {
            (Ok(runtime), Some(me)) if !wait.is_zero() => {
                runtime.spawn(async move {
                    tokio::time::sleep(wait).await;
                    me.tell_now();
                });
            }
            _ => self.tell_now(),
        }
    }

    fn tell_now(&self) {
        let tell = {
            let mut told = self.told.lock();
            (told.last, told.is_due) = (Some(Instant::now()), false);
            told.to.clone()
        };
        if let Some(tell) = tell {
            tell(self.status());
        }
    }

    /// Changes the download, unless another one took its place.
    fn step(&self, pack: Pack, number: u64, change: impl FnOnce(&mut Running)) {
        if let Some(run) = self.running.lock().get_mut(&pack).filter(|run| run.number == number) {
            change(run);
        }
        self.changed();
    }

    fn begin(self: Arc<Self>, pack: Pack) -> watch::Receiver<Option<Outcome>> {
        let mut running = self.running.lock();
        if let Some(run) = running.get(&pack) {
            return run.ends.clone();
        }
        let done = self.done_of(pack);
        let number = {
            let mut numbers = self.numbers.lock();
            *numbers += 1;
            *numbers
        };
        let (tell_end, ends) = watch::channel(None);
        let cancel = CancellationToken::new();
        running.insert(pack, Running { number, state: PackState::Waiting, done, cancel: cancel.clone(), ends: ends.clone() });
        drop(running);
        self.faults.lock().remove(&pack);
        self.changed();
        // A task of its own: the page that asked may be gone long before the end.
        tokio::spawn(async move {
            let outcome = self.fetch_all(pack, number, &cancel).await;
            let was_ours = {
                let mut running = self.running.lock();
                let is_ours = running.get(&pack).is_some_and(|run| run.number == number);
                if is_ours {
                    running.remove(&pack);
                }
                is_ours
            };
            if let Err(fault) = outcome
                && fault != Fault::Cancelled
                && was_ours
            {
                self.faults.lock().insert(pack, fault);
            }
            self.changed();
            let _ = tell_end.send(Some(outcome));
        });
        ends
    }

    /// What is there of a pack that is not being fetched.
    fn done_of(&self, pack: Pack) -> u64 {
        let files = (self.source.files_of)(pack);
        let folder = self.folder_of(&files);
        let there = |file: &ModelFile| size_of(&folder.join(&file.name)).max(size_of(&part_of(&folder, file))).min(file.bytes);
        files.files.iter().map(there).sum()
    }

    async fn fetch_all(&self, pack: Pack, number: u64, cancel: &CancellationToken) -> Outcome {
        let _ours = tokio::select! {
            biased;
            () = cancel.cancelled() => return Err(Fault::Cancelled),
            // The hand first: a cancelled download of the same pack may still put its file down.
            ours = async { (self.hand(pack).lock().await, self.turn.lock().await) } => ours,
        };
        let files = (self.source.files_of)(pack);
        let folder = self.folder_of(&files);
        std::fs::create_dir_all(&folder).map_err(|_| Fault::Engine)?;
        let mut marks = marks_in(&folder);
        let mut before = 0;
        // What is whole already, also when only our list of it is gone.
        let mut missing = Vec::new();
        for file in &files.files {
            let path = folder.join(&file.name);
            if !is_checked(&folder, &marks, file) {
                if size_of(&path) == file.bytes {
                    self.step(pack, number, |run| run.state = PackState::Checking);
                    if self.check(&path, file, cancel).await? {
                        self.remember(&folder, &mut marks, file)?;
                        continue;
                    }
                }
                let _ = std::fs::remove_file(&path);
                missing.push(file);
            }
        }
        let needed: u64 = missing.iter().map(|file| file.bytes - size_of(&part_of(&folder, file)).min(file.bytes)).sum();
        self.has_room(&folder, needed)?;
        for file in &files.files {
            if missing.contains(&file) {
                self.step(pack, number, |run| run.state = PackState::Loading);
                let part = part_of(&folder, file);
                self.load(file, &part, cancel, |done| self.step(pack, number, |run| run.done = before + done)).await?;
                self.step(pack, number, |run| (run.state, run.done) = (PackState::Checking, before + file.bytes));
                if !self.check(&part, file, cancel).await? {
                    let _ = std::fs::remove_file(&part);
                    return Err(Fault::Damaged);
                }
                patiently(|| std::fs::rename(&part, folder.join(&file.name))).map_err(|_| Fault::Engine)?;
                self.remember(&folder, &mut marks, file)?;
            }
            before += file.bytes;
        }
        for name in files.old {
            // One that is still open somewhere only takes room.
            let _ = std::fs::remove_file(folder.join(name));
            if marks.remove(*name).is_some() {
                let _ = write_marks(&folder, &marks);
            }
        }
        Ok(())
    }

    async fn check(&self, path: &Path, file: &ModelFile, cancel: &CancellationToken) -> Result<bool, Fault> {
        let (path, file, cancel) = (path.to_path_buf(), file.clone(), cancel.clone());
        blocking(move || is_right(&path, &file, &cancel)).await?
    }

    fn remember(&self, folder: &Path, marks: &mut Marks, file: &ModelFile) -> Outcome {
        let mark = mark_of(&folder.join(&file.name), &file.sha256).ok_or(Fault::Engine)?;
        marks.insert(file.name.clone(), mark);
        write_marks(folder, marks).map_err(|_| Fault::Engine)
    }

    /// Room for what is missing and a tenth more. A disk that does not say is tried.
    fn has_room(&self, folder: &Path, needed: u64) -> Outcome {
        let wanted = needed + needed / 10;
        match (self.source.free_on)(folder) {
            Some(free) if free < wanted => Err(Fault::Disk { missing: wanted - free }),
            _ => Ok(()),
        }
    }

    fn client(&self) -> Result<&HttpClient, Fault> {
        if self.client.get().is_none() {
            let _ = self.client.set(HttpClient::new().map_err(|_| Fault::Network)?);
        }
        self.client.get().ok_or(Fault::Network)
    }

    /// Fills `part` up to the size of the file, from where it is. Whatever ends it, what came stays.
    async fn load(&self, file: &ModelFile, part: &Path, cancel: &CancellationToken, tell: impl Fn(u64)) -> Outcome {
        let mut have = size_of(part);
        if have > file.bytes {
            have = 0;
        }
        if have == file.bytes {
            return Ok(());
        }
        // Only what the file is: no name of the program, no cookie, nothing about the user.
        let request = Request::get(&format!("{}/{}", self.source.host, file.path))
            .map_err(|_| Fault::Network)?
            .redirect(Redirect::Follow { max: MAX_REDIRECTS })
            .url_check(self.source.may_ask.clone())
            .cancel(cancel.clone());
        let request = if have > 0 { request.header("Range", &format!("bytes={have}-")) } else { request };
        let or_cancelled = |fault: Fault| if cancel.is_cancelled() { Fault::Cancelled } else { fault };
        let answer = tokio::time::timeout(self.source.stall, self.client()?.fetch_stream(request)).await;
        let mut answer = answer.map_err(|_| Fault::Network)?.map_err(|_| or_cancelled(Fault::Network))?;
        let goes_on = answer.status == 206
            && answer.header("content-range").is_some_and(|range| range.trim().starts_with(&format!("bytes {have}-")));
        if !goes_on {
            if answer.status != 200 {
                if answer.status == 416 {
                    // The host has no such place in the file: from the start the next time.
                    let _ = tokio::fs::remove_file(part).await;
                }
                return Err(Fault::Network);
            }
            have = 0;
        }
        let write = |e: io::Error| match e.kind() {
            ErrorKind::StorageFull => {
                let free = part.parent().and_then(self.source.free_on).unwrap_or(0);
                Fault::Disk { missing: (file.bytes - size_of(part).min(file.bytes)).saturating_sub(free).max(1) }
            }
            _ => Fault::Engine,
        };
        let mut open = tokio::fs::OpenOptions::new();
        let to = open.create(true).write(true).append(goes_on).truncate(!goes_on).open(part).await.map_err(write)?;
        let mut to = BufWriter::with_capacity(CHUNK, to);
        tell(have);
        let outcome = loop {
            match tokio::time::timeout(self.source.stall, answer.body.chunk()).await {
                Err(_) => break Err(Fault::Network),
                Ok(Err(_)) => break Err(or_cancelled(Fault::Network)),
                Ok(Ok(None)) => break if have == file.bytes { Ok(()) } else { Err(Fault::Network) },
                Ok(Ok(Some(chunk))) => {
                    have += chunk.len() as u64;
                    if have > file.bytes {
                        break Err(Fault::Damaged);
                    }
                    if let Err(e) = to.write_all(&chunk).await {
                        break Err(write(e));
                    }
                    tell(have);
                }
            }
        };
        let kept = to.flush().await;
        if outcome == Err(Fault::Damaged) {
            drop(to);
            let _ = tokio::fs::remove_file(part).await;
            return outcome;
        }
        outcome?;
        kept.map_err(write)?;
        // The name says that the file is whole, so its content has to be on the disk first.
        to.into_inner().sync_all().await.map_err(write)
    }

    /// The engine could not use the files of a pack: whether they are what they should be. A wrong one goes, and the pack has
    /// to be fetched again ([`Fault::Damaged`]); else the fault is not theirs ([`Fault::Engine`]).
    pub async fn look_again(&self, pack: Pack) -> Fault {
        let _hand = self.hand(pack).lock().await;
        let files = (self.source.files_of)(pack);
        let folder = self.folder_of(&files);
        let mut marks = marks_in(&folder);
        let mut is_damaged = false;
        for file in &files.files {
            let path = folder.join(&file.name);
            if matches!(self.check(&path, file, &CancellationToken::new()).await, Ok(true)) {
                continue;
            }
            is_damaged = true;
            marks.remove(&file.name);
            let _ = patiently(|| std::fs::remove_file(&path));
        }
        if !is_damaged {
            return Fault::Engine;
        }
        let _ = write_marks(&folder, &marks);
        self.faults.lock().insert(pack, Fault::Damaged);
        self.changed();
        Fault::Damaged
    }
}

fn write_marks(folder: &Path, marks: &Marks) -> io::Result<()> {
    let next = folder.join(format!("{CHECKED}.new"));
    std::fs::write(&next, serde_json::to_vec(marks)?)?;
    patiently(|| std::fs::rename(&next, folder.join(CHECKED)))
}

impl Shelf for DiskShelf {
    fn status(&self) -> VoiceStatus {
        VoiceStatus { packs: Pack::ALL.map(|pack| self.status_of(pack)).to_vec(), is_there: true, languages: Vec::new() }
    }

    fn watch(&self, tell: Tell) {
        self.told.lock().to = Some(tell);
    }

    fn fetch(&self, pack: Pack) -> BoxFuture<'_, Outcome> {
        Box::pin(async move {
            if self.ready(pack).is_some() {
                return Ok(());
            }
            let mut ends = self.me.upgrade().ok_or(Fault::Gone)?.begin(pack);
            ends.wait_for(Option::is_some).await.map_or(Err(Fault::Engine), |outcome| outcome.unwrap_or(Err(Fault::Engine)))
        })
    }

    fn cancel(&self, pack: Pack) {
        // Out of the list at once, so that a new download may begin; it waits until this one has put its file down.
        if let Some(run) = self.running.lock().remove(&pack) {
            run.cancel.cancel();
        }
        self.faults.lock().remove(&pack);
        self.changed();
    }

    fn remove(&self, pack: Pack) -> Outcome {
        if self.running.lock().contains_key(&pack) {
            return Err(Fault::Busy);
        }
        // A cancelled download may still write its last bytes.
        let _hand = self.hand(pack).try_lock().map_err(|_| Fault::Busy)?;
        if let Some(let_go) = self.let_go.get() {
            let_go(pack)?;
        }
        let folder = self.folder_of(&(self.source.files_of)(pack));
        // First the list: whatever happens then, nothing half removed counts as ready.
        let _ = std::fs::remove_file(folder.join(CHECKED));
        let removed = patiently(|| match std::fs::remove_dir_all(&folder) {
            Err(e) if e.kind() != ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        });
        self.faults.lock().remove(&pack);
        self.changed();
        removed.map_err(|_| Fault::Busy)
    }
}

/// The bytes this user may still write on the disk of `folder`.
fn free_on(folder: &Path) -> Option<u64> {
    #[cfg(windows)]
    {
        use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
        let mut free = 0;
        // SAFETY: the path ends with a zero and lives as long as the call, and `free` is a u64 to write to.
        unsafe { GetDiskFreeSpaceExW(&windows::core::HSTRING::from(folder), Some(&mut free), None, None) }.ok()?;
        Some(free)
    }
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt as _;
        let path = std::ffi::CString::new(folder.as_os_str().as_bytes()).ok()?;
        let mut about = std::mem::MaybeUninit::<libc::statvfs>::uninit();
        // SAFETY: the path ends with a zero, and `about` is read only after the call says it filled it.
        let about = unsafe { (libc::statvfs(path.as_ptr(), about.as_mut_ptr()) == 0).then(|| about.assume_init()) }?;
        #[allow(clippy::unnecessary_cast)] // The types of the fields differ between the systems.
        Some((about.f_bavail as u64).saturating_mul(about.f_frsize as u64))
    }
}

#[cfg(test)]
#[path = "shelf_tests.rs"]
mod tests;
