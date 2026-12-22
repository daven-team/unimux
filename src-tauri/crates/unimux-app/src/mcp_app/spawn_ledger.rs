//! When agents started agents, per project: what the caps per minute and per day count. In memory; the chat service still
//! knows the threads of before a restart (`ChatService::live_counts`), and `agents start` takes the higher count.

use std::collections::HashMap;

use parking_lot::Mutex;
use unimux_chat::policy::{SPAWN_MINUTE_MS, local_midnight_ms};

#[derive(Default)]
pub struct SpawnLedger(Mutex<HashMap<String, Vec<i64>>>);

impl SpawnLedger {
    /// The starts of the last minute and of the local calendar day.
    pub fn counts(&self, project_id: &str, now_ms: i64) -> (u32, u32) {
        let midnight = local_midnight_ms(now_ms);
        let starts = self.0.lock();
        let starts = starts.get(project_id).map(Vec::as_slice).unwrap_or_default();
        let since = |from: i64| u32::try_from(starts.iter().filter(|at| **at >= from).count()).unwrap_or(u32::MAX);
        (since(now_ms - SPAWN_MINUTE_MS + 1), since(midnight))
    }

    pub fn record(&self, project_id: &str, now_ms: i64) {
        // Just after midnight the last minute is still of yesterday.
        let oldest = local_midnight_ms(now_ms).min(now_ms - SPAWN_MINUTE_MS);
        let mut projects = self.0.lock();
        let starts = projects.entry(project_id.to_string()).or_default();
        starts.retain(|at| *at >= oldest);
        starts.push(now_ms);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_the_minute_and_the_day_of_each_project() {
        let ledger = SpawnLedger::default();
        let midnight = local_midnight_ms(1_700_000_000_000);
        ledger.record("p", midnight - 30_000);
        ledger.record("p", midnight + 1_000);
        assert_eq!(ledger.counts("p", midnight + 2_000), (2, 1), "the minute goes on over midnight");
        assert_eq!(ledger.counts("p", midnight + 30_000), (1, 1));
        assert_eq!(ledger.counts("p", midnight + 61_000), (0, 1));
        assert_eq!(ledger.counts("q", midnight + 2_000), (0, 0));
        ledger.record("p", midnight + 120_000);
        assert_eq!(ledger.counts("p", midnight + 120_000), (1, 2));
        // The next day; at most 25 hours on when the clocks change.
        assert_eq!(ledger.counts("p", midnight + 26 * 3_600_000), (0, 0));
    }
}
