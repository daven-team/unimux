//! Texts that agents typed and that may be codes, wherever a window shows them again: one rule for the words that go on to the
//! agent, the chat and the log, and for what a picture must not show.

/// So long, or this long with a digit in it, a text is no part of another word by chance.
const LONG: usize = 12;
const LONG_WITH_DIGIT: usize = 6;

/// A text as a window is told: in one line, with other quotes.
pub fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").replace('"', "'")
}

/// `text` with `mask` in place of each of `codes`; None when there is none in it. A short one counts only where it stands alone:
/// 100 is no part of 2100.
pub fn without(text: &str, codes: &[String], mask: &str) -> Option<String> {
    let mut codes: Vec<&str> = codes.iter().map(String::as_str).filter(|code| text.contains(code)).collect();
    // The long ones first: one may stand in another.
    codes.sort_by_key(|code| std::cmp::Reverse(code.len()));
    let mut out = text.to_string();
    let mut has_any = false;
    for code in codes {
        if let Some(next) = without_one(&out, code, mask) {
            (out, has_any) = (next, true);
        }
    }
    has_any.then_some(out)
}

fn without_one(text: &str, code: &str, mask: &str) -> Option<String> {
    let (mut out, mut from, mut at) = (String::new(), 0, 0);
    while let Some(start) = text[at..].find(code).map(|found| at + found) {
        let end = start + code.len();
        if is_alone(code, text[..start].chars().next_back(), text[end..].chars().next()) {
            out.push_str(&text[from..start]);
            out.push_str(mask);
            (from, at) = (end, end);
        } else {
            at = start + text[start..].chars().next().map_or(1, char::len_utf8);
        }
    }
    (from > 0).then(|| out + &text[from..])
}

fn is_alone(code: &str, before: Option<char>, after: Option<char>) -> bool {
    let length = code.chars().count();
    if length >= LONG || length >= LONG_WITH_DIGIT && code.chars().any(char::is_numeric) {
        return true;
    }
    let goes_on = |one: Option<char>, other: Option<char>| match (one, other) {
        (Some(one), Some(other)) => one.is_numeric() && other.is_numeric() || one.is_alphabetic() && other.is_alphabetic(),
        _ => false,
    };
    !goes_on(before, code.chars().next()) && !goes_on(code.chars().next_back(), after)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seen(text: &str, codes: &[&str]) -> Option<String> {
        without(text, &codes.iter().map(|code| code.to_string()).collect::<Vec<_>>(), "***")
    }

    #[test]
    fn a_short_text_is_hidden_only_where_it_stands_alone() {
        for (text, code) in [
            ("Suma: 2100,00 zł, w tym 1000 rabatu", "100"),
            ("Domowy adres", "dom"),
            ("kontakty", "kontakt"),
            ("x 21003 100a1 0100", "210"),
            ("nothing of it", "493817"),
        ] {
            assert_eq!(seen(text, &[code]), None, "{text}");
        }
        for (text, code, wanted) in [
            ("PIN: 100", "100", "PIN: ***"),
            ("2100 and 100 and 1000", "100", "2100 and *** and 1000"),
            ("PIN100x", "100", "PIN***x"),
            ("100100 (100)", "100", "100100 (***)"),
            ("dom Dom, dom", "dom", "*** Dom, ***"),
            // Of these nothing is chance.
            ("no1493817", "493817", "no1***"),
            ("xkorporacyjnyy", "korporacyjny", "x***y"),
            ("żółw ż", "ż", "żółw ***"),
        ] {
            assert_eq!(seen(text, &[code]).as_deref(), Some(wanted), "{text}");
        }
        assert_eq!(seen("a 493817 b 4938", &["4938", "493817"]).as_deref(), Some("a *** b ***"));
    }
}
