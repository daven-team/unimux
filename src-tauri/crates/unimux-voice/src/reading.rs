//! How a text is written for the voice. It reads plain sentences well, with numbers, prices and percents; dates, names of
//! files, versions and short forms like "JWT" come out as nonsense. So they are written here the way somebody would say
//! them, in the language of the answer. What an answer leaves out as a whole (code, tables) is up to the page.

use crate::dates::{Form, said_at};
use crate::words::{Count, SPELLED, UNITS, When, Words, form_of, words_of};

/// The whole number and the decimals of `written`; None for a date, an hour or whatever else is no single number.
fn parts<'a>(written: &'a str, words: &Words) -> Option<(u32, Option<&'a str>)> {
    let is_digits = |text: &str| !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
    let decimal = words.decimal.0;
    let (whole, part) = match written.rsplit_once(decimal) {
        Some((whole, part)) if part.len() <= 2 && is_digits(part) => (whole, Some(part)),
        _ => (written, None),
    };
    let groups: Vec<&str> = whole.split([' ', if decimal == ',' { '.' } else { ',' }]).collect();
    let is_single = groups.len() == 1;
    if !is_single {
        let is_sure = words.has_groups || groups.len() > 2 || whole.contains(' ');
        if !is_sure || groups[0].len() > 3 || groups[1..].iter().any(|group| group.len() != 3) {
            return None;
        }
    }
    let digits = groups.concat();
    // More digits together are the number of something, not how much of it.
    let most = if is_single { 1_000_000 } else { 1_000_000_000 };
    if !is_digits(&digits) || (digits.len() > 1 && digits.starts_with('0')) {
        return None;
    }
    digits.parse().ok().filter(|n| *n < most).map(|n| (n, part))
}

/// A number without letters. Prices are read well as they are, and so are years.
fn number(written: &str, words: &Words) -> String {
    let same = written.to_string();
    let Some((whole, part)) = parts(written, words) else { return same };
    let is_year = part.is_none() && written.len() == 4 && (written.starts_with("19") || written.starts_with("20"));
    let said = match &words.count {
        _ if is_year => return same,
        Count::Words(say) if whole >= 1000 || part.is_some() => say(whole),
        Count::Big { thousand, million } if whole >= 1000 => {
            let mut said = Vec::new();
            for (count, [one, more]) in [(whole / 1_000_000, million), (whole / 1000 % 1000, thousand)] {
                match count {
                    0 => {}
                    1 => said.push(one.to_string()),
                    _ => said.push(format!("{count} {more}")),
                }
            }
            if whole % 1000 > 0 {
                said.push((whole % 1000).to_string());
            }
            said.join(" ")
        }
        _ => return same,
    };
    let Some(part) = part else { return said };
    let part = match (&words.count, part.strip_prefix('0')) {
        (Count::Words(say), Some(rest)) if !rest.is_empty() => format!("{} {}", say(0), say(rest.parse().unwrap_or(0))),
        (Count::Words(say), _) => say(part.parse().unwrap_or(0)),
        _ => part.to_string(),
    };
    format!("{said} {} {part}", words.decimal.1)
}

/// A number with what belongs to it: "+5", "95%", "$20", "1250ms". The voice says neither a minus nor most of the units.
fn amount(core: &str, words: &Words) -> Option<String> {
    let (before, rest) = match core.strip_prefix(['+', '-', '\u{2212}']) {
        Some(rest) => (words.signs[usize::from(!core.starts_with('+'))], rest),
        None => ("", core),
    };
    let unit = words.units.iter().find(|(sign, _)| rest.starts_with(sign));
    let rest = unit.map_or(rest, |(sign, _)| &rest[sign.len()..]);
    let end = rest.rfind(|c: char| c.is_ascii_digit())? + 1;
    let (written, after) = rest.split_at(end);
    if !written.starts_with(|c: char| c.is_ascii_digit()) || written.chars().any(char::is_alphabetic) {
        return None;
    }
    let mut said = number(written, words);
    if let Some((_, forms)) = unit.filter(|_| after.is_empty()).or_else(|| words.units.iter().find(|(sign, _)| *sign == after)) {
        let form = parts(written, words).filter(|(_, part)| part.is_none()).map_or(2, |(whole, _)| form_of(whole));
        said = format!("{said} {}", forms[form]);
    } else if unit.is_none() && UNITS.contains(&after.to_uppercase().as_str()) {
        said.push_str(if said == written { "" } else { " " });
        said.push_str(after);
    } else if !after.is_empty() || unit.is_some() {
        return None;
    }
    Some(if before.is_empty() { said } else { format!("{before} {said}") })
}

/// The words of `text`, with those together that a space keeps apart: "1 250", "95 %", "$ 5" and "z. B.".
fn tokens(text: &str, words: &Words) -> Vec<String> {
    let begins = |token: &str| token.starts_with(|c: char| c.is_ascii_digit());
    let ends = |token: &str| token.ends_with(|c: char| c.is_ascii_digit());
    let is_number = |token: &str| token.bytes().all(|b| b.is_ascii_digit());
    let is_money = |token: &str| token != "%" && words.units.iter().any(|(sign, _)| *sign == token);
    let apart: Vec<&str> = text.split_whitespace().collect();
    let mut out: Vec<String> = Vec::new();
    let add = |out: &mut Vec<String>, token: String| match out.last_mut() {
        Some(before) if begins(&token) && is_money(before) => before.push_str(&token),
        _ => out.push(token),
    };
    let mut i = 0;
    while i < apart.len() {
        let token = apart[i];
        // Three digits behind one to three, but no telephone number. English has a comma there.
        let first = token.trim_start_matches(|c: char| !c.is_alphanumeric());
        let mut groups = 1;
        if words.decimal.0 == ',' && is_number(first) && (1..=3).contains(&first.len()) && !first.starts_with('0') {
            while apart.get(i + groups).is_some_and(|next| {
                let digits = next.bytes().take_while(u8::is_ascii_digit).count();
                digits == 3 && is_number(apart[i + groups - 1].trim_start_matches(|c: char| !c.is_alphanumeric()))
            }) {
                groups += 1;
            }
            let is_long = is_number(apart[i + groups - 1]) && apart.get(i + groups).is_some_and(|next| begins(next))
                || i > 0 && is_number(apart[i - 1])
                || groups > 2 && first.len() == 3;
            groups = if is_long { 1 } else { groups };
        }
        if groups > 1 {
            add(&mut out, apart[i..i + groups].join(" "));
            i += groups;
            continue;
        }
        // "p. ex." and "i. d. R."
        let together = [3, 2].into_iter().find_map(|count| {
            let all = apart.get(i..i + count)?;
            let is_piece = |piece: &&str| piece.ends_with('.') && piece.chars().filter(|c| c.is_alphabetic()).count() <= 2;
            if !all[..count - 1].iter().all(is_piece) {
                return None;
            }
            let all = all.concat();
            let (core, rest) = trim(&all);
            short(core, rest, true, words).map(|_| (all.clone(), count))
        });
        if let Some((all, count)) = together {
            out.push(all);
            i += count;
            continue;
        }
        let unit = words.units.iter().find(|(sign, _)| token.starts_with(sign)).map(|(sign, _)| &token[sign.len()..]);
        if unit.is_some_and(|rest| !rest.contains(char::is_alphanumeric))
            && let Some(before) = out.last_mut().filter(|before| ends(before))
        {
            before.push_str(token);
        } else if let Some(rest) = token.strip_prefix(['<', '>', '\u{2264}', '\u{2265}']).filter(|rest| begins(rest)) {
            out.extend([token[..token.len() - rest.len()].to_string(), rest.to_string()]);
        } else {
            add(&mut out, token.to_string());
        }
        i += 1;
    }
    out
}

/// The word of a sign that stands alone between two others.
fn sign_between(tokens: &[String], i: usize, words: &Words) -> Option<&'static str> {
    let has_digit = |at: Option<usize>| {
        let token = at.and_then(|at| tokens.get(at)).map(|token| token.trim_start_matches(['-', '+', '(']));
        token.is_some_and(|token| token.starts_with(|c: char| c.is_ascii_digit()))
    };
    let is_followed = tokens.get(i + 1).is_some_and(|next| next.contains(char::is_alphanumeric));
    let sign = match tokens[i].as_str() {
        "+" if is_followed => 0,
        // Else it is a dash, or stands for "to".
        "-" | "\u{2013}" if has_digit(Some(i + 1)) && tokens.get(i + 2).is_some_and(|next| next == "=") => 1,
        "\u{2212}" if has_digit(Some(i + 1)) => 1,
        "\u{d7}" if is_followed => 2,
        "*" if has_digit(i.checked_sub(1)) && has_digit(Some(i + 1)) => 2,
        "=" if is_followed => 3,
        // "Settings > Voice" is a way, no comparison.
        "<" if has_digit(Some(i + 1)) => 4,
        ">" if has_digit(Some(i + 1)) => 5,
        "\u{2264}" | "<=" if has_digit(Some(i + 1)) => 6,
        "\u{2265}" | ">=" if has_digit(Some(i + 1)) => 7,
        _ => return None,
    };
    Some(words.signs[sign])
}

/// What an abbreviation means, and whether its dot can be the end of the sentence. `rest` comes right after it.
fn short(core: &str, rest: &str, is_before_number: bool, words: &Words) -> Option<(&'static str, bool)> {
    let is_same = |written: &str| {
        let bare = written.strip_suffix('.').unwrap_or(written);
        // "e.g" is written too; "ok" and "no" are words, and "VS" is none of ours.
        let is_whole =
            if bare == written { core.contains(char::is_lowercase) || bare.contains('.') } else { rest.starts_with('.') };
        core.to_lowercase() == bare && (is_whole || bare.contains('.'))
    };
    let (_, said, when) = words.short.iter().find(|(written, ..)| is_same(written))?;
    (*when != When::Number || is_before_number).then_some((said, *when == When::End))
}

/// `text` as the voice should read it. May be empty.
pub(crate) fn read(text: &str, language: &str) -> String {
    let words = words_of(language);
    // Everything between the fences is code.
    let text = text.split("```").step_by(2).collect::<Vec<_>>().join(" ");
    let tokens = tokens(&text, words);
    let is_shouted = |token: &&String| token.chars().any(char::is_alphabetic) && !token.chars().any(char::is_lowercase);
    let with_letters = tokens.iter().filter(|t| t.chars().any(char::is_alphabetic)).count();
    // A sentence in capitals has no short forms that could be told from its words.
    let is_loud = with_letters > 3 && tokens.iter().filter(is_shouted).count() * 3 > with_letters * 2;
    let mut out = String::new();
    let mut after_number = false;
    let mut hour = Form::default();
    let mut said_until = 0;
    for (i, token) in tokens.iter().enumerate() {
        if i < said_until {
            continue;
        }
        if out.ends_with(char::is_alphanumeric)
            && let Some(sign) = sign_between(&tokens, i, words)
        {
            out.extend([" ", sign]);
            after_number = false;
            continue;
        }
        let (core, rest) = trim(token);
        let mut end = stop(rest);
        let next = tokens.get(i + 1).and_then(|next| next.chars().find(|c| c.is_alphanumeric()));
        // The dot of an abbreviation ends the sentence only when a new one follows.
        let end_of_short = |can_end: bool| match stop(rest.strip_prefix('.').unwrap_or(rest)) {
            "" if next.is_none() || can_end && !next.is_some_and(char::is_lowercase) => ".",
            end => end,
        };
        let said = if let Some(said) = said_at(&tokens, i, core, rest, words, &mut hour) {
            said_until = i + said.taken;
            if said.taken > 1 {
                end = stop(trim(&tokens[i + 1]).1);
            }
            // "am 15.03. um" and "2026 r. o": no sentence begins there.
            if end == "." && tokens.get(said_until).is_some_and(|next| next.starts_with(char::is_lowercase)) {
                end = "";
            }
            said.text
        } else if let Some((said, can_end)) = short(core, rest, next.is_some_and(|c| c.is_ascii_digit()), words) {
            end = end_of_short(can_end);
            said.to_string()
        } else if rest.starts_with('.') && core.contains('.') && core.split('.').all(is_letter) {
            // "U.S." and "a.m."
            end = end_of_short(true);
            core.split('.').map(|letter| letters(letter, words)).collect::<Vec<_>>().join(" ")
        } else if after_number && UNITS.contains(&core.to_uppercase().as_str()) {
            core.to_string()
        } else if is_loud && !core.is_empty() && core.chars().all(char::is_alphabetic) {
            core.to_lowercase()
        } else if words.plain.contains(&core.to_lowercase().as_str()) && core.contains(char::is_lowercase) {
            core.to_string()
        } else {
            say(core, words)
        };
        after_number = end.is_empty() && core.ends_with(|c: char| c.is_ascii_digit());
        if said.is_empty() {
            // A dash, an arrow or a sign without a word is a short stop.
            let is_stop = !end.is_empty() || token.chars().any(|c| "-\u{2013}\u{2014}\u{2192}>=|".contains(c));
            if is_stop && out.ends_with(char::is_alphanumeric) {
                out.push_str(if end.is_empty() { "," } else { end });
            }
            continue;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(&said);
        out.push_str(end);
    }
    out
}

/// The word without the signs around it, and those after it.
pub(crate) fn trim(token: &str) -> (&str, &str) {
    // `C++`, `C#`, `20%` and `3°C` keep their sign, `.env` its dot, `-5` its minus, a path its strokes.
    let is_kept = |c: char| {
        c.is_alphanumeric()
            || matches!(c, '+' | '#' | '%' | '/' | '\\' | '°' | '€' | '$' | '£' | '&' | '@' | '\u{300}'..='\u{36f}')
    };
    let core = token.trim_end_matches(|c: char| !is_kept(c));
    let rest = &token[core.len()..];
    let begin = core.trim_start_matches(|c: char| !is_kept(c));
    let before = &core[..core.len() - begin.len()];
    let is_number = begin.trim_start_matches(['€', '$', '£']).starts_with(|c: char| c.is_ascii_digit());
    let is_part = match before.chars().next_back() {
        Some('.') => begin.starts_with(char::is_alphanumeric) && !before.ends_with(".."),
        Some('-') => is_number && !before.ends_with("--"),
        Some('\u{2212}') => is_number,
        _ => false,
    };
    let sign = if is_part { before.chars().next_back().map_or(0, char::len_utf8) } else { 0 };
    (&core[before.len() - sign..], rest)
}

/// What is heard of the signs after a word. One of them is enough: the strongest, as "..." and "?!" are one stop.
fn stop(rest: &str) -> &'static str {
    if rest.contains('?') {
        "?"
    } else if rest.contains('!') {
        "!"
    } else if rest.contains(['.', '…']) {
        "."
    } else if rest.contains(':') {
        ":"
    } else if rest.contains([',', ';']) {
        ","
    } else {
        ""
    }
}

fn say(core: &str, words: &Words) -> String {
    if core == "&" {
        return words.and.to_string();
    }
    if let Some((_, address)) = core.split_once("://") {
        let host = address.split(['/', '?', '#']).next().unwrap_or_default();
        return say(host.trim_start_matches("www."), words);
    }
    if core.contains(['/', '\\']) {
        return slashes(core, words);
    }
    if let Some((name, at)) = core.split_once('@') {
        let named = if name.is_empty() { String::new() } else { format!("{} {} ", say(name, words), words.at) };
        return named + &say(at, words);
    }
    // `main.rs:42`, `127.0.0.1:8080`; "1:0" stays.
    if let Some((name, number)) = core.rsplit_once(':')
        && number.bytes().all(|b| b.is_ascii_digit())
        && !name.bytes().all(|b| b.is_ascii_digit() || b == b':')
    {
        return format!("{} {}", say(name, words), self::number(number, words));
    }
    if let Some(number) = core.strip_prefix('#') {
        let is_number = number.starts_with(|c: char| c.is_ascii_digit());
        return if is_number { format!("{} {}", words.number, self::number(number, words)) } else { say(number, words) };
    }
    match core {
        "C#" | "c#" => return "C sharp".to_string(),
        "C++" | "c++" => return "C plus plus".to_string(),
        _ => {}
    }
    if let Some(version) = version(core, words) {
        return version;
    }
    if let Some(amount) = amount(core, words) {
        return amount;
    }
    if !core.chars().any(char::is_alphabetic) && core.chars().any(|c| c.is_ascii_digit()) {
        return core.to_string();
    }
    let mut out: Vec<String> = Vec::new();
    for (i, piece) in core.split('.').enumerate() {
        if i > 0 {
            out.push(words.dot.to_string());
        }
        // The other signs of a name are only its seams.
        let is_seam = |c: char| !c.is_alphanumeric() && !matches!(c, '\'' | '’' | '-' | '+' | '%' | '\u{300}'..='\u{36f}');
        out.extend(piece.split(is_seam).filter(|word| word.chars().any(|c| c.is_alphanumeric())).map(|word| spell(word, words)));
    }
    out.join(" ")
}

/// A path is said as its last name, "TCP/IP" as two words.
fn slashes(core: &str, words: &Words) -> String {
    let parts: Vec<&str> = core.split(['/', '\\']).filter(|part| !part.is_empty()).collect();
    let is_number = |part: &&str| part.bytes().all(|b| b.is_ascii_digit());
    let is_unit = UNITS.contains(&core.to_uppercase().as_str());
    if parts.iter().all(is_number) || is_unit {
        // "24/7" is read right, "1250/1250" not.
        let said: Vec<String> = parts.iter().map(|part| number(part, words)).collect();
        return if said == parts { core.to_string() } else { said.join(", ") };
    }
    let has_name_of_file = parts.last().is_some_and(|last| last.trim_start_matches('.').contains('.'));
    let is_path = parts.len() > 2 || has_name_of_file || core.starts_with(['/', '\\', '.', '~', '@']) || core.contains('\\');
    let said = if is_path { &parts[parts.len().saturating_sub(1)..] } else { &parts[..] };
    said.iter().map(|part| say(part, words)).collect::<Vec<_>>().join(" ")
}

/// "1.3.0", "v2.0.4-beta" and "127.0.0.1" with the dots said; None for "3.14" or "1.250.000".
fn version(core: &str, words: &Words) -> Option<String> {
    let digits = core.strip_prefix(['v', 'V']).unwrap_or(core);
    let (digits, rest) = digits.find(|c: char| !c.is_ascii_digit() && c != '.').map_or((digits, ""), |at| digits.split_at(at));
    let groups: Vec<&str> = digits.split('.').collect();
    if groups.len() < 3 || groups.iter().any(|group| group.is_empty()) {
        return None;
    }
    let is_thousands = groups[1..].iter().all(|group| group.len() == 3) && groups[0] != "0";
    if is_thousands {
        return None;
    }
    let said: Vec<String> = groups
        .iter()
        .map(|group| match (&words.count, group.parse()) {
            (Count::Words(say), Ok(n)) if n < 1_000_000 => say(n),
            _ => group.to_string(),
        })
        .collect();
    let said = said.join(&format!(" {} ", words.dot));
    let rest = rest.trim_matches(|c: char| !c.is_alphanumeric());
    Some(if rest.is_empty() { said } else { format!("{said} {}", say(rest, words)) })
}

/// A word, letter by letter when nobody could say it as one.
fn spell(word: &str, words: &Words) -> String {
    let small = word.to_lowercase();
    if let Some((_, said)) = words.said.iter().find(|(name, _)| *name == small) {
        return said.to_string();
    }
    let is_ascii = word.bytes().all(|b| b.is_ascii_alphabetic());
    let is_big = is_ascii && (2..=5).contains(&word.len()) && word.bytes().all(|b| b.is_ascii_uppercase());
    let has_vowel = word.contains(['A', 'E', 'I', 'O', 'U', 'Y']);
    let is_roman = word.bytes().all(|b| b"XVL".contains(&b));
    if !(is_ascii && SPELLED.contains(&small.as_str()) || is_big && !has_vowel && !is_roman) {
        return word.to_string();
    }
    letters(word, words)
}

fn is_letter(text: &str) -> bool {
    text.len() == 1 && text.bytes().all(|b| b.is_ascii_alphabetic())
}

/// The names of the letters of a word that has only those from A to Z.
fn letters(word: &str, words: &Words) -> String {
    word.bytes().map(|b| words.letters[usize::from(b.to_ascii_lowercase() - b'a')]).collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::words::polish_number;

    #[test]
    fn plain_sentences_stay_as_they_are() {
        for (language, text) in [
            ("pl", "Gotowe, wszystkie 128 testów przeszło w 35 sekund."),
            ("pl", "Koszt to 49 zł i 20 rabatów."),
            ("pl", "Czy zmienić to jeszcze dziś, na przykład po południu?"),
            ("en", "I've changed the file, and it's faster now."),
            ("de", "Das Ergebnis ist 250 Euro größer als früher."),
            ("es", "¿Quieres que siga con la siguiente tarea?"),
            ("fr", "C'est prêt : l'écran s'ouvre en moins d'une seconde."),
            ("pt", "Não há mais erros, a compilação terminou."),
        ] {
            let same = text.replace(" :", ":").replace('¿', "");
            assert_eq!(read(text, language), same, "{language}");
        }
    }

    #[test]
    fn versions_and_addresses_say_their_dots() {
        for (language, said) in
            [("pl", "kropka"), ("en", "dot"), ("de", "Punkt"), ("es", "punto"), ("fr", "point"), ("pt", "ponto")]
        {
            assert_eq!(
                read("unimux 1.3.0.", language),
                if language == "pl" {
                    "unimux jeden kropka trzy kropka zero.".into()
                } else {
                    format!("unimux 1 {said} 3 {said} 0.")
                }
            );
        }
        assert_eq!(read("v2.0.4-beta", "pl"), "dwa kropka zero kropka cztery beta");
        assert_eq!(read("127.0.0.1:8080", "en"), "127 dot 0 dot 0 dot 1 8 thousand 80");
        assert_eq!(read("Pi to 3.14", "pl"), "Pi to 3.14");
        assert_eq!(read("Zobacz https://www.example.com/a/b?c=1.", "pl"), "Zobacz example kropka com.");
        assert_eq!(read("jan@example.com", "en"), "jan at example dot com");
    }

    #[test]
    fn polish_numbers_the_voice_swallows_are_words() {
        for (number, said) in [
            (0, "zero"),
            (17, "siedemnaście"),
            (1000, "tysiąc"),
            (1250, "tysiąc dwieście pięćdziesiąt"),
            (2003, "dwa tysiące trzy"),
            (8080, "osiem tysięcy osiemdziesiąt"),
            (12_000, "dwanaście tysięcy"),
            (22_415, "dwadzieścia dwa tysiące czterysta piętnaście"),
            (112_000, "sto dwanaście tysięcy"),
            (999_999, "dziewięćset dziewięćdziesiąt dziewięć tysięcy dziewięćset dziewięćdziesiąt dziewięć"),
        ] {
            assert_eq!(polish_number(number), said);
        }
        assert_eq!(
            read("Jest 1250 testów na porcie localhost:8080.", "pl"),
            "Jest tysiąc dwieście pięćdziesiąt testów na porcie localhost osiem tysięcy osiemdziesiąt."
        );
        assert_eq!(read("To 3,5 sekundy", "pl"), "To trzy przecinek pięć sekundy");
        // A year, a long number, other signs.
        for same in ["W 2026 roku", "347 plików", "0048123456", "12345678", "1,2,3", "1.250", "2026-13-29", "1:0"] {
            assert_eq!(read(same, "pl"), same);
        }
        assert_eq!(
            read("49,05 i 1250,5", "pl"),
            "czterdzieści dziewięć przecinek zero pięć i tysiąc dwieście pięćdziesiąt przecinek pięć"
        );
    }

    #[test]
    fn dates_and_hours_are_words_in_every_language() {
        for (language, text, said) in [
            (
                "pl",
                "Spotkanie jest 15.03.2026 o 14:30.",
                "Spotkanie jest piętnastego marca dwa tysiące dwudziestego szóstego roku o czternastej trzydzieści.",
            ),
            (
                "pl",
                "Dnia 1.02 i 2000-10-23 r. o 7:05, a przed 3.12.1999 r. Potem 9:00.",
                "Dnia pierwszego lutego i dwudziestego trzeciego października dwutysięcznego roku o siódmej zero pięć, \
                 a przed trzecim grudnia tysiąc dziewięćset dziewięćdziesiątego dziewiątego roku. Potem dziewiąta.",
            ),
            ("pl", "od 9:00 do 17:00", "od dziewiątej do siedemnastej"),
            ("pl", "otwarte 8:30-16:30", "otwarte od ósmej trzydzieści do szesnastej trzydzieści"),
            ("pl", "między 13:00 a 22:15", "między trzynastą a dwudziestą drugą piętnaście"),
            ("pl", "o 9:00 i 21:40", "o dziewiątej i dwudziestej pierwszej czterdzieści"),
            ("pl", "Jest 0:00, zaraz 00:07.", "Jest północ, zaraz zerowa zero siedem."),
            ("pl", "o godz. 14.30", "o godz. czternastej trzydzieści"),
            ("pl", "To trwało 3:25", "To trwało trzy dwadzieścia pięć"),
            (
                "pl",
                "2026-03-15T14:30:22.123Z",
                "piętnastego marca dwa tysiące dwudziestego szóstego roku o czternastej trzydzieści i dwadzieścia dwie sekundy UTC",
            ),
            (
                "pl",
                "Kopia z 2026-03-15 14:30:01",
                "Kopia z piętnastego marca dwa tysiące dwudziestego szóstego roku o czternastej trzydzieści i jedna sekunda",
            ),
            ("en", "On 2026-03-15 at 14:30.", "On March 15, 2026 at two thirty PM."),
            ("en", "3/15/2026 or 15/3/2026, 9:05 to 17:00", "March 15, 2026 or March 15, 2026, nine oh five to five PM"),
            ("en", "at 9:00 AM, 2:30pm or 0:15", "at 9 AM, two thirty PM or twelve fifteen AM"),
            ("en", "9:00-17:30", "nine o'clock to five thirty PM"),
            ("de", "Am 15.03.2026 um 14:30 Uhr.", "Am fünfzehnten März zweitausendsechsundzwanzig um 14 Uhr 30."),
            (
                "de",
                "Der 21.12.2026, am 3.4. um 9:00",
                "Der einundzwanzigste Dezember zweitausendsechsundzwanzig, am dritten April um 9 Uhr",
            ),
            ("de", "von 8.15 Uhr bis 1:00", "von 8 Uhr 15 bis ein Uhr"),
            ("es", "El 15/03/2026 a las 14:30.", "El 15 de marzo de 2026 a las 14 y 30."),
            ("es", "el 01/12, a la 1:20 y a las 17:00", "el 1 de diciembre, a la una y 20 y a las 17 horas"),
            ("fr", "Le 01/03/2026 à 14h30, puis 9h.", "Le premier mars 2026 à quatorze heures 30, puis neuf heures."),
            ("fr", "2026-03-15 21:05", "15 mars 2026 à vingt et une heures 5"),
            ("pt", "Em 15/03/2026 às 14:30 e 2h.", "Em 15 de março de 2026 às 14 horas e 30 e duas horas."),
            ("pt", "dia 01/08 das 9:00-10:15", "dia primeiro de agosto das 9 horas às 10 horas e 15"),
        ] {
            assert_eq!(read(text, language), said, "{language}");
        }
        // Versions, scores, parts, no days and no hours.
        assert_eq!(read("2.10.2003.1 z 1.02", "pl"), "dwa kropka dziesięć kropka dwa tysiące trzy kropka jeden z 1.02");
        for same in ["24/7", "1:0", "25:10", "12:60", "16:9", "1/3"] {
            for language in ["pl", "en", "de", "es", "fr", "pt"] {
                assert_eq!(read(same, language), same, "{language}");
            }
        }
        assert_eq!(read("el 1/3", "es"), "el 1/3");
    }

    #[test]
    fn a_thousand_keeps_its_thousand_in_every_language() {
        for (language, text, said) in [
            ("pl", "Przeszło 1 250 testów.", "Przeszło tysiąc dwieście pięćdziesiąt testów."),
            (
                "pl",
                "Przeszło 1\u{a0}250 testów z 12\u{202f}000.",
                "Przeszło tysiąc dwieście pięćdziesiąt testów z dwanaście tysięcy.",
            ),
            ("pl", "To 1 250 000 wierszy", "To milion dwieście pięćdziesiąt tysięcy wierszy"),
            ("pl", "22 000 000", "dwadzieścia dwa miliony"),
            (
                "pl",
                "1250/1250 w 1250ms",
                "tysiąc dwieście pięćdziesiąt, tysiąc dwieście pięćdziesiąt w tysiąc dwieście pięćdziesiąt ms",
            ),
            (
                "en",
                "1250 tests in 3.5 s, 12,500 files, 1,250,000 rows",
                "one thousand 250 tests in 3.5 s, 12 thousand 500 files, one million 250 thousand rows",
            ),
            (
                "de",
                "1.250 Tests, 12500 Dateien, 2.000.000 Zeilen",
                "eintausend 250 Tests, 12 tausend 500 Dateien, 2 Millionen Zeilen",
            ),
            ("es", "1.250 pruebas y 12 500", "mil 250 pruebas y 12 mil 500"),
            ("fr", "1\u{202f}250 tests et 3000", "mille 250 tests et 3 mille"),
            ("pt", "1.250 testes, R$ 1.250,50", "mil 250 testes, mil 250 vírgula 50 reais"),
        ] {
            assert_eq!(read(text, language), said, "{language}");
        }
        // Telephone numbers, two numbers, a decimal, years.
        for same in ["600 123 456", "+48 22 123 45 67", "od 5 1000 25", "1.250", "2026 100", "0 250"] {
            let same = same.replace("+48", "plus 48").replace("1000", "tysiąc");
            assert_eq!(read(&same, "pl"), same);
        }
        assert_eq!(read("from 3 250 to 1.250", "en"), "from 3 250 to 1.250");
    }

    #[test]
    fn signs_beside_a_number_are_said() {
        for (language, text, said) in [
            ("pl", "95 % testów, 20 €, 5 $ i 1 $.", "95 procent testów, 20 euro, 5 dolarów i 1 dolar."),
            (
                "pl",
                "95% z 22 $, 3,5% i 1250%",
                "95 procent z 22 dolary, trzy przecinek pięć procent i tysiąc dwieście pięćdziesiąt procent",
            ),
            ("pl", "3 °C, -7°C (−5 °C)", "3 stopnie Celsjusza, minus 7 stopni Celsjusza minus 5 stopni Celsjusza"),
            ("pl", "5 + 3 = 8", "5 plus 3 równa się 8"),
            ("pl", "wzrost o +1250", "wzrost o plus tysiąc dwieście pięćdziesiąt"),
            ("pl", "czas < 5 s, <3 s", "czas mniej niż 5 s, 3 s"),
            ("en", "It costs $20, € 5 or £1 (95 %)", "It costs 20 dollars, 5 euros or 1 pound 95 percent"),
            ("en", "5 - 3 = 2, 5 - 10, 4 × 2", "5 minus 3 equals 2, 5, 10, 4 times 2"),
            ("de", "95\u{a0}% der Tests, 20\u{a0}€", "95 Prozent der Tests, 20 Euro"),
            ("es", "El 95 % de las pruebas, 20 €.", "El 95 por ciento de las pruebas, 20 euros."),
            (
                "fr",
                "95\u{202f}% des tests passent, 20 € et 3 °C.",
                "95 pour cent des tests passent, 20 euros et 3 degrés Celsius.",
            ),
            ("pt", "95% dos testes, R$ 20 ou R$ 1", "95 por cento dos testes, 20 reais ou 1 real"),
        ] {
            assert_eq!(read(text, language), said, "{language}");
        }
        assert_eq!(read("Ustawienia > Głos", "pl"), "Ustawienia, Głos");
        assert_eq!(read("$HOME i 100", "pl"), "HOME i 100");
    }

    #[test]
    fn everyday_words_are_no_short_forms() {
        for (language, text) in [
            ("pl", "Pokażę ci wynik."),
            ("pl", "Czy Ci się podoba?"),
            ("pt", "Eu corrigi o erro, e eu sei que o app usa a base."),
            ("es", "El programa usa la base. Usa la otra."),
            ("fr", "J'ai eu une erreur, comme ci comme ça."),
        ] {
            assert_eq!(read(text, language), text);
        }
        assert_eq!(read("CI i ci.yml", "pl"), "ce i i ce i kropka igrek em el");
        assert_eq!(read("the ci of the EU", "en"), "the see eye of the ee you");
        assert_eq!(read("en la UE", "es"), "en la u e");
    }

    #[test]
    fn abbreviations_are_said_in_full() {
        for (language, text, said) in [
            ("pl", "Zmieniłem m.in. nagłówek", "Zmieniłem między innymi nagłówek"),
            (
                "pl",
                "Kolory, tło itd. Potem testy, np. API (tzn. serwer).",
                "Kolory, tło i tak dalej. Potem testy, na przykład API to znaczy serwer.",
            ),
            ("pl", "Trwa ok. 5 minut. Ok. Dalej wg planu nr 2", "Trwa około 5 minut. Ok. Dalej według planu numer 2"),
            ("en", "e.g. Redis, i.e. fast", "for example Redis, that is fast"),
            ("en", "Use VS Code (e.g., on Windows) vs. Vim, no.", "Use vee ess Code for example, on Windows versus Vim, no."),
            ("en", "At 5 p.m. in the U.S. Then it ends.", "At 5 pee em in the you ess. Then it ends."),
            ("de", "z.B. so, d.h. z. B. mit Redis usw.", "zum Beispiel so, das heißt zum Beispiel mit Redis und so weiter."),
            ("es", "p. ej. Redis en EE. UU.", "por ejemplo Redis en Estados Unidos."),
            ("fr", "p. ex. Redis, c.-à-d. rapide, n° 5", "par exemple Redis, c'est-à-dire rapide, numéro 5"),
            ("pt", "p.ex. Redis, nº 5", "por exemplo Redis, número 5"),
        ] {
            assert_eq!(read(text, language), said, "{language}");
        }
    }

    #[test]
    fn a_path_is_said_as_the_name_of_its_file() {
        assert_eq!(read("Zmieniłem src/renderer/App.tsx:42.", "pl"), "Zmieniłem App kropka te es iks 42.");
        assert_eq!(read(r"C:\Projekty\unimux\package.json", "pl"), "package kropka dżejson");
        assert_eq!(read("w folderze ./src/shared/, tam", "pl"), "w folderze shared, tam");
        assert_eq!(read("Plik .env i user_name", "pl"), "Plik kropka env i user name");
        assert_eq!(read("24/7, 80 km/h, TCP/IP, i/lub", "pl"), "24/7, 80 km/h, te ce pe i pe, i lub");
    }

    #[test]
    fn short_forms_are_spelled_in_every_language() {
        for (language, said) in [
            ("pl", "jot wu te"),
            ("en", "jay double you tee"),
            ("de", "jott weh teh"),
            ("es", "jota uve doble te"),
            ("fr", "ji double vé té"),
            ("pt", "jota dáblio tê"),
        ] {
            assert_eq!(read("JWT", language), said);
            let words = words_of(language);
            assert!(words.letters.iter().all(|name| !name.is_empty() && name.chars().any(char::is_alphabetic)));
        }
        assert_eq!(read("Uruchom npm run build i CLI", "pl"), "Uruchom en pi em run build i ce el i");
        // Words, units, Roman numbers and a sentence in capitals are no short forms.
        assert_eq!(read("UWAGA: zajmuje 20 GB, rozdział XV, NATO", "pl"), "UWAGA: zajmuje 20 GB, rozdział XV, NATO");
        assert_eq!(read("20GB", "pl"), "20GB");
        assert_eq!(read("NIE USUWAJ TEGO PLIKU BRR", "pl"), "nie usuwaj tego pliku brr");
        assert_eq!(read("Usuń 20 GB z PR", "pl"), "Usuń 20 GB z pe er");
    }

    #[test]
    fn signs_are_words_or_stops_and_never_noise() {
        assert_eq!(read("**Gotowe** - `useVoice()` działa -> sprawdź", "pl"), "Gotowe, useVoice działa, sprawdź");
        assert_eq!(read("Zgłoszenie #12, C# i C++ & reszta", "pl"), "Zgłoszenie numer 12, C sharp i C plus plus i reszta");
        assert_eq!(read("Świetnie! 🎉 Dalej...", "pl"), "Świetnie! Dalej.");
        assert_eq!(read("MC_FAKE=1 --force -5", "en"), "em see FAKE 1 force minus 5");
        assert_eq!(read("Przed ```rust\nfn main() {}\n``` po", "pl"), "Przed po");
        assert_eq!(read("🎉 *** ``", "pl"), "");
        assert_eq!(read("", "pl"), "");
    }

    #[test]
    fn whatever_comes_it_does_not_break() {
        for text in [
            "://",
            "/",
            "%",
            "$",
            "$ 5",
            "\u{2212}",
            "\u{2212}5",
            "5 °",
            "1 250",
            "1 250 5",
            ",5",
            "5,",
            "0,",
            "= 5",
            "a = ",
            "a..",
            "z. ",
            "€€5",
            "+",
            "-€",
            "\\",
            "@",
            "#",
            ":",
            "a:",
            ":1",
            "...",
            "-",
            "v..",
            "1..2",
            "@/",
            "\u{301}",
            "a\u{301}b.",
            "ß//.",
            "?!",
            "T",
            "T:",
            "2026-03-15T",
            "9:3é",
            "14:30:",
            "14:30:1é",
            "h",
            "9h",
            "14:30-",
            "1.1.1é",
            "2026-02-30",
        ] {
            for language in ["pl", "en", "de", "es", "fr", "pt", "xx"] {
                read(text, language);
            }
        }
    }
}
