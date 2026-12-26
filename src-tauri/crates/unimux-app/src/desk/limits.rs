//! When a provider answers again after a usage limit: `limitResetAt` and `limitTimeParts` of src/shared/limitReset.ts, so the
//! island says what the lists say. `test/fixtures/limit-reset.json` is read here and by vitest. Pure, but for [`of_account`].

use unimux_accounts::localtime::local_fields;
use unimux_accounts::notice_text::{locale_day, locale_time};
use unimux_accounts::usage::service::UsageState;
use unimux_chat::LimitWindow;

/// The windows of the account that a provider uses now, as the accounts hub read them.
pub fn of_account(state: &UsageState, provider: &str) -> Vec<LimitWindow> {
    let Some(card) = crate::routines::deps::card_of(state, provider) else { return vec![] };
    let window = |kind: &str, used_percent, resets_at: f64| LimitWindow {
        kind: kind.into(),
        used_percent,
        resets_at: resets_at as i64,
        label: None,
    };
    let own = card.windows.iter().map(|w| window(w.id.as_str(), w.used_percent, w.resets_at));
    own.chain(card.extra_windows.iter().map(|w| window(w.kind.as_str(), w.used_percent, w.resets_at))).collect()
}

/// The families of models a window can name; the first word of a model that is one of them is its family.
const FAMILIES: [&str; 5] = ["opus", "sonnet", "haiku", "fable", "mythos"];

fn family_of(model: &str) -> Option<&'static str> {
    let model = model.to_lowercase();
    FAMILIES.into_iter().filter_map(|family| Some((model.find(family)?, family))).min().map(|(_, family)| family)
}

/// Of a window that counts one model only.
fn model_of(window: &LimitWindow) -> Option<&'static str> {
    match window.kind.as_str() {
        "7d-opus" => Some("opus"),
        "7d-sonnet" => Some("sonnet"),
        _ => None,
    }
}

/// When a provider answers `model` again (ms): every window that is used up has to start anew. `None` when it did not say.
pub fn reset_at(windows: &[LimitWindow], now: i64, model: Option<&str>) -> Option<i64> {
    let at = |window: &LimitWindow| window.resets_at * 1_000;
    let full: Vec<&LimitWindow> = windows.iter().filter(|w| w.used_percent >= 100.0 && at(w) > now).collect();
    let family = model.and_then(family_of);
    let is_general_full = full.iter().any(|window| model_of(window).is_none());
    // Of an unknown model the window of one model is only a guess: it counts when nothing else explains the limit.
    let counts = |window: &&&LimitWindow| match (model_of(window), family) {
        (None, _) => true,
        (own, Some(_)) => own == family,
        (Some(_), None) => !is_general_full,
    };
    full.iter().filter(counts).map(|window| at(window)).max()
}

/// The time, with the day when it is not today.
pub fn time_text(at: i64, now: i64, language: &str) -> String {
    let time = locale_time(at as f64, language);
    if local_fields(at as f64).same_day(&local_fields(now as f64)) {
        return time;
    }
    format!("{}, {time}", locale_day(at as f64, language))
}

#[cfg(test)]
mod tests {
    use serde_json::Value;
    use unimux_accounts::usage::types::{ExtraWindow, ProviderUsage, Source, Status, UsageWindow, WindowId, WindowKind};
    use unimux_accounts::{localtime::local_to_utc, usage::types::Provider};

    use super::*;

    fn fixture() -> Value {
        serde_json::from_str(include_str!("../../../../../test/fixtures/limit-reset.json")).unwrap()
    }

    #[test]
    fn a_limit_ends_when_the_window_says() {
        let all = fixture();
        for case in all["resets"].as_array().unwrap() {
            let windows: Vec<LimitWindow> = serde_json::from_value(case["windows"].clone()).unwrap();
            let reset = reset_at(&windows, all["now"].as_i64().unwrap(), case["model"].as_str());
            assert_eq!(reset, case["at"].as_i64(), "{}", case["name"]);
        }
    }

    #[test]
    fn another_day_is_named() {
        // From the midnight before 2026-12-26 by the clock of the computer.
        let day = |days: i64, hour: i64| {
            let wall = 1_798_243_200_000 + (days * 24 + hour) * 3_600_000;
            local_to_utc(wall as f64) as i64
        };
        for (language, want) in fixture()["days"].as_object().unwrap() {
            let now = day(0, 12);
            assert_eq!(time_text(day(0, 13), now, language), want["today"], "{language}");
            assert_eq!(time_text(day(5, 13), now, language), want["later"], "{language}");
        }
    }

    #[test]
    fn the_account_in_use_tells_its_windows() {
        let card = |id: &str, used: f64, active: bool| {
            let mut card = ProviderUsage::new(id, Provider::Claude, Status::Ok, 1.0, Source::Live);
            card.active = active;
            card.windows = vec![UsageWindow { id: WindowId::FiveHour, used_percent: used, resets_at: 9.0 }];
            card.extra_windows = vec![ExtraWindow { kind: WindowKind::SevenDayOpus, used_percent: 100.0, resets_at: 8.0 }];
            card
        };
        let state =
            UsageState { providers: vec![card("claude:x", 10.0, false), card("claude:y", 100.0, true)], ..Default::default() };
        let told: Vec<(String, f64, i64)> =
            of_account(&state, "claude").into_iter().map(|w| (w.kind, w.used_percent, w.resets_at)).collect();
        assert_eq!(told, [("5h".into(), 100.0, 9), ("7d-opus".into(), 100.0, 8)]);
        assert!(of_account(&state, "codex").is_empty() && of_account(&state, "gemini").is_empty());
    }
}
