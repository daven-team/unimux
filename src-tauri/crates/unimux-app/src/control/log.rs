//! What agents in terminal cells did in programs, a file for each control: a cell has no chat that would show it. Kept 7 days and
//! 50 MB at the most, in `<data>/control`; the oldest go first, and of the newest one its pictures. Without the feature or its
//! setting there is nothing of it on the disk.
//!
//! What looks like a password or a key is masked before it is written, and what went into a field that may take one is not
//! written at all.

use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use base64::Engine;
use parking_lot::Mutex;
use serde_json::{Value, json};
use unimux_chat::redact::mask;
use unimux_control::{Picture, Step};

const KEPT: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const MOST_BYTES: u64 = 50 * 1024 * 1024;
const STEPS: &str = "steps.jsonl";
/// Steps of one control that are shown, the last ones.
const SHOWN: usize = 200;

/// The characters of a typed text that are kept.
const SHOWN_TEXT: usize = 200;

pub struct StepLog {
    dir: PathBuf,
    /// Two steps are not written into each other, and a folder without a file yet is not taken for an old one.
    kept: Mutex<Kept>,
}

struct Kept {
    /// The setting is on.
    is_on: bool,
    /// The controls that may still write: none from before the setting was switched off.
    runs: HashSet<String>,
}

/// A text of a step as it is shown and kept: first masked, then cut, so that no half of a key is left.
pub fn shown(text: &str) -> String {
    let text = if crate::control::mu("S1 mask") { text.to_string() } else { mask(text) };
    match text.char_indices().nth(SHOWN_TEXT) {
        Some((at, _)) => format!("{}...", &text[..at]),
        None => text,
    }
}

impl StepLog {
    pub fn new(data_dir: &Path) -> Self {
        Self { dir: data_dir.join("control"), kept: Mutex::new(Kept { is_on: true, runs: HashSet::new() }) }
    }

    /// Whether steps are kept from now on; what still wants to write from before does not. True when there is to be nothing
    /// any more ([`Self::clear`]).
    pub fn set_kept(&self, is_on: bool) -> bool {
        let mut kept = self.kept.lock();
        if !is_on {
            kept.runs.clear();
        }
        std::mem::replace(&mut kept.is_on, is_on) && !is_on
    }

    /// `run` may write from now on.
    pub fn begin(&self, run: &str) {
        let mut kept = self.kept.lock();
        if kept.is_on {
            kept.runs.insert(run.to_string());
        }
    }

    /// Nothing leads to the steps of `run`, or the user wants none.
    pub fn forget(&self, run: &str) {
        let mut kept = self.kept.lock();
        kept.runs.remove(run);
        if let Some(folder) = self.folder(run) {
            let _ = fs::remove_dir_all(folder);
        }
    }

    /// Removes all but what began since the setting was switched on again.
    pub fn clear(&self) {
        let kept = self.kept.lock();
        for (name, path) in self.runs() {
            if !kept.runs.contains(&name) {
                let _ = fs::remove_dir_all(path);
            }
        }
        // Only when nothing is left in it.
        let _ = fs::remove_dir(&self.dir);
    }

    /// The folders of the controls: nothing but what we made.
    fn runs(&self) -> Vec<(String, PathBuf)> {
        let all = fs::read_dir(&self.dir).into_iter().flatten().flatten();
        let ours = all.filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir())).filter_map(|entry| {
            let name = entry.file_name().to_str()?.to_string();
            uuid::Uuid::parse_str(&name).ok().map(|_| (name, entry.path()))
        });
        ours.collect()
    }

    /// The folder of a control; `None` for what is no name of one.
    fn folder(&self, run: &str) -> Option<PathBuf> {
        uuid::Uuid::parse_str(run).ok().map(|id| self.dir.join(id.to_string()))
    }

    pub fn add(&self, run: &str, count: u32, at: i64, step: &Step, picture: Option<&Picture>) -> std::io::Result<()> {
        let Some(folder) = self.folder(run) else { return Ok(()) };
        let kept = self.kept.lock();
        if !kept.runs.contains(run) {
            return Ok(());
        }
        fs::create_dir_all(&folder)?;
        let text = step.text.as_deref().filter(|_| !step.may_be_secret || crate::control::mu("S1 secret field")).map(shown);
        let mut line = json!(Step { text, element: step.element.as_deref().map(shown), ..step.clone() });
        line["at"] = json!(at);
        line["n"] = json!(count);
        let data = picture.and_then(|picture| base64::engine::general_purpose::STANDARD.decode(&picture.data).ok());
        if let Some(data) = data {
            let name = format!("{count}.jpg");
            fs::write(folder.join(&name), data)?;
            line["picture"] = json!(name);
        }
        let mut file = fs::File::options().create(true).append(true).open(folder.join(STEPS))?;
        file.write_all(format!("{line}\n").as_bytes())?;
        fit(&folder, MOST_BYTES);
        Ok(())
    }

    /// The steps of a control for the window, their pictures in them; empty when they are gone.
    pub fn read(&self, run: &str) -> Vec<Value> {
        let Some(folder) = self.folder(run) else { return vec![] };
        let text = fs::read_to_string(folder.join(STEPS)).unwrap_or_default();
        let mut steps: Vec<Value> = text.lines().filter_map(|line| serde_json::from_str(line).ok()).collect();
        steps.sort_by_key(|step| step["n"].as_u64());
        steps.drain(..steps.len().saturating_sub(SHOWN));
        for step in &mut steps {
            _ = step.as_object_mut().map(|step| step.shift_remove("n"));
            let name = step["picture"].as_str().filter(|name| is_picture(name));
            let data = name.and_then(|name| fs::read(folder.join(name)).ok());
            let url =
                data.map(|data| format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(data)));
            match url {
                Some(url) => step["picture"] = json!(url),
                None => _ = step.as_object_mut().map(|step| step.shift_remove("picture")),
            }
        }
        steps
    }

    /// Removes what is older than a week, and the oldest while there is too much.
    pub fn prune(&self, now: SystemTime) {
        self.prune_to(now, MOST_BYTES);
    }

    fn prune_to(&self, now: SystemTime, most: u64) {
        let _kept = self.kept.lock();
        let mut runs: Vec<(SystemTime, PathBuf)> = Vec::new();
        for (_, path) in self.runs() {
            let files = fs::read_dir(&path).into_iter().flatten().flatten().filter_map(|file| file.metadata().ok());
            let at = files.filter_map(|file| file.modified().ok()).max().unwrap_or(SystemTime::UNIX_EPOCH);
            runs.push((at, path));
        }
        runs.sort_by_key(|run| std::cmp::Reverse(run.0));
        let mut sum = 0;
        for (nth, (at, path)) in runs.into_iter().enumerate() {
            // The newest one is what the user looks for first: it loses pictures, and never its lines.
            sum += if nth == 0 && !crate::control::mu("S12 fit") { fit(&path, most) } else { size_of(&path) };
            let is_too_much = (nth > 0 || crate::control::mu("S12 fit")) && sum > most;
            if is_too_much || now.duration_since(at).is_ok_and(|age| age > KEPT) {
                let _ = fs::remove_dir_all(path);
            }
        }
    }
}

fn size_of(folder: &Path) -> u64 {
    fs::read_dir(folder).into_iter().flatten().flatten().filter_map(|file| file.metadata().ok()).map(|file| file.len()).sum()
}

/// Takes pictures out of the folder of a control, the first ones first, while it is larger than `most`. What it has then.
fn fit(folder: &Path, most: u64) -> u64 {
    let mut size = size_of(folder);
    if size <= most {
        return size;
    }
    let files = fs::read_dir(folder).into_iter().flatten().flatten();
    let mut pictures: Vec<(u64, u64, PathBuf)> = files
        .filter_map(|file| {
            let count = file.file_name().to_str()?.strip_suffix(".jpg")?.parse().ok()?;
            Some((count, file.metadata().ok()?.len(), file.path()))
        })
        .collect();
    pictures.sort_unstable();
    for (_, len, path) in pictures {
        if size <= most {
            break;
        }
        if fs::remove_file(path).is_ok() {
            size -= len;
        }
    }
    size
}

fn is_picture(name: &str) -> bool {
    name.strip_suffix(".jpg").is_some_and(|count| !count.is_empty() && count.bytes().all(|b| b.is_ascii_digit()))
}

#[cfg(test)]
mod tests {
    use unimux_control::StepKind;

    use super::*;

    fn picture(bytes: &[u8]) -> Picture {
        let data = base64::engine::general_purpose::STANDARD.encode(bytes);
        Picture { data, mime_type: "image/jpeg".into(), width: 1, height: 1 }
    }

    #[test]
    fn the_steps_come_back_with_their_pictures() {
        let dir = tempfile::tempdir().unwrap();
        let log = StepLog::new(dir.path());
        let run = uuid::Uuid::new_v4().to_string();
        assert!(log.read(&run).is_empty());
        let pressed = Step { element: Some("Zapisz".into()), ..Step::new(StepKind::Pressed, Some("Notatnik")) };
        log.begin(&run);
        log.add(&run, 1, 5, &pressed, None).unwrap();
        log.add(&run, 2, 6, &Step::new(StepKind::Pictured, Some("Notatnik")), Some(&picture(b"abc"))).unwrap();
        let steps = log.read(&run);
        assert_eq!(steps[0], json!({ "kind": "pressed", "program": "Notatnik", "element": "Zapisz", "at": 5 }));
        assert_eq!(steps[1]["picture"], "data:image/jpeg;base64,YWJj");
        // Whichever was written first.
        let run = uuid::Uuid::new_v4().to_string();
        log.begin(&run);
        for count in [3, 1, 2] {
            log.add(&run, count, 10 - i64::from(count), &pressed, None).unwrap();
        }
        assert_eq!(log.read(&run).iter().map(|step| step["at"].as_i64().unwrap()).collect::<Vec<_>>(), [9, 8, 7]);
        let run = uuid::Uuid::new_v4().to_string();
        log.begin(&run);
        log.add(&run, 1, 5, &pressed, None).unwrap();
        // Only the files of a control are read, whatever a line says.
        fs::write(dir.path().join("control").join(&run).join(STEPS), r#"{"kind":"pictured","picture":"../../state.json"}"#)
            .unwrap();
        fs::write(dir.path().join("state.json"), "secret").unwrap();
        assert_eq!(log.read(&run), [json!({ "kind": "pictured" })]);
        for no in ["", "..", "../control", "C:/"] {
            log.begin(no);
            assert!(log.read(no).is_empty(), "{no}");
            log.add(no, 1, 1, &pressed, None).unwrap();
        }
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    }

    #[test]
    fn a_week_and_a_size_are_the_most() {
        let dir = tempfile::tempdir().unwrap();
        let log = StepLog::new(dir.path());
        log.prune(SystemTime::now());
        let now = SystemTime::now();
        let ids: Vec<String> = (0..4).map(|_| uuid::Uuid::new_v4().to_string()).collect();
        for (at, id) in ids.iter().enumerate() {
            log.begin(id);
            log.add(id, 1, 1, &Step::new(StepKind::Pictured, None), Some(&picture(&[0; 1000]))).unwrap();
            for file in fs::read_dir(dir.path().join("control").join(id)).unwrap() {
                let file = fs::File::options().write(true).open(file.unwrap().path()).unwrap();
                file.set_modified(now - Duration::from_secs(at as u64 * 3 * 24 * 60 * 60)).unwrap();
            }
        }
        fs::create_dir(dir.path().join("control/of somebody else")).unwrap();
        let left = |log: &StepLog| ids.iter().filter(|id| !log.read(id).is_empty()).count();
        log.prune(now);
        assert_eq!(left(&log), 3, "the one of nine days ago is gone");
        log.prune_to(now, 1500);
        assert_eq!(left(&log), 1);
        assert!(!log.read(&ids[0]).is_empty(), "the newest stays");
        assert!(dir.path().join("control/of somebody else").exists());
    }

    /// What reaches the disk, not what is shown of it.
    #[test]
    fn no_secret_reaches_the_disk() {
        let dir = tempfile::tempdir().unwrap();
        let log = StepLog::new(dir.path());
        let run = uuid::Uuid::new_v4().to_string();
        log.begin(&run);
        let key = format!("sk-ant-api03-{}", "Zz9".repeat(12));
        let typed = |text: &str| Step {
            text: Some(text.into()),
            element: Some(format!("Key {key}")),
            ..Step::new(StepKind::Typed, Some("Notatnik"))
        };
        log.add(&run, 1, 1, &typed(&format!("the key is {key}")), None).unwrap();
        // One that the cut would leave half of.
        log.add(&run, 2, 1, &typed(&format!("{} {key}", "a".repeat(SHOWN_TEXT - 20))), None).unwrap();
        log.add(&run, 3, 1, &Step { may_be_secret: true, ..typed("483920") }, None).unwrap();
        let raw = fs::read_to_string(dir.path().join("control").join(&run).join(STEPS)).unwrap();
        assert_eq!(raw.lines().count(), 3);
        assert!(!raw.contains("Zz9") && !raw.contains("483920"), "{raw}");
        assert!(raw.contains("the key is"), "{raw}");
        assert!(log.read(&run).iter().all(|step| step["text"].as_str().unwrap_or_default().chars().count() <= SHOWN_TEXT + 3));
    }

    #[test]
    fn without_the_setting_nothing_stays_and_nothing_older_writes() {
        let dir = tempfile::tempdir().unwrap();
        let log = StepLog::new(dir.path());
        let (old, new) = (uuid::Uuid::new_v4().to_string(), uuid::Uuid::new_v4().to_string());
        let step = Step::new(StepKind::Looked, Some("Notatnik"));
        log.begin(&old);
        log.add(&old, 1, 1, &step, None).unwrap();
        assert!(!log.set_kept(true) && log.set_kept(false), "only the change says to clear");
        log.begin(&new);
        for run in [&old, &new] {
            log.add(run, 2, 1, &step, None).unwrap();
        }
        assert!(log.read(&new).is_empty());
        // Switched on again before the disk was cleared.
        assert!(!log.set_kept(true));
        log.begin(&new);
        log.add(&new, 1, 1, &step, None).unwrap();
        log.clear();
        assert_eq!((log.read(&old).len(), log.read(&new).len()), (0, 1));
        log.add(&old, 3, 1, &step, None).unwrap();
        assert!(log.read(&old).is_empty(), "the late step of an older control");
        log.set_kept(false);
        log.clear();
        assert!(!dir.path().join("control").exists());
    }

    /// The control that runs now is the one the user looks for.
    #[test]
    fn the_newest_control_loses_its_first_pictures_and_never_its_lines() {
        let dir = tempfile::tempdir().unwrap();
        let log = StepLog::new(dir.path());
        let run = uuid::Uuid::new_v4().to_string();
        log.begin(&run);
        for count in 1..=5 {
            log.add(&run, count, 1, &Step::new(StepKind::Pictured, None), Some(&picture(&[0; 1000]))).unwrap();
        }
        log.prune_to(SystemTime::now(), 2_600);
        let steps = log.read(&run);
        assert_eq!(steps.len(), 5);
        let has_picture: Vec<bool> = steps.iter().map(|step| step["picture"].is_string()).collect();
        assert_eq!(has_picture, [false, false, false, true, true]);
        log.prune_to(SystemTime::now(), 1);
        assert_eq!(log.read(&run).len(), 5);
    }
}
