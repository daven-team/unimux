//! When a routine is due. Wall-clock schedules are computed in the routine's time zone: a time that a clock change skips runs
//! as much later as the clock jumped (02:30 at 03:30), a time that comes twice runs only the first time.

use crate::cron::CronExpr;
use crate::model::{LOCAL_ZONE, Routine, RoutineTarget, Schedule};
use jiff::civil::{self, Date};
use jiff::{Timestamp, tz::TimeZone};
use unimux_core::utf16::js_trim;

// Polish keys of `src/shared/orchestrationMessages.ts`.
const NO_NAME: &str = "Nazwa jest wymagana.";
const NO_PROMPT: &str = "Polecenie jest wymagane.";
const BAD_INTERVAL: &str = "Interwał musi mieć od 10 minut do 7 dni.";
const BAD_CRON: &str = "Niepoprawne wyrażenie cron.";
const BAD_TIME: &str = "Niepoprawna godzina (GG:MM).";
const BAD_DAY: &str = "Niepoprawny dzień.";
const BAD_ZONE: &str = "Nieznana strefa czasowa.";
const BAD_RUNS_PER_DAY: &str = "Limit uruchomień na dzień: od 1 do 96.";

const MINUTE_MS: i64 = 60_000;
/// The longest search for the next day that matches: 29 February can be eight years away (2096 to 2104).
const MAX_IDLE_DAYS: u32 = 9 * 366;

/// The first due time strictly after `after_ms`; `None` for a routine that is disabled, broken or a past `once`.
pub fn next_due(routine: &Routine, after_ms: i64) -> Option<i64> {
    due_between(routine, after_ms, i64::MAX, 1).first().copied()
}

/// The first `max` due times after `from_ms`, up to and including `to_ms`.
pub fn due_between(routine: &Routine, from_ms: i64, to_ms: i64, max: usize) -> Vec<i64> {
    if !routine.enabled || max == 0 || to_ms <= from_ms {
        return Vec::new();
    }
    match rule(&routine.schedule) {
        Ok(Rule::Never) => Vec::new(),
        Ok(Rule::Once(at)) => Some(at).filter(|at| (from_ms + 1..=to_ms).contains(at)).into_iter().collect(),
        Ok(Rule::Every { step, anchor }) => {
            let steps = if from_ms < anchor { 0 } else { (i128::from(from_ms) - i128::from(anchor)) / i128::from(step) + 1 };
            let first = i64::try_from(i128::from(anchor) + steps * i128::from(step)).ok();
            std::iter::successors(first, |at| at.checked_add(step)).take_while(|at| *at <= to_ms).take(max).collect()
        }
        Ok(Rule::Wall { days, times }) => {
            zone(&routine.timezone).map(|zone| wall_times(&days, &times, &zone, from_ms, to_ms, max)).unwrap_or_default()
        }
        Err(_) => Vec::new(),
    }
}

/// The last due time after `from_ms`, up to and including `to_ms`.
pub(crate) fn last_due(routine: &Routine, from_ms: i64, to_ms: i64) -> Option<i64> {
    // The end of the range first: a year of a schedule that is due every minute is long.
    let starts = [MINUTE_MS * 60, MINUTE_MS * 60 * 24, MINUTE_MS * 60 * 24 * 32].map(|span| to_ms.saturating_sub(span));
    let starts = starts.into_iter().filter(|start| *start > from_ms).chain([from_ms]);
    starts.filter_map(|start| due_between(routine, start, to_ms, usize::MAX).last().copied()).next()
}

/// The date of a time in the routine's zone, like "2027-01-04".
pub(crate) fn local_day(routine: &Routine, at_ms: i64) -> String {
    day_in(&routine.timezone, at_ms).to_string()
}

/// The date of a time in the time zone of a routine.
pub(crate) fn day_in(timezone: &str, at_ms: i64) -> Date {
    let zone = zone(timezone).unwrap_or(TimeZone::UTC);
    zone.to_datetime(Timestamp::from_millisecond(at_ms).unwrap_or_default()).date()
}

/// The time that a clock in the time zone of a routine shows as `text` ("2027-01-04T09:00"). `None` for anything else, also
/// for a time with an offset, which would not count, and a date without a time.
pub fn time_at(timezone: &str, text: &str) -> Option<i64> {
    let text = js_trim(text);
    let at = ["%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M"].iter().find_map(|form| civil::DateTime::strptime(form, text).ok())?;
    Some(zone(timezone)?.to_timestamp(at).ok()?.as_millisecond())
}

/// What a clock in the time zone of a routine shows at a time, as [`time_at`] reads it.
pub fn clock_text(timezone: &str, at_ms: i64) -> String {
    let zone = zone(timezone).unwrap_or(TimeZone::UTC);
    let at = zone.to_datetime(Timestamp::from_millisecond(at_ms).unwrap_or_default());
    format!("{}T{:02}:{:02}", at.date(), at.hour(), at.minute())
}

/// `Err` is a Polish message key.
pub fn validate(routine: &Routine) -> Result<(), String> {
    let check = |ok: bool, key: &'static str| if ok { Ok(()) } else { Err(key) };
    check(!js_trim(&routine.name).is_empty(), NO_NAME)?;
    let is_workflow = matches!(routine.target, RoutineTarget::Workflow { .. });
    check(is_workflow || !js_trim(&routine.prompt).is_empty(), NO_PROMPT)?;
    rule(&routine.schedule)?;
    check(zone(&routine.timezone).is_some(), BAD_ZONE)?;
    check((1..=96).contains(&routine.max_runs_per_day), BAD_RUNS_PER_DAY)?;
    Ok(())
}

/// A checked schedule.
enum Rule {
    /// Not by the clock.
    Never,
    Once(i64),
    Every {
        step: i64,
        anchor: i64,
    },
    Wall {
        days: Days,
        times: Vec<civil::Time>,
    },
}

enum Days {
    All,
    Weekdays,
    Weekly(u8),
    Monthly(u8),
    Cron(CronExpr),
}

impl Days {
    fn has(&self, date: Date) -> bool {
        let [day, month, weekday] = [date.day(), date.month(), date.weekday().to_sunday_zero_offset()].map(i8::unsigned_abs);
        match self {
            Days::All => true,
            Days::Weekdays => (1..=5).contains(&weekday),
            Days::Weekly(wanted) => weekday == *wanted,
            Days::Monthly(wanted) => day == (*wanted).min(date.days_in_month().unsigned_abs()),
            Days::Cron(cron) => cron.matches_day(day, month, weekday),
        }
    }
}

fn rule(schedule: &Schedule) -> Result<Rule, &'static str> {
    let wall = |days: Days, time: &str| Ok(Rule::Wall { days, times: vec![parse_time(time).ok_or(BAD_TIME)?] });
    match schedule {
        Schedule::Hourly { minute } => {
            let times: Vec<_> = (0..24).filter_map(|hour| clock(hour, *minute)).collect();
            if times.is_empty() { Err(BAD_TIME) } else { Ok(Rule::Wall { days: Days::All, times }) }
        }
        Schedule::Daily { time } => wall(Days::All, time),
        Schedule::Weekdays { time } => wall(Days::Weekdays, time),
        Schedule::Weekly { day, time } if *day <= 6 => wall(Days::Weekly(*day), time),
        Schedule::Monthly { day, time } if (1..=31).contains(day) => wall(Days::Monthly(*day), time),
        Schedule::Weekly { .. } | Schedule::Monthly { .. } => Err(BAD_DAY),
        Schedule::Interval { minutes, anchor } if (10..=10_080).contains(minutes) => {
            Ok(Rule::Every { step: i64::from(*minutes) * MINUTE_MS, anchor: *anchor })
        }
        Schedule::Interval { .. } => Err(BAD_INTERVAL),
        Schedule::Once { at } => Ok(Rule::Once(*at)),
        Schedule::Webhook => Ok(Rule::Never),
        Schedule::Cron { expr } => {
            let cron = CronExpr::parse(expr).map_err(|_| BAD_CRON)?;
            let all = (0..24).flat_map(|hour| (0..60).map(move |minute| (hour, minute)));
            let times = all.filter(|(hour, minute)| cron.matches_time(*minute, *hour)).filter_map(|(h, m)| clock(h, m)).collect();
            Ok(Rule::Wall { days: Days::Cron(cron), times })
        }
    }
}

fn clock(hour: u8, minute: u8) -> Option<civil::Time> {
    civil::Time::new(i8::try_from(hour).ok()?, i8::try_from(minute).ok()?, 0, 0).ok()
}

/// "HH:MM", always five characters.
fn parse_time(text: &str) -> Option<civil::Time> {
    let digit = |b: u8| b.is_ascii_digit().then(|| b - b'0');
    let &[h1, h2, b':', m1, m2] = text.as_bytes() else { return None };
    clock(digit(h1)? * 10 + digit(h2)?, digit(m1)? * 10 + digit(m2)?)
}

/// The zone of [`Routine::timezone`].
pub(crate) fn zone(name: &str) -> Option<TimeZone> {
    if name == LOCAL_ZONE { Some(TimeZone::system()) } else { TimeZone::get(name).ok().filter(|zone| !zone.is_unknown()) }
}

fn wall_times(days: &Days, times: &[civil::Time], zone: &TimeZone, from_ms: i64, to_ms: i64, max: usize) -> Vec<i64> {
    let Ok(from) = Timestamp::from_millisecond(from_ms) else { return Vec::new() };
    let last = zone.to_datetime(Timestamp::from_millisecond(to_ms).unwrap_or(Timestamp::MAX)).date();
    let first = zone.to_datetime(from).date();
    // A clock change can move a time to the next day, or past a later time: one day more on both ends, and sorted.
    let mut date = first.yesterday().unwrap_or(first);
    let (mut due, mut idle, mut enough) = (Vec::new(), 0, false);
    while idle <= MAX_IDLE_DAYS {
        idle += 1;
        if days.has(date) {
            let before = due.len();
            let at =
                times.iter().filter_map(|time| zone.to_timestamp(date.to_datetime(*time)).ok()).map(|at| at.as_millisecond());
            due.extend(at.filter(|at| (from_ms + 1..=to_ms).contains(at)));
            if due.len() > before {
                due.sort_unstable();
                due.dedup();
                idle = 0;
            }
        }
        if enough || date > last {
            break;
        }
        enough = due.len() >= max;
        let Ok(next) = date.tomorrow() else { break };
        date = next;
    }
    due.truncate(max);
    due
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cron::CronExpr;
    use crate::model::{LimitPolicy, MissedPolicy};

    fn utc(y: i16, m: i8, d: i8, h: i8, min: i8) -> i64 {
        civil::date(y, m, d).at(h, min, 0, 0).to_zoned_datetime(TimeZone::UTC).unwrap().timestamp().as_millisecond()
    }

    fn r(schedule: Schedule, tz: &str) -> Routine {
        Routine {
            id: "r".into(),
            name: "Routine".into(),
            enabled: true,
            target: RoutineTarget::Agent { agent_ref: "builtin:claude".into(), project_id: "p".into() },
            prompt: "Do it".into(),
            schedule,
            timezone: tz.into(),
            missed_policy: MissedPolicy::Skip,
            limit_policy: LimitPolicy::WaitForReset,
            check_script: None,
            quiet: false,
            max_runs_per_day: 24,
            created_at: 0,
            updated_at: 0,
            cell_id: None,
            model: None,
            one_thread: false,
            thread_id: None,
            hook_token: None,
            failures: 0,
        }
    }

    fn cron_at(expr: &str, tz: &str) -> Routine {
        r(Schedule::Cron { expr: expr.into() }, tz)
    }

    #[test]
    fn simple_schedules() {
        let after = utc(2027, 1, 4, 10, 20); // Monday
        assert_eq!(next_due(&r(Schedule::Hourly { minute: 15 }, "UTC"), after), Some(utc(2027, 1, 4, 11, 15)));
        assert_eq!(next_due(&r(Schedule::Daily { time: "09:00".into() }, "UTC"), after), Some(utc(2027, 1, 5, 9, 0)));
        assert_eq!(
            next_due(&r(Schedule::Weekdays { time: "09:00".into() }, "UTC"), utc(2027, 1, 8, 10, 0)),
            Some(utc(2027, 1, 11, 9, 0))
        );
        assert_eq!(next_due(&r(Schedule::Weekly { day: 3, time: "08:30".into() }, "UTC"), after), Some(utc(2027, 1, 6, 8, 30)));
        assert_eq!(
            next_due(&r(Schedule::Monthly { day: 31, time: "07:00".into() }, "UTC"), utc(2027, 2, 1, 0, 0)),
            Some(utc(2027, 2, 28, 7, 0))
        );
        let interval = r(Schedule::Interval { minutes: 90, anchor: utc(2027, 1, 4, 0, 0) }, "UTC");
        assert_eq!(next_due(&interval, after), Some(utc(2027, 1, 4, 10, 30)));
        assert_eq!(next_due(&r(Schedule::Once { at: utc(2027, 1, 4, 9, 0) }, "UTC"), after), None);
    }

    #[test]
    fn a_time_is_read_and_written_in_the_zone_of_the_routine() {
        let at = utc(2027, 1, 4, 8, 5);
        assert_eq!(time_at("Europe/Warsaw", "2027-01-04T09:05"), Some(at));
        assert_eq!(clock_text("Europe/Warsaw", at), "2027-01-04T09:05");
        assert_eq!(time_at("UTC", " 2027-01-04 08:05 "), Some(at));
        assert_eq!((time_at("UTC", "tomorrow"), time_at("Mars/Base", "2027-01-04T09:05")), (None, None));
        for wrong in ["2027-01-04", "2027-01-04T09", "2027-01-04T09:05Z", "2027-01-04T09:05+02:00", "2027-01-04T09:05[UTC]"] {
            assert_eq!(time_at("Europe/Warsaw", wrong), None, "{wrong}");
        }
    }

    #[test]
    fn last_due_time_of_a_range() {
        let (from, to) = (utc(2026, 1, 4, 10, 20), utc(2027, 1, 4, 10, 20));
        assert_eq!(last_due(&cron_at("* * * * *", "UTC"), from, to), Some(to));
        assert_eq!(last_due(&cron_at("0 9 1 6 *", "UTC"), from, to), Some(utc(2026, 6, 1, 9, 0)));
        let daily = r(Schedule::Daily { time: "09:00".into() }, "UTC");
        assert_eq!(last_due(&daily, from, to), Some(utc(2027, 1, 4, 9, 0)));
        assert_eq!(last_due(&daily, utc(2027, 1, 4, 9, 0), to), None);
        assert_eq!(local_day(&r(Schedule::Hourly { minute: 0 }, "Europe/Warsaw"), utc(2027, 1, 4, 23, 30)), "2027-01-05");
    }

    #[test]
    fn due_times_are_strictly_after_and_need_an_enabled_routine() {
        let nine = utc(2027, 1, 4, 9, 0);
        let daily = r(Schedule::Daily { time: "09:00".into() }, "UTC");
        assert_eq!(next_due(&daily, nine - 1), Some(nine));
        assert_eq!(next_due(&daily, nine), Some(utc(2027, 1, 5, 9, 0)));
        assert_eq!(next_due(&r(Schedule::Once { at: nine }, "UTC"), nine - 1), Some(nine));
        assert_eq!(next_due(&r(Schedule::Once { at: nine }, "UTC"), nine), None);
        // An interval starts at its anchor, never before it.
        let interval = r(Schedule::Interval { minutes: 10, anchor: nine }, "UTC");
        assert_eq!(next_due(&interval, nine - 3_600_000), Some(nine));
        assert_eq!(next_due(&interval, nine), Some(nine + 600_000));
        assert_eq!(next_due(&Routine { enabled: false, ..daily.clone() }, nine - 1), None);
        assert_eq!(due_between(&Routine { enabled: false, ..daily }, 0, i64::MAX, 5), Vec::<i64>::new());
    }

    #[test]
    fn broken_routines_are_never_due() {
        let after = utc(2027, 1, 4, 0, 0);
        assert_eq!(next_due(&r(Schedule::Interval { minutes: 0, anchor: 0 }, "UTC"), after), None);
        assert_eq!(next_due(&r(Schedule::Daily { time: "9".into() }, "UTC"), after), None);
        assert_eq!(next_due(&r(Schedule::Daily { time: "09:00".into() }, "Mars/Olympus"), after), None);
        let daily = r(Schedule::Daily { time: "09:00".into() }, "UTC");
        assert_eq!(next_due(&daily, i64::MAX), None);
        assert_eq!(next_due(&r(Schedule::Interval { minutes: 10, anchor: i64::MIN }, "UTC"), i64::MAX), None);
    }

    #[test]
    fn due_between_lists_the_range() {
        let daily = r(Schedule::Daily { time: "09:00".into() }, "UTC");
        let (from, to) = (utc(2027, 1, 4, 9, 0), utc(2027, 1, 7, 9, 0));
        let all = vec![utc(2027, 1, 5, 9, 0), utc(2027, 1, 6, 9, 0), to];
        assert_eq!(due_between(&daily, from, to, 50), all);
        assert_eq!(due_between(&daily, from, to - 1, 50), all[..2]);
        assert_eq!(due_between(&daily, from, to, 1), all[..1]);
        assert!(due_between(&daily, from, to, 0).is_empty());
        assert!(due_between(&daily, to, from, 50).is_empty());
        let interval = r(Schedule::Interval { minutes: 10, anchor: from }, "UTC");
        assert_eq!(due_between(&interval, from, from + 1_800_000, 50), [from + 600_000, from + 1_200_000, from + 1_800_000]);
        assert_eq!(due_between(&r(Schedule::Once { at: from }, "UTC"), from - 1, to, 50), [from]);
        assert!(due_between(&r(Schedule::Once { at: to }, "UTC"), from, to - 1, 50).is_empty());
    }

    #[test]
    fn time_zones_and_dst() {
        // Europe/Warsaw is UTC+1 in January
        assert_eq!(
            next_due(&r(Schedule::Daily { time: "09:00".into() }, "Europe/Warsaw"), utc(2027, 1, 4, 10, 20)),
            Some(utc(2027, 1, 5, 8, 0))
        );
        assert!(next_due(&r(Schedule::Daily { time: "09:00".into() }, "local"), utc(2027, 1, 4, 10, 20)).is_some());
    }

    #[test]
    fn daily_time_in_a_dst_gap_runs_once() {
        // 2027-03-28 02:30 does not exist in Europe/Warsaw (02:00 -> 03:00): it runs at 03:30 local = 01:30 UTC, once
        let rt = r(Schedule::Daily { time: "02:30".into() }, "Europe/Warsaw");
        let first = next_due(&rt, utc(2027, 3, 27, 23, 0)).unwrap();
        assert_eq!(first, utc(2027, 3, 28, 1, 30));
        assert_eq!(next_due(&rt, first), Some(utc(2027, 3, 29, 0, 30)));
        // The hour that takes over the skipped times runs each of them once.
        let quarters =
            due_between(&cron_at("*/30 * * * *", "Europe/Warsaw"), utc(2027, 3, 28, 0, 30), utc(2027, 3, 28, 2, 0), 50);
        assert_eq!(quarters, [utc(2027, 3, 28, 1, 0), utc(2027, 3, 28, 1, 30), utc(2027, 3, 28, 2, 0)]);
    }

    #[test]
    fn a_short_gap_keeps_the_order_of_the_due_times() {
        // Lord Howe moves by 30 minutes (2027-10-03 02:00 -> 02:30, UTC+10:30 -> +11): 02:15 runs at 02:45, after 02:30.
        let rt = cron_at("15,30 2 * * *", "Australia/Lord_Howe");
        let (half, quarter) = (utc(2027, 10, 2, 15, 30), utc(2027, 10, 2, 15, 45));
        assert_eq!(next_due(&rt, utc(2027, 10, 2, 15, 0)), Some(half));
        assert_eq!(next_due(&rt, half), Some(quarter));
        assert_eq!(due_between(&rt, utc(2027, 10, 2, 15, 0), utc(2027, 10, 3, 0, 0), 50), [half, quarter]);
    }

    #[test]
    fn repeated_local_hour_runs_once() {
        // 2027-10-31 02:30 happens twice in Europe/Warsaw; only the first counts
        let rt = r(Schedule::Daily { time: "02:30".into() }, "Europe/Warsaw");
        let first = next_due(&rt, utc(2027, 10, 30, 23, 0)).unwrap();
        assert_eq!(first, utc(2027, 10, 31, 0, 30));
        assert_eq!(next_due(&rt, first), Some(utc(2027, 11, 1, 1, 30)));
    }

    #[test]
    fn cron() {
        let rt = r(Schedule::Cron { expr: "*/15 9-17 * * 1-5".into() }, "UTC");
        assert_eq!(next_due(&rt, utc(2027, 1, 4, 17, 50)), Some(utc(2027, 1, 5, 9, 0)));
        let or = r(Schedule::Cron { expr: "0 0 13 * 5".into() }, "UTC"); // the 13th OR any Friday
        assert_eq!(next_due(&or, utc(2027, 1, 4, 0, 0)), Some(utc(2027, 1, 8, 0, 0)));
        assert_eq!(next_due(&or, utc(2027, 1, 8, 0, 0)), Some(utc(2027, 1, 13, 0, 0)));
        assert!(CronExpr::parse("61 * * * *").is_err());
        assert!(CronExpr::parse("* * *").is_err());
        // Eight years without 29 February: 2096 -> 2104.
        assert_eq!(next_due(&cron_at("0 0 29 2 *", "UTC"), utc(2096, 3, 1, 0, 0)), Some(utc(2104, 2, 29, 0, 0)));
    }

    #[test]
    fn validation_keys() {
        assert_eq!(
            validate(&r(Schedule::Interval { minutes: 5, anchor: 0 }, "UTC")),
            Err("Interwał musi mieć od 10 minut do 7 dni.".into())
        );
        assert_eq!(validate(&r(Schedule::Daily { time: "25:00".into() }, "UTC")), Err("Niepoprawna godzina (GG:MM).".into()));
        assert_eq!(
            validate(&r(Schedule::Daily { time: "09:00".into() }, "Mars/Olympus")),
            Err("Nieznana strefa czasowa.".into())
        );
        assert_eq!(
            validate(&Routine { max_runs_per_day: 0, ..r(Schedule::Hourly { minute: 0 }, "UTC") }),
            Err("Limit uruchomień na dzień: od 1 do 96.".into())
        );
        let ok = r(Schedule::Hourly { minute: 0 }, "local");
        assert_eq!(validate(&ok), Ok(()));
        assert_eq!(validate(&Routine { name: " ".into(), ..ok.clone() }), Err("Nazwa jest wymagana.".into()));
        assert_eq!(validate(&Routine { prompt: "\n".into(), ..ok }), Err("Polecenie jest wymagane.".into()));
        assert_eq!(validate(&r(Schedule::Interval { minutes: 10_081, anchor: 0 }, "UTC")), Err(BAD_INTERVAL.into()));
        assert_eq!(validate(&r(Schedule::Interval { minutes: 10_080, anchor: 0 }, "UTC")), Ok(()));
        assert_eq!(validate(&cron_at("* * *", "UTC")), Err("Niepoprawne wyrażenie cron.".into()));
        assert_eq!(validate(&r(Schedule::Hourly { minute: 60 }, "UTC")), Err(BAD_TIME.into()));
        for time in ["9:00", "09:60", "+9:00", "09:00:00", "09-00", ""] {
            assert_eq!(validate(&r(Schedule::Weekdays { time: time.into() }, "UTC")), Err(BAD_TIME.into()), "{time}");
        }
        let time = "09:00".to_owned();
        assert_eq!(validate(&r(Schedule::Weekly { day: 7, time: time.clone() }, "UTC")), Err(BAD_DAY.into()));
        assert_eq!(validate(&r(Schedule::Monthly { day: 0, time }, "UTC")), Err(BAD_DAY.into()));
    }

    #[test]
    fn json_names() {
        let v = serde_json::to_value(r(Schedule::Weekly { day: 1, time: "09:00".into() }, "local")).unwrap();
        assert_eq!(v["schedule"], serde_json::json!({"kind": "weekly", "day": 1, "time": "09:00"}));
        assert_eq!(v["missedPolicy"], "skip");
        assert_eq!(v["limitPolicy"], "waitForReset");
        assert_eq!(v["target"], serde_json::json!({"kind": "agent", "agentRef": "builtin:claude", "projectId": "p"}));
    }
}
