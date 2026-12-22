//! The session files the fakes write into a scratch config folder, in the places and field shapes the app's readers expect.

use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;

/// The folder name of a project under `projects`: every char that is not ASCII alphanumeric becomes one `-` per UTF-16 unit
/// (a copy of `unimux_agents::sessions::claude_project_dir_name`, so the fakes depend on no app crate).
pub fn claude_project_dir_name(path: &str) -> String {
    path.chars().flat_map(|c| if c.is_ascii_alphanumeric() { vec![c] } else { vec!['-'; c.len_utf16()] }).collect()
}

pub fn claude_transcript_path(config_dir: &Path, cwd: &Path, session: &str) -> PathBuf {
    config_dir.join("projects").join(claude_project_dir_name(&cwd.to_string_lossy())).join(format!("{session}.jsonl"))
}

/// The rollout file of a Codex thread started at `now`, in date folders (UTC).
pub fn codex_rollout_path(codex_home: &Path, thread_id: &str, now: SystemTime) -> PathBuf {
    let stamp = iso_timestamp(now);
    let (date, time) = (&stamp[..10], stamp[11..19].replace(':', "-"));
    let day = date.split('-').fold(codex_home.join("sessions"), |p, part| p.join(part));
    day.join(format!("rollout-{date}T{time}-{thread_id}.jsonl"))
}

/// The rollout file an earlier process wrote for the thread.
pub fn find_codex_rollout(codex_home: &Path, thread_id: &str) -> Option<PathBuf> {
    fn find(dir: &Path, end: &str) -> Option<PathBuf> {
        std::fs::read_dir(dir).ok()?.filter_map(|entry| Some(entry.ok()?.path())).find_map(|path| {
            if path.is_dir() {
                return find(&path, end);
            }
            let name = path.file_name()?.to_str()?;
            (name.starts_with("rollout-") && name.ends_with(end)).then_some(path)
        })
    }
    find(&codex_home.join("sessions"), &format!("-{thread_id}.jsonl"))
}

/// Appends `lines` in one write; creates the parent folders.
pub fn append_jsonl(path: &Path, lines: &[Value]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let text: String = lines.iter().map(|l| format!("{l}\n")).collect();
    OpenOptions::new().create(true).append(true).open(path)?.write_all(text.as_bytes())
}

/// `YYYY-MM-DDTHH:MM:SS.mmmZ`.
pub fn iso_timestamp(time: SystemTime) -> String {
    let since = time.duration_since(UNIX_EPOCH).unwrap_or_default();
    let (days, secs) = (since.as_secs() / 86_400, since.as_secs() % 86_400);
    // Civil date from the day count, with years that start in March (Howard Hinnant's days algorithm).
    let z = days + 719_468;
    let (era, day_of_era) = (z / 146_097, z % 146_097);
    let year_of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted + 2) / 5 + 1;
    let month = if shifted < 10 { shifted + 3 } else { shifted - 9 };
    let year = year_of_era + era * 400 + u64::from(month <= 2);
    let (h, m, s) = (secs / 3600, secs / 60 % 60, secs % 60);
    format!("{year:04}-{month:02}-{day:02}T{h:02}:{m:02}:{s:02}.{:03}Z", since.subsec_millis())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn timestamps_are_utc_dates() {
        let cases = [
            (0, "1970-01-01T00:00:00.000Z"),
            (951_782_399_000, "2000-02-28T23:59:59.000Z"),
            (951_782_400_000, "2000-02-29T00:00:00.000Z"),
            (1_704_067_199_999, "2023-12-31T23:59:59.999Z"),
            (1_797_899_735_551, "2026-12-22T00:35:35.551Z"),
        ];
        for (ms, text) in cases {
            assert_eq!(iso_timestamp(UNIX_EPOCH + Duration::from_millis(ms)), text);
        }
    }

    #[test]
    fn rollouts_lie_in_date_folders() {
        let path = codex_rollout_path(Path::new("h"), "t1", UNIX_EPOCH + Duration::from_millis(1_797_899_735_551));
        let day = Path::new("h").join("sessions").join("2026").join("12").join("22");
        assert_eq!(path, day.join("rollout-2026-12-22T00-35-35-t1.jsonl"));
    }
}
