//! The texts of the limit warnings and the automatic-switch notices (`limitNoticeText` of src/shared/limitAlerts.ts,
//! `resetClock` / `autoSwitchText` of src/shared/autoSwitch.ts).
//!
//! 1.1.4 formatted the reset time with `toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })` and the day
//! with `toLocaleDateString(language, { weekday: 'short', day: 'numeric', month: 'numeric' })`. The app has exactly six
//! languages, so the CLDR patterns of those two calls are written out here instead of pulling a date-format engine in; the
//! table matches Node 26 / ICU 78 (`notice_text::tests::matches_node_intl`, strings taken from Node).

use crate::auto_switch::{Dead, NoticeKind, SwitchNotice};
use crate::limit_alerts::LimitNotice;
use crate::localtime::local_fields;
use crate::usage::types::{Provider, WindowId};
use unimux_core::i18n::translate;

const TITLE: &str = "Konta i limity";

/// Short weekday names (Sunday first, like `getDay`) per language.
fn weekdays(language: &str) -> [&'static str; 7] {
    match language {
        "en" => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
        "de" => ["So.", "Mo.", "Di.", "Mi.", "Do.", "Fr.", "Sa."],
        "es" => ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"],
        "fr" => ["dim.", "lun.", "mar.", "mer.", "jeu.", "ven.", "sam."],
        "pt" => ["dom.", "seg.", "ter.", "qua.", "qui.", "sex.", "sáb."],
        _ => ["niedz.", "pon.", "wt.", "śr.", "czw.", "pt.", "sob."],
    }
}

/// `toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })` in the OS time zone.
pub fn locale_time(ms: f64, language: &str) -> String {
    let t = local_fields(ms);
    if language == "en" {
        let h12 = match t.hour % 12 {
            0 => 12,
            h => h,
        };
        return format!("{h12:02}:{:02} {}", t.minute, if t.hour < 12 { "AM" } else { "PM" });
    }
    format!("{:02}:{:02}", t.hour, t.minute)
}

/// `toLocaleDateString(language, { weekday: 'short', day: 'numeric', month: 'numeric' })` in the OS time zone.
pub fn locale_short_date(ms: f64, language: &str) -> String {
    let t = local_fields(ms);
    let wd = weekdays(language)[t.weekday as usize % 7];
    let (d, m) = (t.day, t.month);
    match language {
        "en" => format!("{wd}, {m}/{d}"),
        "de" => format!("{wd}, {d}.{m}."),
        "es" => format!("{wd}, {d}/{m}"),
        "fr" => format!("{wd} {d:02}/{m:02}"),
        "pt" => format!("{wd}, {d:02}/{m:02}"),
        _ => format!("{wd}, {d}.{m}"),
    }
}

/// Names of the months as they stand in a date, per language.
fn months(language: &str) -> [&'static str; 12] {
    match language {
        "en" => [
            "January",
            "February",
            "March",
            "April",
            "May",
            "June",
            "July",
            "August",
            "September",
            "October",
            "November",
            "December",
        ],
        "de" => [
            "Januar",
            "Februar",
            "März",
            "April",
            "Mai",
            "Juni",
            "Juli",
            "August",
            "September",
            "Oktober",
            "November",
            "Dezember",
        ],
        "es" => [
            "enero",
            "febrero",
            "marzo",
            "abril",
            "mayo",
            "junio",
            "julio",
            "agosto",
            "septiembre",
            "octubre",
            "noviembre",
            "diciembre",
        ],
        "fr" => [
            "janvier",
            "février",
            "mars",
            "avril",
            "mai",
            "juin",
            "juillet",
            "août",
            "septembre",
            "octobre",
            "novembre",
            "décembre",
        ],
        "pt" => [
            "janeiro",
            "fevereiro",
            "março",
            "abril",
            "maio",
            "junho",
            "julho",
            "agosto",
            "setembro",
            "outubro",
            "novembro",
            "dezembro",
        ],
        _ => [
            "stycznia",
            "lutego",
            "marca",
            "kwietnia",
            "maja",
            "czerwca",
            "lipca",
            "sierpnia",
            "września",
            "października",
            "listopada",
            "grudnia",
        ],
    }
}

/// `toLocaleDateString(language, { day: 'numeric', month: 'long' })` in the OS time zone.
pub fn locale_day(ms: f64, language: &str) -> String {
    let t = local_fields(ms);
    let (d, month) = (t.day, months(language)[(t.month as usize + 11) % 12]);
    match language {
        "en" => format!("{month} {d}"),
        "de" => format!("{d}. {month}"),
        "es" | "pt" => format!("{d} de {month}"),
        _ => format!("{d} {month}"),
    }
}

/// `toDateString()` equality in the OS time zone.
fn same_local_day(a_ms: f64, b_ms: f64) -> bool {
    local_fields(a_ms).same_day(&local_fields(b_ms))
}

/// `(email || 'Claude' / 'Codex').slice(0, 60)` (UTF-16 units; a cut surrogate pair is dropped).
fn name_of(email: Option<&str>, provider: Provider) -> String {
    let name = email.filter(|e| !e.is_empty()).unwrap_or(match provider {
        Provider::Claude => "Claude",
        Provider::Codex => "Codex",
    });
    let mut units = 0;
    let mut out = String::new();
    for c in name.chars() {
        units += c.len_utf16();
        if units > 60 {
            break;
        }
        out.push(c);
    }
    out
}

/// `String(n)` for the percent (whole numbers in practice).
fn number(n: f64) -> String {
    crate::js::num(n).to_string()
}

/// `percentLeft`: every place shows what is left of a limit; the app counts, compares and saves what is used.
fn left(used: Option<f64>) -> String {
    number(100.0 - used.unwrap_or(0.0).clamp(0.0, 100.0).round())
}

/// `limitPhrase`: the limit a sentence speaks of.
fn limit_phrase(window: WindowId) -> &'static str {
    match window {
        WindowId::SevenDay => "limitu 7 dni",
        WindowId::FiveHour => "limitu 5 godzin",
    }
}

/// `limitNoticeText`: title and body of a limit warning.
pub fn limit_notice_text(notice: &LimitNotice, language: &str, now_ms: f64) -> (String, String) {
    let tr = |key: &str, params: &[(&str, &str)]| translate(language, key, params);
    let account = name_of(notice.email.as_deref(), notice.provider);
    if notice.reset {
        let title = match notice.window {
            WindowId::SevenDay => "Limit 7 dni znowu dostępny",
            WindowId::FiveHour => "Limit 5 godzin znowu dostępny",
        };
        return (tr(title, &[]), tr("Konto {account}", &[("account", &account)]));
    }
    let limit = tr(limit_phrase(notice.window), &[]);
    let title = tr("Zostało {percent}% {limit}", &[("percent", &left(notice.percent)), ("limit", &limit)]);
    let at = notice.resets_at * 1000.0;
    let time = locale_time(at, language);
    if same_local_day(at, now_ms) {
        return (title, tr("Konto {account}, reset o {time}", &[("account", &account), ("time", &time)]));
    }
    let date = locale_short_date(at, language);
    (title, tr("Konto {account}, reset {date} o {time}", &[("account", &account), ("date", &date), ("time", &time)]))
}

/// `resetClock`: "21:00", or "pt., 7.11 o 21:00"-like for another day.
pub fn reset_clock(resets_at: f64, language: &str, now_ms: f64) -> String {
    let at = resets_at * 1000.0;
    let time = locale_time(at, language);
    if same_local_day(at, now_ms) {
        return time;
    }
    let date = locale_short_date(at, language);
    translate(language, "{date} o {time}", &[("date", &date), ("time", &time)])
}

/// `autoSwitchText`: what the notifications and the panel say about a switch, an offer, no room anywhere or a failure.
pub fn auto_switch_text(event: &SwitchNotice, language: &str, now_ms: f64) -> (String, String) {
    let tr = |key: &str, params: &[(&str, &str)]| translate(language, key, params);
    let title = tr(TITLE, &[]);
    let to = name_of(event.to_email.as_deref(), event.provider);
    let from = name_of(event.from_email.as_deref(), event.provider);
    let limit = tr(limit_phrase(event.window.unwrap_or(WindowId::FiveHour)), &[]);
    let percent = left(event.percent);
    let p = [("to", to.as_str()), ("from", from.as_str()), ("limit", limit.as_str()), ("percent", percent.as_str())];
    let body = match event.kind {
        NoticeKind::Switched => tr("Przełączono na {to}. Na koncie {from} zostało {percent}% {limit}.", &p),
        NoticeKind::Returned => tr("Wrócono na konto podstawowe {to}: jego limit znowu jest dostępny", &p),
        NoticeKind::Offer => tr("Na koncie {from} zostało {percent}% {limit}. Przełączyć na {to}?", &p),
        NoticeKind::ReturnOffer => tr("Limit konta podstawowego {to} znowu jest dostępny. Wrócić na nie?", &p),
        NoticeKind::Exhausted => {
            let when = match event.resets_at {
                Some(r) if r != 0.0 => reset_clock(r, language, now_ms),
                _ => String::new(),
            };
            let group = event.group.as_deref().unwrap_or_default();
            let q = [("to", to.as_str()), ("time", when.as_str()), ("group", group)];
            match (event.target_only, when.is_empty()) {
                (true, false) => tr("Na wybranym koncie {to} też kończy się limit, reset {time}. Konto zostaje bez zmian.", &q),
                (true, true) => tr("Wybrane konto {to} nie może teraz przejąć pracy. Konto zostaje bez zmian.", &q),
                (false, false) if !group.is_empty() => {
                    tr("Grupa {group}: na wszystkich kontach kończy się limit. Najbliższy reset: {to} o {time}.", &q)
                }
                (false, false) => tr("Na wszystkich kontach kończy się limit. Najbliższy reset: {to} o {time}.", &q),
                (false, true) => tr("Na wszystkich kontach kończy się limit. Konto zostaje bez zmian.", &[]),
            }
        }
        NoticeKind::Failed => tr("Nie udało się przełączyć na {to}. Konto zostaje bez zmian.", &p),
        NoticeKind::Escaped | NoticeKind::EscapeOffer => {
            let room = number(event.room.unwrap_or(0.0));
            let q = [("to", to.as_str()), ("room", room.as_str())];
            if event.kind == NoticeKind::Escaped {
                tr("Na wszystkich kontach kończy się limit. Przełączono na {to}, tam zostało najwięcej: {room}%.", &q)
            } else {
                tr("Na wszystkich kontach kończy się limit. Najwięcej zostało na {to}: {room}%. Przełączyć?", &q)
            }
        }
        NoticeKind::DeadSwitched | NoticeKind::DeadOffer => {
            let lapsed = event.dead == Some(Dead::Lapsed);
            match (event.kind == NoticeKind::DeadSwitched, lapsed) {
                (true, true) => tr("Konto {from} nie działa (subskrypcja wygasła) - przełączono na {to}.", &p),
                (true, false) => tr("Konto {from} nie działa (odmowa dostępu) - przełączono na {to}.", &p),
                (false, true) => tr("Konto {from} nie działa (subskrypcja wygasła). Przełączyć na {to}?", &p),
                (false, false) => tr("Konto {from} nie działa (odmowa dostępu). Przełączyć na {to}?", &p),
            }
        }
        NoticeKind::StaleSwitched => tr("Limity konta {from} nie dają się odczytać (HTTP 429) - przełączono na {to}.", &p),
        NoticeKind::StaleOffer => tr("Limity konta {from} nie dają się odczytać (HTTP 429). Przełączyć na {to}?", &p),
        NoticeKind::SpreadSwitched
        | NoticeKind::SpreadOffer
        | NoticeKind::RegularSwitched
        | NoticeKind::RegularOffer
        | NoticeKind::GroupStarted => {
            let room = number(event.room.unwrap_or(0.0));
            let group = event.group.as_deref().unwrap_or_default();
            let q = [("group", group), ("to", to.as_str()), ("room", room.as_str())];
            let key = match event.kind {
                NoticeKind::SpreadSwitched => "Grupa {group}: przełączono na {to}, tam zostało więcej ({room}%).",
                NoticeKind::SpreadOffer => "Grupa {group}: na {to} zostało więcej ({room}%). Przełączyć?",
                NoticeKind::RegularSwitched => "Grupa {group}: wrócono z konta rezerwowego na {to}.",
                NoticeKind::RegularOffer => "Grupa {group}: limit na {to} się odnowił. Wrócić z konta rezerwowego?",
                _ => "Grupa {group}: przełączono na {to}.",
            };
            tr(key, &q)
        }
    };
    (title, body)
}

/// The offer button: "Przełącz na {to}".
pub fn switch_button_text(event: &SwitchNotice, language: &str) -> String {
    translate(language, "Przełącz na {to}", &[("to", &name_of(event.to_email.as_deref(), event.provider))])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::localtime::{days_from_civil, local_to_utc};

    /// A local wall-clock time as epoch ms (what `new Date(y, m - 1, d, h, min)` gives).
    fn local(y: i64, m: u32, d: u32, h: u32, min: u32) -> f64 {
        let wall = (days_from_civil(y, i64::from(m), i64::from(d)) * 86_400_000) as f64 + f64::from(h * 3600 + min * 60) * 1000.0;
        local_to_utc(wall)
    }

    #[test]
    fn matches_node_intl() {
        // Node 26 (ICU 78): `new Date(2026, 10, d + 1, 9, 5).toLocaleDateString(l, { weekday: 'short', day: 'numeric',
        // month: 'numeric' })` for d = 1..7, four times of 2026-01-03 and 2026-12-25.
        let expected: [(&str, [&str; 12]); 6] = [
            (
                "pl",
                [
                    "pon., 2.11",
                    "wt., 3.11",
                    "śr., 4.11",
                    "czw., 5.11",
                    "pt., 6.11",
                    "sob., 7.11",
                    "niedz., 8.11",
                    "00:07",
                    "09:07",
                    "12:07",
                    "21:30",
                    "pt., 25.12",
                ],
            ),
            (
                "en",
                [
                    "Mon, 11/2",
                    "Tue, 11/3",
                    "Wed, 11/4",
                    "Thu, 11/5",
                    "Fri, 11/6",
                    "Sat, 11/7",
                    "Sun, 11/8",
                    "12:07 AM",
                    "09:07 AM",
                    "12:07 PM",
                    "09:30 PM",
                    "Fri, 12/25",
                ],
            ),
            (
                "de",
                [
                    "Mo., 2.11.",
                    "Di., 3.11.",
                    "Mi., 4.11.",
                    "Do., 5.11.",
                    "Fr., 6.11.",
                    "Sa., 7.11.",
                    "So., 8.11.",
                    "00:07",
                    "09:07",
                    "12:07",
                    "21:30",
                    "Fr., 25.12.",
                ],
            ),
            (
                "es",
                [
                    "lun, 2/11",
                    "mar, 3/11",
                    "mié, 4/11",
                    "jue, 5/11",
                    "vie, 6/11",
                    "sáb, 7/11",
                    "dom, 8/11",
                    "00:07",
                    "09:07",
                    "12:07",
                    "21:30",
                    "vie, 25/12",
                ],
            ),
            (
                "fr",
                [
                    "lun. 02/11",
                    "mar. 03/11",
                    "mer. 04/11",
                    "jeu. 05/11",
                    "ven. 06/11",
                    "sam. 07/11",
                    "dim. 08/11",
                    "00:07",
                    "09:07",
                    "12:07",
                    "21:30",
                    "ven. 25/12",
                ],
            ),
            (
                "pt",
                [
                    "seg., 02/11",
                    "ter., 03/11",
                    "qua., 04/11",
                    "qui., 05/11",
                    "sex., 06/11",
                    "sáb., 07/11",
                    "dom., 08/11",
                    "00:07",
                    "09:07",
                    "12:07",
                    "21:30",
                    "sex., 25/12",
                ],
            ),
        ];
        for (lang, want) in expected {
            let mut got: Vec<String> = (1..=7).map(|d| locale_short_date(local(2026, 11, d + 1, 9, 5), lang)).collect();
            for (h, m) in [(0, 7), (9, 7), (12, 7), (21, 30)] {
                got.push(locale_time(local(2026, 1, 3, h, m), lang));
            }
            got.push(locale_short_date(local(2026, 12, 25, 21, 30), lang));
            assert_eq!(got, want, "{lang}");
        }
    }

    #[test]
    fn days_with_their_month_match_node_intl() {
        // Node 26 (ICU 78): `new Date(2027, m, m ? m + 9 : 1).toLocaleDateString(l, { day: 'numeric', month: 'long' })`.
        let expected = [
            (
                "pl",
                "1 stycznia, 10 lutego, 11 marca, 12 kwietnia, 13 maja, 14 czerwca, 15 lipca, 16 sierpnia, 17 września, \
                 18 października, 19 listopada, 20 grudnia",
            ),
            (
                "en",
                "January 1, February 10, March 11, April 12, May 13, June 14, July 15, August 16, September 17, October 18, \
                 November 19, December 20",
            ),
            (
                "de",
                "1. Januar, 10. Februar, 11. März, 12. April, 13. Mai, 14. Juni, 15. Juli, 16. August, 17. September, \
                 18. Oktober, 19. November, 20. Dezember",
            ),
            (
                "es",
                "1 de enero, 10 de febrero, 11 de marzo, 12 de abril, 13 de mayo, 14 de junio, 15 de julio, 16 de agosto, \
                 17 de septiembre, 18 de octubre, 19 de noviembre, 20 de diciembre",
            ),
            (
                "fr",
                "1 janvier, 10 février, 11 mars, 12 avril, 13 mai, 14 juin, 15 juillet, 16 août, 17 septembre, 18 octobre, \
                 19 novembre, 20 décembre",
            ),
            (
                "pt",
                "1 de janeiro, 10 de fevereiro, 11 de março, 12 de abril, 13 de maio, 14 de junho, 15 de julho, \
                 16 de agosto, 17 de setembro, 18 de outubro, 19 de novembro, 20 de dezembro",
            ),
        ];
        for (language, want) in expected {
            let day = |m: u32| locale_day(local(2027, m, if m == 1 { 1 } else { m + 8 }, 12, 0), language);
            assert_eq!((1..=12).map(day).collect::<Vec<_>>().join(", "), want, "{language}");
        }
    }

    #[test]
    fn limit_and_switch_texts() {
        let now = local(2026, 11, 6, 10, 0);
        let same_day = local(2026, 11, 6, 21, 0) / 1000.0;
        let next_day = local(2026, 11, 7, 21, 0) / 1000.0;
        let n = LimitNotice {
            reset: false,
            provider: Provider::Claude,
            email: Some("support@example.com".into()),
            window: WindowId::FiveHour,
            percent: Some(82.0),
            resets_at: same_day,
        };
        assert_eq!(
            limit_notice_text(&n, "pl", now),
            ("Zostało 18% limitu 5 godzin".into(), "Konto support@example.com, reset o 21:00".into())
        );
        let later = LimitNotice { resets_at: next_day, window: WindowId::SevenDay, email: None, ..n.clone() };
        assert_eq!(
            limit_notice_text(&later, "pl", now),
            ("Zostało 18% limitu 7 dni".into(), "Konto Claude, reset sob., 7.11 o 21:00".into())
        );
        let reset = LimitNotice { reset: true, ..n };
        assert_eq!(
            limit_notice_text(&reset, "pl", now),
            ("Limit 5 godzin znowu dostępny".into(), "Konto support@example.com".into())
        );
        // Whole percents, rounded like the ring's: 100 - Math.round(used).
        assert_eq!([None, Some(0.4), Some(89.5), Some(99.6), Some(130.0)].map(left), ["100", "100", "10", "0", "0"]);

        let mut e = SwitchNotice::new(NoticeKind::Exhausted, Provider::Codex);
        e.to_email = Some("b@x.io".into());
        e.resets_at = Some(same_day);
        assert_eq!(
            auto_switch_text(&e, "pl", now).1,
            "Na wszystkich kontach kończy się limit. Najbliższy reset: b@x.io o 21:00."
        );
        e.resets_at = None;
        assert_eq!(auto_switch_text(&e, "pl", now).1, "Na wszystkich kontach kończy się limit. Konto zostaje bez zmian.");
        let mut s = SwitchNotice::new(NoticeKind::Switched, Provider::Claude);
        s.from_email = Some("a@x.io".into());
        s.window = Some(WindowId::FiveHour);
        s.percent = Some(95.0);
        assert_eq!(auto_switch_text(&s, "pl", now).1, "Przełączono na Claude. Na koncie a@x.io zostało 5% limitu 5 godzin.");
        assert_eq!(switch_button_text(&s, "pl"), "Przełącz na Claude");
        let mut x = SwitchNotice::new(NoticeKind::EscapeOffer, Provider::Claude);
        x.to_email = Some("b@x.io".into());
        x.room = Some(4.0);
        assert_eq!(
            auto_switch_text(&x, "pl", now).1,
            "Na wszystkich kontach kończy się limit. Najwięcej zostało na b@x.io: 4%. Przełączyć?"
        );
        x.kind = NoticeKind::Escaped;
        assert_eq!(
            auto_switch_text(&x, "en", now).1,
            "Every account is close to its limit. Switched to b@x.io, which has the most left: 4%."
        );
        let mut d = SwitchNotice::new(NoticeKind::DeadSwitched, Provider::Claude);
        d.from_email = Some("a@x.io".into());
        d.to_email = Some("b@x.io".into());
        d.dead = Some(Dead::Lapsed);
        assert_eq!(auto_switch_text(&d, "pl", now).1, "Konto a@x.io nie działa (subskrypcja wygasła) - przełączono na b@x.io.");
        d.kind = NoticeKind::DeadOffer;
        d.dead = Some(Dead::Forbidden);
        assert_eq!(auto_switch_text(&d, "pl", now).1, "Konto a@x.io nie działa (odmowa dostępu). Przełączyć na b@x.io?");
        d.kind = NoticeKind::StaleSwitched;
        d.dead = None;
        assert_eq!(
            auto_switch_text(&d, "pl", now).1,
            "Limity konta a@x.io nie dają się odczytać (HTTP 429) - przełączono na b@x.io."
        );
        assert_eq!(auto_switch_text(&d, "en", now).1, "The limits of a@x.io cannot be read (HTTP 429) - switched to b@x.io.");
        d.kind = NoticeKind::StaleOffer;
        assert_eq!(
            auto_switch_text(&d, "pl", now).1,
            "Limity konta a@x.io nie dają się odczytać (HTTP 429). Przełączyć na b@x.io?"
        );
        assert_eq!(NoticeKind::StaleOffer.accepted(), NoticeKind::StaleSwitched);
        assert!(NoticeKind::StaleOffer.is_offer() && !NoticeKind::StaleSwitched.is_offer());
        assert_eq!(name_of(Some(&"x".repeat(80)), Provider::Claude).len(), 60);
    }
}
