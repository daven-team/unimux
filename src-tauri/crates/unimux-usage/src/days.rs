//! UTC calendar days as `YYYY-MM-DD` strings: the ledger's day column, price change dates and report ranges.
//!
//! Invalid input never panics: `add_days` returns the day unchanged and `days_between` returns 0.

const MS_PER_DAY: i64 = 86_400_000;

/// Days since 1970-01-01 for a proleptic Gregorian date (Howard Hinnant's `days_from_civil`).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// The date of a day number since 1970-01-01 (Howard Hinnant's `civil_from_days`).
fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    (y, m, d)
}

fn is_leap(y: i64) -> bool {
    (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
}

fn days_in_month(y: i64, m: i64) -> i64 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if is_leap(y) => 29,
        _ => 28,
    }
}

/// Parses a strict `YYYY-MM-DD` day into its day number since 1970-01-01.
pub fn parse_day(day: &str) -> Option<i64> {
    let b = day.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let digits = |r: std::ops::Range<usize>| -> Option<i64> {
        let s = &b[r];
        if s.iter().all(u8::is_ascii_digit) { s.iter().try_fold(0i64, |n, c| Some(n * 10 + i64::from(c - b'0'))) } else { None }
    };
    let (y, m, d) = (digits(0..4)?, digits(5..7)?, digits(8..10)?);
    if !(1..=12).contains(&m) || d < 1 || d > days_in_month(y, m) {
        return None;
    }
    Some(days_from_civil(y, m, d))
}

/// True for a valid `YYYY-MM-DD` day.
pub fn is_day(day: &str) -> bool {
    parse_day(day).is_some()
}

fn format_day(n: i64) -> String {
    let (y, m, d) = civil_from_days(n);
    format!("{y:04}-{m:02}-{d:02}")
}

/// The UTC day of a Unix time in milliseconds.
pub fn utc_day(ms: i64) -> String {
    format_day(ms.div_euclid(MS_PER_DAY))
}

/// `day` moved by `delta` days (negative goes back). An invalid day comes back unchanged.
pub fn add_days(day: &str, delta: i64) -> String {
    match parse_day(day) {
        Some(n) => format_day(n + delta),
        None => day.to_string(),
    }
}

/// Whole days from `a` to `b` (`b - a`; negative when `b` is earlier). 0 when either day is invalid.
pub fn days_between(a: &str, b: &str) -> i64 {
    match (parse_day(a), parse_day(b)) {
        (Some(a), Some(b)) => b - a,
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utc_day_of_unix_times() {
        assert_eq!(utc_day(0), "1970-01-01");
        assert_eq!(utc_day(-1), "1969-12-31");
        assert_eq!(utc_day(1_798_761_600_000 - 1), "2026-12-31");
        assert_eq!(utc_day(1_798_761_600_000), "2027-01-01");
    }

    #[test]
    fn add_days_crosses_months_years_and_leap_days() {
        assert_eq!(add_days("2026-12-31", 1), "2027-01-01");
        assert_eq!(add_days("2028-03-01", -1), "2028-02-29");
        assert_eq!(add_days("2026-12-21", -90), "2026-09-22");
        assert_eq!(add_days("not a day", 3), "not a day");
    }

    #[test]
    fn days_between_is_b_minus_a() {
        assert_eq!(days_between("2026-09-22", "2026-12-21"), 90);
        assert_eq!(days_between("2026-12-21", "2026-09-22"), -90);
        assert_eq!(days_between("2026-02-30", "2026-03-01"), 0);
        assert!(!is_day("2026-1-01"));
        assert!(is_day("2024-02-29"));
        assert!(!is_day("2026-02-29"));
    }
}
