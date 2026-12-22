//! Cron expressions with five fields: minute, hour, day of month, month and day of week (0 and 7 are Sunday). A field is `*`
//! or a list of numbers and ranges; `*` and ranges take a `/` step.

const FIELDS: [(u8, u8); 5] = [(0, 59), (0, 23), (1, 31), (1, 12), (0, 7)];
/// The most days a month can have (February in a leap year).
const MONTH_DAYS: [u8; 12] = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/// The allowed numbers of every field, one bit per number.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CronExpr {
    minutes: u64,
    hours: u64,
    dom: u64,
    months: u64,
    dow: u64,
    /// Both day fields are restricted: a day matches when one of them does, as in every cron.
    either_day: bool,
}

impl CronExpr {
    /// An expression that can never match (30 February) is an error too.
    pub fn parse(expr: &str) -> Result<CronExpr, String> {
        let fields: Vec<&str> = expr.split_whitespace().collect();
        let [minute, hour, dom, month, dow] = fields[..] else {
            return Err(format!("a cron expression has 5 fields, this one has {}", fields.len()));
        };
        let [minutes, hours, dom_mask, months, mut dow_mask] = {
            let mut masks = [0; 5];
            for ((mask, field), range) in masks.iter_mut().zip([minute, hour, dom, month, dow]).zip(FIELDS) {
                *mask = parse_field(field, range)?;
            }
            masks
        };
        if has(dow_mask, 7) {
            dow_mask = (dow_mask | 1) & !(1 << 7);
        }
        // A field that starts with a star (`*/2` too) does not restrict, the rule of the classic cron.
        let either_day = !dom.starts_with('*') && !dow.starts_with('*');
        let cron = CronExpr { minutes, hours, dom: dom_mask, months, dow: dow_mask, either_day };
        let exists = |(month, days): (u8, &u8)| has(months, month) && (1..=*days).any(|day| has(dom_mask, day));
        if either_day || (1..).zip(&MONTH_DAYS).any(exists) { Ok(cron) } else { Err("no month has these days".into()) }
    }

    /// `dow` 0 is Sunday.
    pub fn matches(&self, minute: u8, hour: u8, dom: u8, month: u8, dow: u8) -> bool {
        self.matches_time(minute, hour) && self.matches_day(dom, month, dow)
    }

    pub(crate) fn matches_time(&self, minute: u8, hour: u8) -> bool {
        has(self.minutes, minute) && has(self.hours, hour)
    }

    pub(crate) fn matches_day(&self, dom: u8, month: u8, dow: u8) -> bool {
        let (by_dom, by_dow) = (has(self.dom, dom), has(self.dow, dow));
        has(self.months, month) && if self.either_day { by_dom || by_dow } else { by_dom && by_dow }
    }
}

fn has(mask: u64, n: u8) -> bool {
    n < 64 && (mask >> n) & 1 == 1
}

fn parse_field(field: &str, (min, max): (u8, u8)) -> Result<u64, String> {
    let mut mask = 0;
    for part in field.split(',') {
        let bad = || format!("\"{part}\" is not a number, a range or a step from {min} to {max}");
        let (span, step) = match part.split_once('/') {
            Some((span, step)) => (span, Some(number(step).filter(|n| *n > 0).ok_or_else(bad)?)),
            None => (part, None),
        };
        let (from, to) = match span.split_once('-') {
            // On the day of week a star is Sunday to Saturday, so that a step does not count Sunday twice.
            _ if span == "*" => (min, if max == 7 { 6 } else { max }),
            Some((from, to)) => (number(from).ok_or_else(bad)?, number(to).ok_or_else(bad)?),
            None if step.is_none() => number(span).map(|n| (n, n)).ok_or_else(bad)?,
            None => return Err(bad()),
        };
        if from < min || to > max || from > to {
            return Err(bad());
        }
        mask |= (from..=to).step_by(step.unwrap_or(1).into()).fold(0, |bits, n| bits | (1 << n));
    }
    Ok(mask)
}

/// Digits only: `parse` alone would take "+5".
fn number(text: &str) -> Option<u8> {
    text.bytes().all(|b| b.is_ascii_digit()).then(|| text.parse().ok())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cron(expr: &str) -> CronExpr {
        CronExpr::parse(expr).unwrap()
    }

    fn minutes(field: &str) -> Vec<u8> {
        let cron = cron(&format!("{field} * * * *"));
        (0..60).filter(|m| cron.matches(*m, 0, 1, 1, 0)).collect()
    }

    fn weekdays(field: &str) -> Vec<u8> {
        let cron = cron(&format!("0 0 * * {field}"));
        (0..7).filter(|d| cron.matches(0, 0, 1, 1, *d)).collect()
    }

    #[test]
    fn lists_ranges_and_steps() {
        assert_eq!(minutes("*").len(), 60);
        assert_eq!(minutes("5,7,59"), [5, 7, 59]);
        assert_eq!(minutes("1-3,10-20/5"), [1, 2, 3, 10, 15, 20]);
        assert_eq!(minutes("*/20"), [0, 20, 40]);
        assert_eq!(minutes("0-10/255"), [0]);
    }

    #[test]
    fn seven_is_sunday() {
        assert_eq!(weekdays("7"), [0]);
        assert_eq!(weekdays("5-7"), [0, 5, 6]);
        assert_eq!(weekdays("1-5"), [1, 2, 3, 4, 5]);
        assert_eq!(weekdays("*/7"), [0]);
        assert_eq!(weekdays("*").len(), 7);
    }

    #[test]
    fn restricted_days_combine_with_or() {
        let either = cron("0 0 13 * 5");
        assert!(either.matches(0, 0, 13, 1, 1) && either.matches(0, 0, 1, 1, 5));
        assert!(!either.matches(0, 0, 12, 1, 1));
        // `*/2` is not a restriction: odd days that are Mondays.
        let both = cron("0 0 */2 * 1");
        assert!(both.matches(0, 0, 3, 1, 1));
        assert!(!both.matches(0, 0, 3, 1, 2) && !both.matches(0, 0, 4, 1, 1));
        assert!(!cron("0 0 * 2 *").matches(0, 0, 1, 1, 0));
    }

    #[test]
    fn broken_expressions_are_refused() {
        let bad = [
            "",
            "* * * *",
            "* * * * * *",
            "60 * * * *",
            "* 24 * * *",
            "* * 0 * *",
            "* * 32 * *",
            "* * * 13 *",
            "* * * 0 *",
            "* * * * 8",
            "*/0 * * * *",
            "5/10 * * * *",
            "9-5 * * * *",
            "1, * * * *",
            "1- * * * *",
            "-1 * * * *",
            "+1 * * * *",
            "a * * * *",
            "*/ * * * *",
            "*-5 * * * *",
            "1/2/3 * * * *",
            "* * * JAN *",
            "256 * * * *",
            "@daily",
            // These days never come.
            "0 0 30 2 *",
            "0 0 31 2,4,6,9,11 *",
        ];
        for expr in bad {
            assert!(CronExpr::parse(expr).is_err(), "{expr}");
        }
        assert!(CronExpr::parse("0 0 30 2 1").is_ok());
        assert!(CronExpr::parse(" 0  0 29 2\t* ").is_ok());
    }
}
