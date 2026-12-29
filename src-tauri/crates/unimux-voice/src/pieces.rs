//! A text cut where one takes a breath. The voice cannot be stopped inside of a piece, so none is long.

/// The longest piece, in characters: some 10 seconds of speech, made in 2 or 3.
const LONGEST: usize = 160;

/// Whole sentences together up to [`LONGEST`]; a longer sentence is cut at a comma, else between two words.
pub(crate) fn chunks(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut now = String::new();
    for sentence in sentences(text) {
        if !now.is_empty() && now.chars().count() + 1 + sentence.chars().count() > LONGEST {
            out.push(std::mem::take(&mut now));
        }
        if !now.is_empty() {
            now.push(' ');
        }
        now.push_str(&sentence);
        while now.chars().count() > LONGEST {
            let limit = now.char_indices().nth(LONGEST).map_or(now.len(), |(at, _)| at);
            let head = &now[..limit];
            // Not a crumb in front of a comma.
            let comma = head.rfind(", ").map(|at| at + 1).filter(|at| *at > limit / 3);
            let at = comma.or_else(|| head.rfind(' ')).unwrap_or(limit);
            let rest = now[at..].trim_start().to_string();
            now.truncate(at);
            out.push(std::mem::replace(&mut now, rest));
        }
    }
    if !now.is_empty() {
        out.push(now);
    }
    out
}

/// A sentence ends with its sign when a capital letter or a number follows: "np. to" goes on.
fn sentences(text: &str) -> Vec<String> {
    let mut out: Vec<Vec<&str>> = vec![Vec::new()];
    let words: Vec<&str> = text.split_whitespace().collect();
    for (i, word) in words.iter().enumerate() {
        out.last_mut().expect("there is always one").push(word);
        let goes_on = words.get(i + 1).is_none_or(|next| next.starts_with(char::is_lowercase));
        if word.ends_with(['.', '!', '?', ':']) && !goes_on {
            out.push(Vec::new());
        }
    }
    out.iter().filter(|words| !words.is_empty()).map(|words| words.join(" ")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sentences_stay_whole_and_short_ones_together() {
        assert_eq!(
            chunks("Gotowe. Zmieniłem dwa pliki, np. ten z ustawieniami."),
            ["Gotowe. Zmieniłem dwa pliki, np. ten z ustawieniami."]
        );
        let sentence = "To jest zdanie, które ma mniej więcej osiemdziesiąt znaków i mówi o niczym ważnym.";
        assert_eq!(chunks(&[sentence; 3].join(" ")), [sentence; 3]);
        assert!(chunks("").is_empty() && chunks("  ").is_empty());
    }

    #[test]
    fn a_long_sentence_is_cut_at_a_comma_and_nothing_is_lost() {
        let long = "Zmieniłem sposób zapisu stanu, żeby plik nigdy nie był pusty, a po awarii program czyta kopię, która powstaje przy każdym zapisie, i mówi o tym na ekranie dopiero wtedy, gdy czegoś brakuje";
        let parts = chunks(long);
        assert!(parts.len() == 2 && parts[0].ends_with(','), "{parts:?}");
        assert_eq!(parts.join(" "), long);
        let words = "słowo ".repeat(100);
        let parts = chunks(&words);
        assert!(parts.iter().all(|part| part.chars().count() <= LONGEST && !part.contains("  ")));
        assert_eq!(parts.join(" "), words.trim());
        assert_eq!(chunks(&"ź".repeat(400)).iter().map(|part| part.chars().count()).collect::<Vec<_>>(), [160, 160, 80]);
    }
}
