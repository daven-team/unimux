//! A text cut where one takes a breath. The voice cannot be stopped inside of a piece, so none is long.

/// Sentences go together up to here, in characters, and a longer one is cut at the last comma before it, else at the first
/// one behind: some 10 seconds of speech, made in about 3. So long the next words wait after an interruption, also those that a
/// permission is asked for.
const LONGEST: usize = 160;
/// A sentence without a comma to cut at is said as a whole up to here: a rest between two words sounds wrong.
const WHOLE: usize = 300;
/// Fewer characters are no piece of their own.
const CRUMB: usize = LONGEST / 3;

/// Whole sentences together up to [`LONGEST`]; a longer sentence is cut at a comma, else from [`WHOLE`] on between two words.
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
        while let Some(at) = cut(&now) {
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

/// Where a text that is too long is cut.
fn cut(text: &str) -> Option<usize> {
    let long = text.chars().count();
    if long <= LONGEST {
        return None;
    }
    // Where every comma ends that leaves no crumb, in bytes and in characters.
    let commas: Vec<(usize, usize)> = text
        .match_indices(", ")
        .map(|(at, _)| (at + 1, text[..=at].chars().count()))
        .filter(|(_, n)| (CRUMB..=WHOLE.min(long - CRUMB)).contains(n))
        .collect();
    let comma = commas.iter().rfind(|(_, n)| *n <= LONGEST).or_else(|| commas.first());
    comma.map(|(at, _)| *at).or_else(|| {
        let (limit, _) = text.char_indices().nth(WHOLE)?;
        Some(text[..limit].rfind(' ').unwrap_or(limit))
    })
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
        let sentence = "To jest zdanie, które ma mniej niż osiemdziesiąt znaków i nic nie mówi.";
        let two = [sentence; 2].join(" ");
        assert_eq!(chunks(&[sentence; 5].join(" ")), [&two, &two, sentence]);
        assert!(chunks("").is_empty() && chunks("  ").is_empty());
    }

    #[test]
    fn a_long_sentence_is_cut_at_a_comma_and_nothing_is_lost() {
        let long = "Zmieniłem sposób zapisu stanu, żeby plik nigdy nie był pusty, a po awarii program czyta kopię, która powstaje przy każdym zapisie, i mówi o tym na ekranie dopiero wtedy, gdy czegoś brakuje";
        let parts = chunks(long);
        assert!(parts.len() == 2 && parts[0].ends_with("zapisie,"), "{parts:?}");
        assert_eq!(parts.join(" "), long);
        // The first comma comes late: that is still sooner than the end.
        let late = format!("{}, {}.", "słowo ".repeat(30).trim(), "słowo ".repeat(12).trim());
        assert_eq!(chunks(&late).iter().map(|part| part.chars().count()).collect::<Vec<_>>(), [180, 72]);
        // Without a comma, or with one that would leave a crumb, it stays whole as long as it can.
        let plain = "To zdanie nie ma przecinka ".repeat(8);
        let crumb = format!("{}, i już.", plain.trim());
        assert_eq!((chunks(plain.trim()), chunks(&crumb)), (vec![plain.trim().to_string()], vec![crumb.clone()]));
        let words = "słowo ".repeat(100);
        let parts = chunks(&words);
        assert!(parts.iter().all(|part| part.chars().count() <= WHOLE && !part.contains("  ")));
        assert_eq!(parts.join(" "), words.trim());
        assert_eq!(chunks(&"ź".repeat(700)).iter().map(|part| part.chars().count()).collect::<Vec<_>>(), [300, 300, 100]);
    }
}
