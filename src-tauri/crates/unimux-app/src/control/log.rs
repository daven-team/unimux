//! What agents in terminal cells did in programs, a file for each control: a cell has no chat that would show it. Kept 7 days and
//! 50 MB at the most, in `<data>/control`; the oldest go first.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use base64::Engine;
use parking_lot::Mutex;
use serde_json::{Value, json};
use unimux_control::{Picture, Step};

const KEPT: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const MOST_BYTES: u64 = 50 * 1024 * 1024;
const STEPS: &str = "steps.jsonl";
/// Steps of one control that are shown, the last ones.
const SHOWN: usize = 200;

pub struct StepLog {
    dir: PathBuf,
    /// Two steps are not written into each other, and a folder without a file yet is not taken for an old one.
    turn: Mutex<()>,
}

impl StepLog {
    pub fn new(data_dir: &Path) -> Self {
        Self { dir: data_dir.join("control"), turn: Mutex::default() }
    }

    /// The folder of a control; `None` for what is no name of one.
    fn folder(&self, run: &str) -> Option<PathBuf> {
        uuid::Uuid::parse_str(run).ok().map(|id| self.dir.join(id.to_string()))
    }

    pub fn add(&self, run: &str, count: u32, at: i64, step: &Step, picture: Option<&Picture>) -> std::io::Result<()> {
        let Some(folder) = self.folder(run) else { return Ok(()) };
        let _turn = self.turn.lock();
        fs::create_dir_all(&folder)?;
        let mut line = json!(step);
        line["at"] = json!(at);
        line["n"] = json!(count);
        let data = picture.and_then(|picture| base64::engine::general_purpose::STANDARD.decode(&picture.data).ok());
        if let Some(data) = data {
            let name = format!("{count}.jpg");
            fs::write(folder.join(&name), data)?;
            line["picture"] = json!(name);
        }
        let mut file = fs::File::options().create(true).append(true).open(folder.join(STEPS))?;
        file.write_all(format!("{line}\n").as_bytes())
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
        let _turn = self.turn.lock();
        let Ok(all) = fs::read_dir(&self.dir) else { return };
        let mut runs: Vec<(SystemTime, u64, PathBuf)> = Vec::new();
        for entry in all.flatten() {
            // Nothing but what we made.
            let is_ours = entry.file_name().to_str().is_some_and(|name| uuid::Uuid::parse_str(name).is_ok());
            if !is_ours || !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                continue;
            }
            let files = fs::read_dir(entry.path()).into_iter().flatten().flatten().filter_map(|file| file.metadata().ok());
            let (at, size) = files.fold((SystemTime::UNIX_EPOCH, 0), |(at, size), file| {
                (file.modified().map_or(at, |other| other.max(at)), size + file.len())
            });
            runs.push((at, size, entry.path()));
        }
        runs.sort_by_key(|run| std::cmp::Reverse(run.0));
        let mut sum = 0;
        for (at, size, path) in runs {
            sum += size;
            if sum > most || now.duration_since(at).is_ok_and(|age| age > KEPT) {
                let _ = fs::remove_dir_all(path);
            }
        }
    }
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
        log.add(&run, 1, 5, &pressed, None).unwrap();
        log.add(&run, 2, 6, &Step::new(StepKind::Pictured, Some("Notatnik")), Some(&picture(b"abc"))).unwrap();
        let steps = log.read(&run);
        assert_eq!(steps[0], json!({ "kind": "pressed", "program": "Notatnik", "element": "Zapisz", "at": 5 }));
        assert_eq!(steps[1]["picture"], "data:image/jpeg;base64,YWJj");
        // Whichever was written first.
        let run = uuid::Uuid::new_v4().to_string();
        for count in [3, 1, 2] {
            log.add(&run, count, 10 - i64::from(count), &pressed, None).unwrap();
        }
        assert_eq!(log.read(&run).iter().map(|step| step["at"].as_i64().unwrap()).collect::<Vec<_>>(), [9, 8, 7]);
        let run = uuid::Uuid::new_v4().to_string();
        log.add(&run, 1, 5, &pressed, None).unwrap();
        // Only the files of a control are read, whatever a line says.
        fs::write(dir.path().join("control").join(&run).join(STEPS), r#"{"kind":"pictured","picture":"../../state.json"}"#)
            .unwrap();
        fs::write(dir.path().join("state.json"), "secret").unwrap();
        assert_eq!(log.read(&run), [json!({ "kind": "pictured" })]);
        for no in ["", "..", "../control", "C:/"] {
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
}
