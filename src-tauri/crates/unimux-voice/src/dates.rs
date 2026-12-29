//! Dates and hours as somebody says them: "15.03.2026 o 14:30" is "piętnastego marca dwa tysiące dwudziestego szóstego roku o
//! czternastej trzydzieści". The voice reads the months of written dates as anything but a month, and swallows "05" and "00".
//! Where it reads a number right between words (`tests/real.rs`), the number stays one. Polish bends its words: which form a date
//! or an hour has, the word before it says.

use crate::words::{Words, form_of, polish_number};

/// How a language says them.
pub(crate) struct Dates {
    /// As they stand behind a day.
    pub months: [&'static str; 12],
    /// "3/15/2026": the month comes first.
    pub is_month_first: bool,
    /// Between a date and its hour, and between the two hours of a span.
    pub joins: [&'static str; 2],
    /// Behind these words a day and a month need no year, with the sign between them: elsewhere "22.04" is a version.
    pub behind: (char, &'static [&'static str]),
    /// Behind these "3:25" is how long something took.
    pub lasts: &'static [&'static str],
    /// "14h30" is an hour.
    pub has_h: bool,
    /// Polish: the ends of the words change.
    pub bends: bool,
    pub seconds: [&'static str; 3],
    /// Day, month and year, behind the word `before` (in small letters).
    pub date: fn(day: u32, month: &str, year: Option<u32>, before: &str) -> String,
    pub hour: fn(hour: u32, minute: u32) -> String,
}

/// What was said of the tokens from the one that was asked about.
pub(crate) struct Said {
    pub text: String,
    /// How many of them it took: "14:30 Uhr" and "15.03.2026 r." are one.
    pub taken: usize,
}

/// The word without the signs around it, in small letters.
fn bare(token: &str) -> String {
    token.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase()
}

fn digits(text: &str, most: usize) -> Option<u32> {
    let is_number = (1..=most).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit());
    if is_number { text.parse().ok() } else { None }
}

/// Day, month and year.
fn date_of(core: &str, dates: &Dates, before: &str) -> Option<(u32, u32, Option<u32>)> {
    let sign = core.chars().find(|c| !c.is_ascii_digit()).filter(|c| ['.', '/', '-'].contains(c))?;
    let parts: Vec<&str> = core.split(sign).collect();
    let numbers = parts.iter().map(|part| digits(part, 4)).collect::<Option<Vec<u32>>>()?;
    let lengths: Vec<usize> = parts.iter().map(|part| part.len()).collect();
    let is_sure = dates.behind.0 == sign && dates.behind.1.contains(&before);
    let (first, second, year) = match lengths[..] {
        [4, 2, 2] => return is_day(numbers[2], numbers[1], numbers[0]).then(|| (numbers[2], numbers[1], Some(numbers[0]))),
        [1 | 2, 1 | 2, 4] => (numbers[0], numbers[1], Some(numbers[2])),
        [1 | 2, 1 | 2, 2] if is_sure => (numbers[0], numbers[1], Some(2000 + numbers[2])),
        // "el 1/3" is a third.
        [1 | 2, last] if is_sure && (last == 2 || last == 1 && sign == '.') => (numbers[0], numbers[1], None),
        _ => return None,
    };
    let is_month_first = if dates.is_month_first && sign != '.' { first <= 12 } else { second > 12 };
    let (day, month) = if is_month_first { (second, first) } else { (first, second) };
    is_day(day, month, year.unwrap_or(2000)).then_some((day, month, year))
}

fn is_day(day: u32, month: u32, year: u32) -> bool {
    let longest = match month {
        2 => 29,
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => 0,
    };
    (1..=longest).contains(&day) && (1900..2100).contains(&year)
}

struct Hour {
    hour: u32,
    minute: u32,
    second: Option<u32>,
}

/// The hour at the start of `text`, and what follows it. `sign`: between the hour and its minutes.
fn hour_of(text: &str, sign: char) -> Option<(Hour, &str)> {
    let (hour, rest) = text.split_once(sign)?;
    let hour = digits(hour, 2).filter(|h| *h < 24)?;
    let two = |text: &str| text.get(..2).and_then(|two| digits(two, 2)).filter(|n| *n < 60);
    if sign == 'h' && !rest.starts_with(|c: char| c.is_ascii_digit()) {
        return Some((Hour { hour, minute: 0, second: None }, rest));
    }
    let minute = two(rest)?;
    let mut rest = &rest[2..];
    let mut second = None;
    if let Some(after) = rest.strip_prefix(':') {
        second = Some(two(after)?);
        rest = &after[2..];
        // The parts of a second are for a machine.
        if let Some(parts) = rest.strip_prefix(['.', ',']).filter(|parts| parts.starts_with(|c: char| c.is_ascii_digit())) {
            rest = parts.trim_start_matches(|c: char| c.is_ascii_digit());
        }
    }
    (!rest.starts_with(|c: char| c.is_ascii_digit())).then_some((Hour { hour, minute, second }, rest))
}

/// An hour that is all of `core`, but for "am", "Z" and the like, which come back. `has_dot`: "godz. 14.30" and "14.30 Uhr".
fn whole_hour<'a>(core: &'a str, words: &Words, has_dot: bool) -> Option<(Hour, &'a str)> {
    let found = [(':', true), ('h', words.dates.has_h), ('.', has_dot)]
        .into_iter()
        .filter(|(_, is_one)| *is_one)
        .find_map(|(sign, _)| hour_of(core, sign))?;
    let is_zone = |rest: &str| {
        rest.strip_prefix(['+', '-']).is_some_and(|zone| {
            zone.len() >= 2 && hour_of(zone, ':').map_or(digits(zone, 4).is_some(), |(_, rest)| rest.is_empty())
        })
    };
    match found.1.to_ascii_lowercase().as_str() {
        "" | "z" | "am" | "pm" => Some(found),
        // Which zone it is nobody asks a voice.
        rest if is_zone(rest) => Some((found.0, "")),
        _ => None,
    }
}

fn say_hour(at: &Hour, words: &Words, form: Form, has_half: bool) -> String {
    let dates = &words.dates;
    let mut said = if dates.bends {
        polish_hour_in(at.hour, at.minute, form)
    } else if has_half && at.minute == 0 {
        // "9:00 AM"
        at.hour.to_string()
    } else {
        (dates.hour)(at.hour, at.minute)
    };
    if let Some(second) = at.second.filter(|second| *second > 0) {
        let count = if dates.bends { of_seconds(second) } else { second.to_string() };
        said = format!("{said} {} {count} {}", words.and, dates.seconds[form_of(second)]);
    }
    said
}

/// The words for the date or the hour at `i`, when there is one. `last`: the form of the hour before, for "o 9:00 i 14:30".
pub(crate) fn said_at(tokens: &[String], i: usize, core: &str, rest: &str, words: &Words, last: &mut Form) -> Option<Said> {
    let dates = &words.dates;
    let before = i.checked_sub(1).map(|at| bare(&tokens[at])).unwrap_or_default();
    let next = if rest.is_empty() { tokens.get(i + 1).map(|token| bare(token)) } else { None };
    let next = next.unwrap_or_default();
    let has_dot = next == "uhr" || dates.bends && ["godz", "godzinie"].contains(&before.as_str());
    // "2026-03-15T14:30:00Z"
    let (day, hour) =
        core.split_once('T').filter(|(_, hour)| hour.contains(':')).map_or((core, None), |(day, hour)| (day, Some(hour)));
    if let Some((day, month, year)) = date_of(day, dates, &before) {
        let mut text = (dates.date)(day, dates.months[month as usize - 1], year, &before);
        if let Some(hour) = hour {
            let (at, zone) = whole_hour(hour, words, false)?;
            *last = Form::At;
            text = format!(
                "{text} {} {}{}",
                dates.joins[0],
                say_hour(&at, words, Form::At, false),
                if zone.is_empty() { "" } else { " UTC" }
            );
        }
        // The year has said it already.
        let is_said = year.is_some() && dates.bends && ["r", "roku"].contains(&next.as_str());
        return Some(Said { text, taken: 1 + usize::from(is_said) });
    }
    if let Some((from, to)) = core.split_once(['-', '\u{2013}'])
        && let (Some((from, "")), Some((to, half))) = (whole_hour(from, words, has_dot), whole_hour(to, words, has_dot))
    {
        let text = if dates.bends {
            format!("od {} do {}", say_hour(&from, words, Form::At, false), say_hour(&to, words, Form::At, false))
        } else {
            let has_half = !half.is_empty() || is_half(&next);
            format!(
                "{} {} {}",
                say_hour(&from, words, Form::At, has_half),
                dates.joins[1],
                say_hour(&to, words, Form::At, has_half)
            )
        };
        return Some(Said { text: text + &half_of(half), taken: 1 + usize::from(next == "uhr") });
    }
    let (at, half) = whole_hour(core, words, has_dot)?;
    if dates.lasts.contains(&before.as_str()) && half.is_empty() && at.second.is_none() && !core.contains('h') {
        let text = if dates.bends {
            format!("{} {}", polish_number(at.hour), minutes(at.minute))
        } else {
            format!("{} {}", at.hour, at.minute)
        };
        return Some(Said { text, taken: 1 });
    }
    // "2026-03-15 14:30"
    let is_behind_date = i > 0 && {
        let (day, end) = crate::reading::trim(&tokens[i - 1]);
        end.is_empty() && date_of(day, dates, "").is_some()
    };
    let form = if is_behind_date { Form::At } else { Form::behind(&before, *last) };
    *last = form;
    let mut text = say_hour(&at, words, form, !half.is_empty() || is_half(&next));
    if is_behind_date {
        text = format!("{} {text}", dates.joins[0]);
    }
    Some(Said { text: text + &half_of(half), taken: 1 + usize::from(next == "uhr") })
}

fn is_half(word: &str) -> bool {
    ["am", "pm", "a.m", "p.m"].contains(&word)
}

/// The half of the day that is written close to its hour.
fn half_of(rest: &str) -> String {
    match rest.to_ascii_lowercase().as_str() {
        "am" => " AM".into(),
        "pm" => " PM".into(),
        "z" => " UTC".into(),
        _ => String::new(),
    }
}

/// The form of an hour.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum Form {
    /// "czternasta"
    #[default]
    Is,
    /// "o czternastej", also "do", "od" and "po"
    At,
    /// "przed czternastą", also "na"
    Before,
}

impl Form {
    fn behind(before: &str, last: Form) -> Form {
        match before {
            "o" | "od" | "do" | "po" | "ok" | "około" | "koło" | "godz" | "godzinie" | "godziny" | "godzin" => Form::At,
            "przed" | "między" | "pomiędzy" | "na" | "za" | "a" | "godziną" => Form::Before,
            "i" | "oraz" | "lub" | "albo" | "czy" => last,
            _ => Form::Is,
        }
    }
}

const ORDINALS: [&str; 20] = [
    "zerowy",
    "pierwszy",
    "drugi",
    "trzeci",
    "czwarty",
    "piąty",
    "szósty",
    "siódmy",
    "ósmy",
    "dziewiąty",
    "dziesiąty",
    "jedenasty",
    "dwunasty",
    "trzynasty",
    "czternasty",
    "piętnasty",
    "szesnasty",
    "siedemnasty",
    "osiemnasty",
    "dziewiętnasty",
];
const ORDINAL_TENS: [&str; 10] = [
    "",
    "",
    "dwudziesty",
    "trzydziesty",
    "czterdziesty",
    "pięćdziesiąty",
    "sześćdziesiąty",
    "siedemdziesiąty",
    "osiemdziesiąty",
    "dziewięćdziesiąty",
];

/// "dwudziestego szóstego" with the end "ego"; below a hundred.
fn ordinal(number: u32, end: &str) -> String {
    let (tens, ones) = if number < 20 { (0, number) } else { (number / 10, number % 10) };
    let bent = |word: &str| match word {
        // Soft: the "i" stays where the end does not begin with its own.
        "trzeci" => format!("trzeci{}", end.trim_start_matches('y')),
        "drugi" if end.starts_with('e') => format!("drugi{end}"),
        "drugi" => format!("drug{}", if end == "ym" { "im" } else { end }),
        hard => format!("{}{end}", hard.trim_end_matches('y')),
    };
    let mut said = Vec::new();
    if tens > 0 {
        said.push(bent(ORDINAL_TENS[tens as usize]));
    }
    if tens == 0 || ones > 0 {
        said.push(bent(ORDINALS[ones as usize]));
    }
    said.join(" ")
}

/// "dwa tysiące dwudziestego szóstego": only the last two digits bend.
fn polish_year(year: u32) -> String {
    let (hundreds, rest) = (year / 100 * 100, year % 100);
    match (hundreds, rest) {
        (2000, 0) => "dwutysięcznego".into(),
        (1900, 0) => "tysiąc dziewięćsetnego".into(),
        _ => format!("{} {}", polish_number(hundreds), ordinal(rest, "ego")),
    }
}

pub(crate) fn polish_date(day: u32, month: &str, year: Option<u32>, before: &str) -> String {
    let day = ordinal(day, if ["przed", "po", "między", "pomiędzy"].contains(&before) { "ym" } else { "ego" });
    match year {
        Some(year) => format!("{day} {month} {} roku", polish_year(year)),
        None => format!("{day} {month}"),
    }
}

/// "zero pięć", "trzydzieści"
fn minutes(minute: u32) -> String {
    if (1..10).contains(&minute) { format!("zero {}", polish_number(minute)) } else { polish_number(minute) }
}

pub(crate) fn polish_hour(hour: u32, minute: u32) -> String {
    polish_hour_in(hour, minute, Form::Is)
}

fn polish_hour_in(hour: u32, minute: u32, form: Form) -> String {
    let end = match form {
        Form::Is => "a",
        Form::At => "ej",
        Form::Before => "ą",
    };
    match (hour, minute, form) {
        (0, 0, Form::Is) => "północ".into(),
        (0, 0, Form::At) => "północy".into(),
        (_, 0, _) => ordinal(hour, end),
        _ => format!("{} {}", ordinal(hour, end), minutes(minute)),
    }
}

/// "dwie sekundy": the number has the gender of the word.
fn of_seconds(second: u32) -> String {
    let said = polish_number(second);
    match said.strip_suffix("dwa") {
        Some(tens) => format!("{tens}dwie"),
        None if second == 1 => "jedna".into(),
        None => said,
    }
}

pub(crate) fn english_date(day: u32, month: &str, year: Option<u32>, _: &str) -> String {
    year.map_or_else(|| format!("{month} {day}"), |year| format!("{month} {day}, {year}"))
}

/// Below sixty.
fn english_number(number: u32) -> String {
    const SMALL: [&str; 20] = [
        "zero",
        "one",
        "two",
        "three",
        "four",
        "five",
        "six",
        "seven",
        "eight",
        "nine",
        "ten",
        "eleven",
        "twelve",
        "thirteen",
        "fourteen",
        "fifteen",
        "sixteen",
        "seventeen",
        "eighteen",
        "nineteen",
    ];
    const TENS: [&str; 6] = ["", "", "twenty", "thirty", "forty", "fifty"];
    match (number / 10, number % 10) {
        (0 | 1, _) => SMALL[number as usize].into(),
        (tens, 0) => TENS[tens as usize].into(),
        (tens, ones) => format!("{}-{}", TENS[tens as usize], SMALL[ones as usize]),
    }
}

/// "two thirty PM": of "17:00" the voice makes no word, and of "2:30 PM" it swallows the hour now and then.
pub(crate) fn english_hour(hour: u32, minute: u32) -> String {
    let (said, half) = match hour {
        0 => (12, " AM"),
        1..=12 => (hour, ""),
        _ => (hour - 12, " PM"),
    };
    let said = english_number(said);
    match (hour, minute) {
        (0, 0) => "midnight".into(),
        (1..=12, 0) => format!("{said} o'clock"),
        (_, 0) => format!("{said}{half}"),
        (_, 1..=9) => format!("{said} oh {}{half}", english_number(minute)),
        _ => format!("{said} {}{half}", english_number(minute)),
    }
}

/// Below a hundred, as it stands before "hundert", "te" and the like.
fn german_number(number: u32) -> String {
    const SMALL: [&str; 20] = [
        "",
        "ein",
        "zwei",
        "drei",
        "vier",
        "fünf",
        "sechs",
        "sieben",
        "acht",
        "neun",
        "zehn",
        "elf",
        "zwölf",
        "dreizehn",
        "vierzehn",
        "fünfzehn",
        "sechzehn",
        "siebzehn",
        "achtzehn",
        "neunzehn",
    ];
    const TENS: [&str; 10] = ["", "", "zwanzig", "dreißig", "vierzig", "fünfzig", "sechzig", "siebzig", "achtzig", "neunzig"];
    let (tens, ones) = (TENS[(number / 10) as usize], SMALL[(number % 10) as usize]);
    match number {
        0..20 => SMALL[number as usize].into(),
        _ if ones.is_empty() => tens.into(),
        _ => format!("{ones}und{tens}"),
    }
}

/// "fünfzehnten", and "der fünfzehnte". The voice swallows a part of the year behind it, so that is written out too.
pub(crate) fn german_date(day: u32, month: &str, year: Option<u32>, before: &str) -> String {
    let mut said = match day {
        1 => "erste".into(),
        3 => "dritte".into(),
        7 => "siebte".into(),
        8 => "achte".into(),
        _ => format!("{}{}", german_number(day), if day < 20 { "te" } else { "ste" }),
    };
    if before != "der" {
        said.push('n');
    }
    let Some(year) = year else { return format!("{said} {month}") };
    let hundreds = if year < 2000 { "neunzehnhundert" } else { "zweitausend" };
    let end = if year % 100 == 1 { "s" } else { "" };
    format!("{said} {month} {hundreds}{}{end}", german_number(year % 100))
}

pub(crate) fn german_hour(hour: u32, minute: u32) -> String {
    let hour = if hour == 1 { "ein".to_string() } else { hour.to_string() };
    if minute == 0 { format!("{hour} Uhr") } else { format!("{hour} Uhr {minute}") }
}

pub(crate) fn spanish_date(day: u32, month: &str, year: Option<u32>, _: &str) -> String {
    year.map_or_else(|| format!("{day} de {month}"), |year| format!("{day} de {month} de {year}"))
}

/// "la una", "las veintiuna"
pub(crate) fn spanish_hour(hour: u32, minute: u32) -> String {
    let said = match hour {
        1 => "una".to_string(),
        21 => "veintiuna".to_string(),
        _ => hour.to_string(),
    };
    match (hour, minute) {
        (1, 0) => said,
        (_, 0) => format!("{said} horas"),
        _ => format!("{said} y {minute}"),
    }
}

pub(crate) fn french_date(day: u32, month: &str, year: Option<u32>, _: &str) -> String {
    let day = if day == 1 { "premier".to_string() } else { day.to_string() };
    year.map_or_else(|| format!("{day} {month}"), |year| format!("{day} {month} {year}"))
}

pub(crate) fn french_hour(hour: u32, minute: u32) -> String {
    const HOURS: [&str; 24] = [
        "zéro",
        "une",
        "deux",
        "trois",
        "quatre",
        "cinq",
        "six",
        "sept",
        "huit",
        "neuf",
        "dix",
        "onze",
        "douze",
        "treize",
        "quatorze",
        "quinze",
        "seize",
        "dix-sept",
        "dix-huit",
        "dix-neuf",
        "vingt",
        "vingt et une",
        "vingt-deux",
        "vingt-trois",
    ];
    let said = format!("{} heure{}", HOURS[hour as usize], if hour < 2 { "" } else { "s" });
    if minute == 0 { said } else { format!("{said} {minute}") }
}

pub(crate) fn portuguese_date(day: u32, month: &str, year: Option<u32>, before: &str) -> String {
    let said = spanish_date(day, month, year, before);
    if day == 1 { said.replacen('1', "primeiro", 1) } else { said }
}

pub(crate) fn portuguese_hour(hour: u32, minute: u32) -> String {
    let said = match hour {
        1 => "uma hora".to_string(),
        2 => "duas horas".to_string(),
        21 => "vinte e uma horas".to_string(),
        22 => "vinte e duas horas".to_string(),
        _ => format!("{hour} horas"),
    };
    if minute == 0 { said } else { format!("{said} e {minute}") }
}
