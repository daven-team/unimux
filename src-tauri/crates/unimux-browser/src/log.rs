//! What an agent did, for the user: every step without what looks like a secret, an address without its query and fragment. In
//! [`crate::storage::Folders::log`], for [`crate::limits::LOG_DAYS`] days and [`crate::limits::LOG_BYTES`] at the most.

use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use base64::prelude::BASE64_STANDARD as BASE64;
use parking_lot::Mutex;
use serde_json::{Value, json};
use unimux_chat::typed::shown;
use url::Url;

use crate::limits::{LOG_BYTES, LOG_DAYS};
use crate::step::Step;
use crate::storage::Folders;

const STEPS: &str = "steps.jsonl";
/// Steps of one chat that are shown, the last ones.
const SHOWN: usize = 200;

/// One step on its way to the log.
#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    /// Milliseconds since 1970.
    pub at: i64,
    pub step: Step,
    pub url: String,
    /// In the words the agent got.
    pub failure: Option<String>,
    pub jpeg: Option<Vec<u8>>,
}

pub struct Log {
    folders: Folders,
    /// The number of the last step of each chat, once it is known. One lock for the files too.
    last: Mutex<HashMap<String, u64>>,
}

/// An address without what may be a secret in it; nothing for a page without one.
pub fn plain_address(url: &str) -> Option<String> {
    let mut url = Url::parse(url).ok().filter(|url| matches!(url.scheme(), "http" | "https"))?;
    url.set_query(None);
    url.set_fragment(None);
    _ = url.set_username("");
    _ = url.set_password(None);
    Some(shown(url.as_str()))
}

fn number_of(line: &str) -> Option<u64> {
    serde_json::from_str::<Value>(line).ok()?["n"].as_u64()
}

impl Log {
    pub fn new(folders: Folders) -> Self {
        Self { folders, last: Mutex::default() }
    }

    pub fn add(&self, thread: &str, entry: &Entry) -> std::io::Result<()> {
        let Some(folder) = self.folders.log(thread) else { return Ok(()) };
        let mut last = self.last.lock();
        let number = last.entry(thread.to_string()).or_insert_with(|| {
            let text = fs::read_to_string(folder.join(STEPS)).unwrap_or_default();
            text.lines().filter_map(number_of).max().unwrap_or(0)
        });
        *number += 1;
        let number = *number;
        fs::create_dir_all(&folder)?;
        let Entry { at, step, url, failure, jpeg } = entry;
        let mut line =
            json!(Step { element: step.element.as_deref().map(shown), text: step.text.as_deref().map(shown), ..step.clone() });
        line["at"] = json!(at);
        line["n"] = json!(number);
        if let Some(url) = plain_address(url) {
            line["url"] = json!(url);
        }
        if let Some(failure) = failure {
            line["failure"] = json!(shown(failure));
        }
        if let Some(jpeg) = jpeg {
            let name = format!("{number}.jpg");
            fs::write(folder.join(&name), jpeg)?;
            line["picture"] = json!(name);
        }
        let mut file = fs::File::options().create(true).append(true).open(folder.join(STEPS))?;
        file.write_all(format!("{line}\n").as_bytes())?;
        fit(&folder, LOG_BYTES);
        Ok(())
    }

    /// The last steps of a chat with their pictures in them, the oldest first (`LoggedBrowserStep` in src/shared/browser.ts).
    pub fn read(&self, thread: &str) -> Vec<Value> {
        let Some(folder) = self.folders.log(thread) else { return vec![] };
        let _alone = self.last.lock();
        let text = fs::read_to_string(folder.join(STEPS)).unwrap_or_default();
        let mut steps: Vec<Value> =
            text.lines().filter_map(|line| serde_json::from_str(line).ok()).filter(Value::is_object).collect();
        steps.drain(..steps.len().saturating_sub(SHOWN));
        for step in &mut steps {
            let picture = step["picture"].as_str().filter(|name| picture_number(name).is_some());
            let data = picture.and_then(|name| fs::read(folder.join(name)).ok());
            let Some(step) = step.as_object_mut() else { continue };
            step.shift_remove("n");
            step.shift_remove("picture");
            if let Some(data) = data {
                step.insert("picture".into(), json!(format!("data:image/jpeg;base64,{}", BASE64.encode(data))));
            }
        }
        steps
    }

    /// The chat is gone.
    pub fn forget(&self, thread: &str) {
        let mut last = self.last.lock();
        last.remove(thread);
        if let Some(folder) = self.folders.log(thread) {
            _ = fs::remove_dir_all(folder);
        }
    }

    pub fn clear(&self) {
        let mut last = self.last.lock();
        last.clear();
        _ = fs::remove_dir_all(self.folders.logs());
    }

    pub fn prune(&self, now: SystemTime) {
        self.prune_to(now, LOG_BYTES);
    }

    /// Steps older than a week go, and while there is too much the chats that rest the longest. The newest one loses pictures only.
    fn prune_to(&self, now: SystemTime, most: u64) {
        let _alone = self.last.lock();
        let kept = Duration::from_secs(LOG_DAYS * 24 * 60 * 60);
        let oldest =
            now.checked_sub(kept).and_then(|at| at.duration_since(UNIX_EPOCH).ok()).map_or(0, |at| at.as_millis() as i64);
        let mut chats: Vec<(i64, PathBuf)> = Vec::new();
        for entry in fs::read_dir(self.folders.logs()).into_iter().flatten().flatten() {
            let is_ours = entry.file_name().to_str().is_some_and(|name| self.folders.log(name).is_some());
            if is_ours && entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                match without_old(&entry.path(), oldest) {
                    Some(last) => chats.push((last, entry.path())),
                    None => _ = fs::remove_dir_all(entry.path()),
                }
            }
        }
        chats.sort_by_key(|chat| std::cmp::Reverse(chat.0));
        let mut sum = 0;
        for (nth, (_, path)) in chats.into_iter().enumerate() {
            sum += if nth == 0 { fit(&path, most) } else { size_of(&path) };
            if nth > 0 && sum > most {
                _ = fs::remove_dir_all(path);
            }
        }
    }
}

/// Takes out what is older than `oldest`. When the last step was; `None`: nothing is left.
fn without_old(folder: &Path, oldest: i64) -> Option<i64> {
    let file = folder.join(STEPS);
    let text = fs::read_to_string(&file).ok()?;
    let at = |line: &str| serde_json::from_str::<Value>(line).ok()?["at"].as_i64();
    let (new, old): (Vec<&str>, Vec<&str>) = text.lines().partition(|line| at(line).is_some_and(|at| at >= oldest));
    let last = new.iter().filter_map(|line| at(line)).max()?;
    if !old.is_empty() {
        let text: String = new.iter().map(|line| format!("{line}\n")).collect();
        fs::write(&file, text).ok()?;
        for number in old.iter().filter_map(|line| number_of(line)) {
            _ = fs::remove_file(folder.join(format!("{number}.jpg")));
        }
    }
    Some(last)
}

fn size_of(folder: &Path) -> u64 {
    fs::read_dir(folder).into_iter().flatten().flatten().filter_map(|file| file.metadata().ok()).map(|file| file.len()).sum()
}

/// Takes pictures out, the first ones first, while it is larger than `most`. What it has then.
fn fit(folder: &Path, most: u64) -> u64 {
    let mut size = size_of(folder);
    if size <= most {
        return size;
    }
    let files = fs::read_dir(folder).into_iter().flatten().flatten();
    let mut pictures: Vec<(u64, u64, PathBuf)> = files
        .filter_map(|file| Some((picture_number(file.file_name().to_str()?)?, file.metadata().ok()?.len(), file.path())))
        .collect();
    pictures.sort_unstable();
    for (_, length, path) in pictures {
        if size <= most {
            break;
        }
        if fs::remove_file(path).is_ok() {
            size -= length;
        }
    }
    size
}

/// Nothing but the name of a picture of ours, whatever a line says.
fn picture_number(name: &str) -> Option<u64> {
    name.strip_suffix(".jpg").filter(|number| number.bytes().all(|b| b.is_ascii_digit()))?.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::step::StepKind;

    const DAY: i64 = 24 * 60 * 60 * 1000;

    fn entry(at: i64, url: &str) -> Entry {
        let step = Step { site: Some("shop.test".into()), element: Some("Search".into()), ..Step::new(StepKind::Typed) };
        Entry { at, step, url: url.into(), failure: None, jpeg: None }
    }

    fn log() -> (tempfile::TempDir, Folders, Log) {
        let dir = tempfile::tempdir().unwrap();
        let folders = Folders::of(dir.path());
        (dir, folders.clone(), Log::new(folders))
    }

    #[test]
    fn the_steps_come_back_with_their_pictures_and_without_secrets() {
        let (_dir, folders, log) = log();
        assert!(log.read("a").is_empty());
        let key = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
        let mut typed = entry(5, "https://me:pw@shop.test/find?q=token#frag");
        typed.step.text = Some(format!("my key is {key}"));
        typed.failure = Some("The user refused.".into());
        log.add("a", &typed).unwrap();
        log.add("a", &Entry { jpeg: Some(b"abc".to_vec()), ..entry(6, "about:blank") }).unwrap();
        // Of another start of unimux, the numbers go on.
        let log = Log::new(folders.clone());
        log.add("a", &Entry { jpeg: Some(b"def".to_vec()), ..entry(7, "http://localhost:3000/a") }).unwrap();
        let steps = log.read("a");
        assert_eq!(steps[0]["url"], "https://shop.test/find");
        assert_eq!(steps[0]["failure"], "The user refused.");
        assert_eq!((&steps[0]["kind"], &steps[0]["site"], &steps[0]["at"]), (&json!("typed"), &json!("shop.test"), &json!(5)));
        assert_eq!(steps[1]["picture"], "data:image/jpeg;base64,YWJj");
        assert_eq!(steps[1].get("url"), None);
        assert_eq!(steps[2]["picture"], "data:image/jpeg;base64,ZGVm");
        let file = fs::read_to_string(folders.log("a").unwrap().join(STEPS)).unwrap();
        for secret in [key, "token", "pw@", "frag"] {
            assert!(!file.contains(secret), "{secret}");
        }
        assert!(log.read("b").is_empty());
        log.forget("a");
        assert!(log.read("a").is_empty() && !folders.log("a").unwrap().exists());
    }

    #[test]
    fn a_line_leads_to_no_other_file_and_a_chat_to_no_other_folder() {
        let (dir, folders, log) = log();
        log.add("a", &entry(5, "")).unwrap();
        fs::write(dir.path().join("state.json"), "secret").unwrap();
        fs::write(folders.log("a").unwrap().join(STEPS), "{\"kind\":\"pictured\",\"picture\":\"../../../state.json\"}\n1\n{")
            .unwrap();
        assert_eq!(log.read("a"), [json!({ "kind": "pictured" })]);
        for no in ["", "..", "../a", "a/b"] {
            log.add(no, &entry(1, "")).unwrap();
            assert!(log.read(no).is_empty(), "{no}");
        }
        assert_eq!(fs::read_dir(folders.logs()).unwrap().count(), 1);
    }

    #[test]
    fn a_week_and_a_size_are_the_most() {
        let (_dir, folders, log) = log();
        let now = SystemTime::now();
        let at = |days: i64| now.duration_since(UNIX_EPOCH).unwrap().as_millis() as i64 - days * DAY;
        let with = |at, size| Entry { jpeg: Some(vec![0; size]), ..entry(at, "") };
        // A chat that lives longer than a week keeps its last week.
        log.add("long", &with(at(9), 10)).unwrap();
        log.add("long", &with(at(1), 2_000)).unwrap();
        log.add("old", &with(at(8), 10)).unwrap();
        log.prune(now);
        assert_eq!(log.read("long").len(), 1);
        assert!(log.read("long")[0]["picture"].is_string());
        assert_eq!(fs::read_dir(folders.log("long").unwrap()).unwrap().count(), 2);
        assert!(!folders.log("old").unwrap().exists());

        log.add("new", &with(at(0), 3_000)).unwrap();
        log.add("new", &with(at(0), 3_000)).unwrap();
        log.prune_to(now, 4_000);
        assert!(!folders.log("long").unwrap().exists());
        let steps = log.read("new");
        assert_eq!((steps.len(), steps[0].get("picture"), steps[1].get("picture").is_some()), (2, None, true));
        log.clear();
        assert!(!folders.logs().exists());
    }
}
