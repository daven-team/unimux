//! The records of a day added up, one value per combination of the five names a report groups and filters by. `Ledger` keeps
//! the days it has read in memory, so a report adds up a few hundred values instead of reading every record again.
//!
//! Nothing of this is in the file. Whatever writes `records` forgets the days it touched after its commit; a day is read and
//! kept under one lock, so a value from before a write can never be kept after it.

use rusqlite::Connection;

/// The records of one day with the same provider, model, project, agent and account. Costs and tokens as `report` defines them.
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct DaySum {
    pub provider: String,
    pub model: String,
    pub project_id: Option<String>,
    pub agent_id: Option<String>,
    pub account_key: Option<String>,
    /// `None` when no record has a cost.
    pub usd: Option<f64>,
    /// Processed tokens: all but the cached reads.
    pub tokens: u64,
    pub cached: u64,
    pub input_all: u64,
    /// Records with a reported cost, and those with only an estimated one.
    pub reported: u64,
    pub estimated: u64,
    /// Records with neither, and their processed tokens.
    pub unpriced: u64,
    pub unpriced_tokens: u64,
}

/// The names of the record a row holds.
#[derive(Clone, Copy)]
struct Names<'a> {
    provider: &'a str,
    model: &'a str,
    project_id: Option<&'a str>,
    agent_id: Option<&'a str>,
    account_key: Option<&'a str>,
}

impl Names<'_> {
    fn are_of(&self, sum: &DaySum) -> bool {
        sum.model == self.model
            && sum.project_id.as_deref() == self.project_id
            && sum.agent_id.as_deref() == self.agent_id
            && sum.account_key.as_deref() == self.account_key
            && sum.provider == self.provider
    }

    fn start(&self) -> DaySum {
        DaySum {
            provider: self.provider.to_string(),
            model: self.model.to_string(),
            project_id: self.project_id.map(str::to_string),
            agent_id: self.agent_id.map(str::to_string),
            account_key: self.account_key.map(str::to_string),
            ..DaySum::default()
        }
    }
}

/// Reads and adds up the records of `day`.
pub(crate) fn read_day(conn: &Connection, day: &str) -> rusqlite::Result<Vec<DaySum>> {
    let mut stmt = conn.prepare(
        "SELECT provider, model, project_id, agent_id, account_key, reported_cost_usd, est_cost_usd,
            input_uncached, input_cached, cache_write_5m, cache_write_1h, output, reasoning
         FROM records WHERE day = ?1",
    )?;
    let mut rows = stmt.query([day])?;
    let mut sums: Vec<DaySum> = Vec::new();
    let mut last = 0;
    while let Some(row) = rows.next()? {
        let text = |i: usize| -> rusqlite::Result<Option<&str>> { Ok(row.get_ref(i)?.as_str_or_null()?) };
        let names = Names {
            provider: row.get_ref(0)?.as_str()?,
            model: row.get_ref(1)?.as_str()?,
            project_id: text(2)?,
            agent_id: text(3)?,
            account_key: text(4)?,
        };
        // A conversation writes many records in a row with the same names, and a day has few combinations.
        if !sums.get(last).is_some_and(|s| names.are_of(s)) {
            last = sums.iter().position(|s| names.are_of(s)).unwrap_or_else(|| {
                sums.push(names.start());
                sums.len() - 1
            });
        }
        let sum = &mut sums[last];
        let n = |i: usize| -> rusqlite::Result<u64> { Ok(row.get::<_, Option<i64>>(i)?.unwrap_or(0).max(0) as u64) };
        let (reported, estimated): (Option<f64>, Option<f64>) = (row.get(5)?, row.get(6)?);
        let cached = n(8)?;
        let written = n(7)?.saturating_add(n(9)?).saturating_add(n(10)?);
        let tokens = written.saturating_add(n(11)?).saturating_add(n(12)?);
        sum.tokens = sum.tokens.saturating_add(tokens);
        sum.cached = sum.cached.saturating_add(cached);
        sum.input_all = sum.input_all.saturating_add(cached).saturating_add(written);
        match reported.or(estimated) {
            Some(usd) => {
                sum.usd = Some(sum.usd.unwrap_or(0.0) + usd);
                *if reported.is_some() { &mut sum.reported } else { &mut sum.estimated } += 1;
            }
            None => {
                sum.unpriced += 1;
                sum.unpriced_tokens = sum.unpriced_tokens.saturating_add(tokens);
            }
        }
    }
    Ok(sums)
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};
    use std::sync::atomic::Ordering;
    use std::time::{Duration, Instant};

    use unimux_core::usage::{ObservationSource, TokenCounts, UsageObservation};

    use crate::days;
    use crate::ledger::Ledger;
    use crate::pricing::PriceTable;
    use crate::report::{ReportQuery, UsageReport};

    const TODAY: &str = "2026-12-21";

    fn q(days: u32) -> ReportQuery {
        ReportQuery { days, ..ReportQuery::default() }
    }

    /// 7, 30 and 90 days, each without a filter and with one of every kind.
    fn questions() -> Vec<ReportQuery> {
        [7, 30, 90]
            .into_iter()
            .flat_map(|days| {
                [
                    q(days),
                    ReportQuery { providers: Some(vec!["codex".into()]), ..q(days) },
                    ReportQuery { project_id: Some("p1".into()), ..q(days) },
                    ReportQuery { agent_ref: Some("a1".into()), ..q(days) },
                ]
            })
            .collect()
    }

    fn reports(l: &Ledger) -> Vec<UsageReport> {
        questions().iter().map(|q| l.report(q, TODAY).unwrap()).collect()
    }

    /// What a ledger that knows no day yet says of the same file.
    fn from_the_file(path: &Path) -> Vec<UsageReport> {
        reports(&Ledger::open(path).unwrap())
    }

    fn ledger() -> (tempfile::TempDir, PathBuf, Ledger) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ledger.sqlite");
        let l = Ledger::open(&path).unwrap();
        (dir, path, l)
    }

    fn at(day: &str, hour: i64) -> i64 {
        days::parse_day(day).unwrap() * 86_400_000 + hour * 3_600_000
    }

    fn obs(key: &str, day: &str, output: u64) -> UsageObservation {
        UsageObservation {
            occurred_at_ms: at(day, 23),
            provider: "claude".into(),
            model: "claude-opus-5-5".into(),
            project_id: None,
            cwd: None,
            session_id: Some("s1".into()),
            thread_id: None,
            cell_id: None,
            agent_id: None,
            account_key: None,
            source: ObservationSource::ClaudeTranscript,
            dedupe_key: key.into(),
            tokens: TokenCounts {
                input_uncached: Some(100),
                input_cached: Some(1000),
                output: Some(output),
                ..TokenCounts::default()
            },
            reported_cost_usd: None,
            long_context: false,
            request_input_tokens: Some(1100),
        }
    }

    /// `count` made-up records over the 90 days before `TODAY`, written with plain SQL: conversations of 300 records each on
    /// one day, in no order of the days, as a pass over the transcripts leaves them.
    fn fill(path: &Path, count: u32) {
        let conn = rusqlite::Connection::open(path).unwrap();
        conn.execute(
            "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i + 1 < ?1),
                c AS (SELECT i, i / 300 AS talk, (i / 300 * 37) % 90 AS back FROM n)
             INSERT INTO records (record_id, occurred_at, day, provider, model, project_id, cwd_hash, session_id, thread_id,
                agent_id, account_key, source, input_uncached, input_cached, cache_write_5m, cache_write_1h, output, reasoning,
                reported_cost_usd, est_cost_usd, rate_basis_id)
             SELECT printf('%08x%056d', (i * 2654435761) & 4294967295, i), ?2 - back * 86400000 + i % 300,
                date(?2 / 1000 - back * 86400, 'unixepoch'), CASE WHEN talk % 4 = 0 THEN 'codex' ELSE 'claude' END,
                CASE WHEN talk % 4 = 0 THEN 'gpt-6.2-sol' WHEN i % 50 = 0 THEN 'mystery' ELSE 'claude-opus-5-' || (talk % 3) END,
                CASE WHEN talk % 5 = 0 THEN NULL ELSE 'p' || (talk % 5) END, printf('%016x', talk),
                printf('%08x-0000-4000-8000-%012x', talk, talk), CASE WHEN talk % 3 = 0 THEN 't' || talk END,
                CASE WHEN talk % 3 = 0 THEN 'a' || (talk % 2) END, CASE WHEN talk % 3 = 0 THEN 'acct-' || (talk % 2) END,
                'claudeTranscript', i % 7, i % 90000, i % 3000, CASE WHEN i % 9 = 0 THEN 5 END, i % 700, NULL,
                CASE WHEN talk % 7 = 0 THEN 0.25 END,
                CASE WHEN i % 50 = 0 AND talk % 4 > 0 THEN NULL ELSE (i % 1000) / 1024.0 END, printf('%064x', talk % 6)
             FROM c",
            rusqlite::params![count, at(TODAY, 12)],
        )
        .unwrap();
    }

    fn days_read(l: &Ledger) -> u64 {
        l.days_read.load(Ordering::SeqCst)
    }

    #[test]
    fn the_sums_are_those_of_the_records() {
        let (_dir, path, l) = ledger();
        fill(&path, 30_000);
        let conn = rusqlite::Connection::open(&path).unwrap();
        for (days, project) in [(7, None), (30, None), (90, None), (90, Some("p1"))] {
            let from = days::add_days(TODAY, 1 - i64::from(days));
            let sql = "SELECT SUM(COALESCE(reported_cost_usd, est_cost_usd)),
                    SUM(COALESCE(input_uncached, 0) + COALESCE(cache_write_5m, 0) + COALESCE(cache_write_1h, 0) + COALESCE(output, 0)),
                    SUM(input_cached), SUM(input_uncached + cache_write_5m + COALESCE(cache_write_1h, 0)),
                    SUM(CASE WHEN COALESCE(reported_cost_usd, est_cost_usd) IS NULL
                        THEN COALESCE(input_uncached, 0) + COALESCE(cache_write_5m, 0) + COALESCE(cache_write_1h, 0) + COALESCE(output, 0)
                        ELSE 0 END), COUNT(DISTINCT day)
                 FROM records WHERE day >= ?1 AND day <= ?2 AND (?3 IS NULL OR project_id = ?3)";
            let (usd, tokens, cached, fresh, unpriced, with_data): (f64, i64, i64, i64, i64, u32) = conn
                .query_row(sql, rusqlite::params![from, TODAY, project], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
                })
                .unwrap();
            let r = l.report(&ReportQuery { project_id: project.map(str::to_string), ..q(days) }, TODAY).unwrap();
            assert!((r.totals.api_usd.unwrap() - usd).abs() < 1e-6, "{days}");
            assert_eq!(r.totals.tokens, tokens as u64);
            assert_eq!(r.totals.cache_hit_rate, Some(cached as f64 / (cached + fresh) as f64));
            assert_eq!(r.unpriced.iter().map(|u| u.tokens).sum::<u64>(), unpriced as u64);
            assert_eq!(r.series.iter().flat_map(|d| d.by_provider.values()).map(|p| p.tokens).sum::<u64>(), tokens as u64);
            for rows in [&r.by_model, &r.by_provider, &r.by_project] {
                assert_eq!(rows.iter().map(|b| b.tokens).sum::<u64>(), tokens as u64);
            }
            if project.is_none() {
                assert_eq!(l.days_with_data(&from, TODAY, None), with_data);
            }
        }
    }

    #[test]
    fn a_report_follows_every_kind_of_write() {
        let (_dir, path, l) = ledger();
        let prices = PriceTable::embedded();
        let nothing = PriceTable::from_json(r#"{"version":1,"currency":"USD","entries":[]}"#).unwrap();
        let mut last = reports(&l);
        let mut check = |what: &str| {
            let now = reports(&l);
            assert_eq!(now, from_the_file(&path), "{what}");
            assert_ne!(now, last, "{what}");
            last = now;
        };
        let other = UsageObservation { provider: "codex".into(), model: "gpt-6.2-sol".into(), ..obs("o", "2026-11-30", 7) };
        l.insert(&[obs("k", "2026-12-20", 1), obs("old", "2026-10-01", 5), other], prices).unwrap();
        check("new records");
        l.insert(&[obs("k", "2026-12-20", 900)], prices).unwrap();
        check("the final count of a call");
        l.insert(&[UsageObservation { agent_id: Some("a1".into()), ..obs("k", "2026-12-20", 1) }], prices).unwrap();
        check("an agent filled in");
        l.insert(&[UsageObservation { project_id: Some("p1".into()), ..obs("old", "2026-10-01", 5) }], prices).unwrap();
        check("a project filled in");
        // The record stays in the day of its first line.
        l.insert(&[UsageObservation { occurred_at_ms: at("2026-12-21", 0), ..obs("k", "2026-12-21", 5000) }], prices).unwrap();
        check("a call that ended past midnight");
        l.insert(&[UsageObservation { model: "claude-opus-5-6".into(), ..obs("late", "2026-12-02", 50) }], &nothing).unwrap();
        check("a record without a price");
        assert_eq!(l.price_unpriced(prices).unwrap(), 1);
        check("a price that came later");
        l.reset().unwrap();
        check("a reset");
    }

    #[test]
    fn a_day_is_read_once_until_a_record_of_it_changes() {
        let (_dir, path, l) = ledger();
        fill(&path, 3000);
        l.report(&q(90), TODAY).unwrap();
        assert_eq!(days_read(&l), 90);
        reports(&l);
        assert_eq!(days_read(&l), 90);
        l.insert(&[obs("k", "2026-12-20", 1), obs("before", "2026-01-01", 1)], PriceTable::embedded()).unwrap();
        reports(&l);
        assert_eq!(days_read(&l), 91);
        // A new day begins: only that one is read, and the one that no period has any more is dropped.
        l.report(&q(90), "2026-12-22").unwrap();
        assert_eq!(days_read(&l), 92);
        l.report(&q(90), TODAY).unwrap();
        assert_eq!(days_read(&l), 93);
    }

    #[test]
    fn records_written_beside_reports_are_all_in_the_last_one() {
        let (_dir, path, l) = ledger();
        fill(&path, 3000);
        std::thread::scope(|scope| {
            let writer = scope.spawn(|| {
                for i in 0..150 {
                    let day = days::add_days(TODAY, -(i % 90));
                    let batch = [obs(&format!("n{i}"), &day, 5), obs(&format!("n{}", i / 2), &day, 9)];
                    l.insert(&batch, PriceTable::embedded()).unwrap();
                }
            });
            while !writer.is_finished() {
                reports(&l);
            }
        });
        assert_eq!(reports(&l), from_the_file(&path));
    }

    #[test]
    fn ledgers_of_earlier_and_newer_versions_open_and_say_the_same() {
        let (_dir, path, l) = ledger();
        fill(&path, 3000);
        let before = reports(&l);
        drop(l);
        // An earlier test build of 1.3.0 also kept the team roles of the cells.
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE cell_roles (cell_id TEXT PRIMARY KEY, team_role TEXT); INSERT INTO cell_roles VALUES ('c1', 'worker');",
        )
        .unwrap();
        let l = Ledger::open(&path).unwrap();
        assert_eq!((reports(&l), l.count("cell_roles"), l.pragma("user_version")), (before.clone(), 1, "1".to_string()));
        drop(l);
        conn.execute_batch("PRAGMA user_version = 2;").unwrap();
        drop(conn);
        let l = Ledger::open(&path).unwrap();
        assert!(l.read_only());
        assert_eq!(reports(&l), before);
    }

    /// By hand: `cargo test -p unimux-usage --release -- --ignored --nocapture a_large_ledger`.
    #[test]
    #[ignore = "a measure of a large ledger, for a release build"]
    fn a_large_ledger_answers_at_once() {
        let (_dir, path, l) = ledger();
        fill(&path, 250_000);
        drop(l);
        println!("file: {} MB", std::fs::metadata(&path).unwrap().len() / 1_000_000);
        let timed = |l: &Ledger, days: u32| {
            let start = Instant::now();
            l.report(&q(days), TODAY).unwrap();
            start.elapsed()
        };
        let l = Ledger::open(&path).unwrap();
        println!("the first 30 days: {:?}", timed(&l, 30));
        println!("then the first 90 days: {:?}", timed(&l, 90));
        for days in [7, 30, 90, 7, 30, 90] {
            let took = timed(&l, days);
            println!("{days} days again: {took:?}");
            assert!(took < Duration::from_millis(300));
        }
        let start = Instant::now();
        l.insert(&[obs("today", TODAY, 5)], PriceTable::embedded()).unwrap();
        println!("one record written: {:?}, 90 days after it: {:?}", start.elapsed(), timed(&l, 90));
        println!("all 90 days in a ledger just opened: {:?}", timed(&Ledger::open(&path).unwrap(), 90));

        // Beside a pass over the history: files of 300 records, each on another day.
        let l = Ledger::open(&path).unwrap();
        l.report(&q(90), TODAY).unwrap();
        std::thread::scope(|scope| {
            let writer = scope.spawn(|| {
                let start = Instant::now();
                let mut longest = Duration::ZERO;
                for file in 0..60 {
                    let day = days::add_days(TODAY, -((file * 37) % 90));
                    let batch: Vec<_> = (0..300).map(|i| obs(&format!("{file}-{i}"), &day, 5)).collect();
                    let one = Instant::now();
                    assert!(batch.iter().all(|o| !l.is_live_at("s1", o.occurred_at_ms)));
                    l.insert(&batch, PriceTable::embedded()).unwrap();
                    longest = longest.max(one.elapsed());
                }
                (start.elapsed(), longest)
            });
            let mut took = Vec::new();
            while !writer.is_finished() {
                took.push(timed(&l, 90));
            }
            took.sort();
            let (all, longest) = writer.join().unwrap();
            println!(
                "beside a pass of 60 files ({all:?}, the longest file {longest:?}): {} reports, the middle one {:?}, the longest {:?}",
                took.len(),
                took[took.len() / 2],
                took[took.len() - 1]
            );
        });
    }
}
