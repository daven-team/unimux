//! How a text is written for the voice. It reads plain sentences well, with numbers, dates, prices and percents; names of
//! files, versions and short forms like "JWT" come out as nonsense. So they are written here the way somebody would say
//! them, in the language of the answer. What an answer leaves out as a whole (code, tables) is up to the page.

/// The words of a language.
struct Words {
    dot: &'static str,
    /// `@` in an address.
    at: &'static str,
    /// `#12`
    number: &'static str,
    and: &'static str,
    /// The voice swallows thousands, single digits between dots and decimals of this language: they are written in words.
    count: Option<fn(u32) -> String>,
    /// From A to Z.
    letters: [&'static str; 26],
    /// Said in another way than its letters or its spelling: (in small letters, said).
    said: &'static [(&'static str, &'static str)],
}

const POLISH: Words = Words {
    dot: "kropka",
    at: "małpa",
    number: "numer",
    and: "i",
    count: Some(polish_number),
    letters: [
        "a", "be", "ce", "de", "e", "ef", "gie", "ha", "i", "jot", "ka", "el", "em", "en", "o", "pe", "ku", "er", "es", "te",
        "u", "fał", "wu", "iks", "igrek", "zet",
    ],
    said: &[("npm", "en pi em"), ("ai", "ej aj"), ("json", "dżejson"), ("oauth", "o auf")],
};
const ENGLISH: Words = Words {
    dot: "dot",
    at: "at",
    number: "number",
    and: "and",
    count: None,
    letters: [
        "ay",
        "bee",
        "see",
        "dee",
        "ee",
        "eff",
        "gee",
        "aitch",
        "eye",
        "jay",
        "kay",
        "ell",
        "em",
        "en",
        "oh",
        "pee",
        "cue",
        "ar",
        "ess",
        "tee",
        "you",
        "vee",
        "double you",
        "ex",
        "why",
        "zee",
    ],
    said: &[("json", "jason"), ("oauth", "oh auth")],
};
const GERMAN: Words = Words {
    dot: "Punkt",
    at: "ät",
    number: "Nummer",
    and: "und",
    count: None,
    letters: [
        "ah", "beh", "zeh", "deh", "eh", "eff", "geh", "hah", "ih", "jott", "kah", "ell", "emm", "enn", "oh", "peh", "kuh",
        "err", "ess", "teh", "uh", "vau", "weh", "iks", "üpsilon", "zett",
    ],
    said: &[("oauth", "oh auth")],
};
const SPANISH: Words = Words {
    dot: "punto",
    at: "arroba",
    number: "número",
    and: "y",
    count: None,
    letters: [
        "a",
        "be",
        "ce",
        "de",
        "e",
        "efe",
        "ge",
        "hache",
        "i",
        "jota",
        "ka",
        "ele",
        "eme",
        "ene",
        "o",
        "pe",
        "cu",
        "erre",
        "ese",
        "te",
        "u",
        "uve",
        "uve doble",
        "equis",
        "ye",
        "zeta",
    ],
    said: &[("oauth", "o auth")],
};
const FRENCH: Words = Words {
    dot: "point",
    at: "arobase",
    number: "numéro",
    and: "et",
    count: None,
    letters: [
        "a",
        "bé",
        "cé",
        "dé",
        "e",
        "effe",
        "gé",
        "hache",
        "i",
        "ji",
        "ka",
        "elle",
        "emme",
        "enne",
        "o",
        "pé",
        "cu",
        "erre",
        "esse",
        "té",
        "u",
        "vé",
        "double vé",
        "ixe",
        "i grec",
        "zède",
    ],
    said: &[("oauth", "o auth")],
};
const PORTUGUESE: Words = Words {
    dot: "ponto",
    at: "arroba",
    number: "número",
    and: "e",
    count: None,
    letters: [
        "á", "bê", "cê", "dê", "é", "efe", "gê", "agá", "i", "jota", "cá", "ele", "eme", "ene", "ó", "pê", "quê", "erre", "esse",
        "tê", "u", "vê", "dáblio", "xis", "ípsilon", "zê",
    ],
    said: &[("oauth", "o auth")],
};

fn words_of(language: &str) -> &'static Words {
    match language {
        "pl" => &POLISH,
        "de" => &GERMAN,
        "es" => &SPANISH,
        "fr" => &FRENCH,
        "pt" => &PORTUGUESE,
        _ => &ENGLISH,
    }
}

/// Short forms with a vowel that are said letter by letter all the same, and those people write in small letters.
const SPELLED: &[&str] = &[
    "acp", "aws", "cli", "ci", "cpu", "cd", "css", "csv", "dns", "dll", "eu", "exe", "gpu", "html", "http", "https", "ide", "ip",
    "js", "npm", "npx", "pdf", "php", "png", "pr", "py", "rs", "sdk", "sql", "ssh", "svg", "tcp", "tls", "ts", "tsx", "tui",
    "ue", "ui", "url", "usa", "usb", "utf", "ux", "vpn", "wsl", "xml", "yml",
];

/// Units of measure: the voice knows them after a number.
const UNITS: &[&str] = &[
    "B", "KB", "MB", "GB", "TB", "PB", "HZ", "KHZ", "MHZ", "GHZ", "KG", "KM", "CM", "MM", "MS", "KWH", "DB", "PX", "KM/H",
    "MB/S", "GB/S",
];

/// Below a million, in the basic form.
fn polish_number(number: u32) -> String {
    const SMALL: [&str; 20] = [
        "zero",
        "jeden",
        "dwa",
        "trzy",
        "cztery",
        "pięć",
        "sześć",
        "siedem",
        "osiem",
        "dziewięć",
        "dziesięć",
        "jedenaście",
        "dwanaście",
        "trzynaście",
        "czternaście",
        "piętnaście",
        "szesnaście",
        "siedemnaście",
        "osiemnaście",
        "dziewiętnaście",
    ];
    const TENS: [&str; 10] = [
        "",
        "",
        "dwadzieścia",
        "trzydzieści",
        "czterdzieści",
        "pięćdziesiąt",
        "sześćdziesiąt",
        "siedemdziesiąt",
        "osiemdziesiąt",
        "dziewięćdziesiąt",
    ];
    const HUNDREDS: [&str; 10] =
        ["", "sto", "dwieście", "trzysta", "czterysta", "pięćset", "sześćset", "siedemset", "osiemset", "dziewięćset"];
    if number < 20 {
        return SMALL[number as usize].to_string();
    }
    let (thousands, rest) = (number / 1000, number % 1000);
    let mut said = Vec::new();
    if thousands > 0 {
        if thousands > 1 {
            said.push(polish_number(thousands));
        }
        said.push(match (thousands, thousands % 100, thousands % 10) {
            (1, ..) => "tysiąc".to_string(),
            (_, 12..=14, _) => "tysięcy".to_string(),
            (.., 2..=4) => "tysiące".to_string(),
            _ => "tysięcy".to_string(),
        });
    }
    let (hundreds, small) = (rest / 100, rest % 100);
    said.push(HUNDREDS[hundreds as usize].to_string());
    if small >= 20 {
        said.push(TENS[(small / 10) as usize].to_string());
        if small % 10 > 0 {
            said.push(SMALL[(small % 10) as usize].to_string());
        }
    } else if small > 0 {
        said.push(SMALL[small as usize].to_string());
    }
    said.retain(|word| !word.is_empty());
    said.join(" ")
}

/// A number without letters: prices, dates and hours are read well as they are, and so are years.
fn number(core: &str, words: &Words) -> String {
    let counted = |digits: &str| {
        Some(words.count?(digits.parse().ok().filter(|n| *n < 1_000_000 && (digits == "0" || !digits.starts_with('0')))?))
    };
    let is_year = core.len() == 4 && (core.starts_with("19") || core.starts_with("20"));
    let said = match core.split_once(',') {
        Some((whole, part)) if part.len() <= 2 => {
            counted(whole).zip(counted(part)).map(|(whole, part)| format!("{whole} przecinek {part}"))
        }
        _ if core.len() >= 4 && !is_year => counted(core),
        _ => None,
    };
    said.unwrap_or_else(|| core.to_string())
}

/// `text` as the voice should read it. May be empty.
pub(crate) fn read(text: &str, language: &str) -> String {
    let words = words_of(language);
    // Everything between the fences is code.
    let text = text.split("```").step_by(2).collect::<Vec<_>>().join(" ");
    let tokens: Vec<&str> = text.split_whitespace().collect();
    let is_shouted = |token: &&&str| token.chars().any(char::is_alphabetic) && !token.chars().any(char::is_lowercase);
    let with_letters = tokens.iter().filter(|t| t.chars().any(char::is_alphabetic)).count();
    // A sentence in capitals has no short forms that could be told from its words.
    let is_loud = with_letters > 3 && tokens.iter().filter(is_shouted).count() * 3 > with_letters * 2;
    let mut out = String::new();
    let mut after_number = false;
    for token in tokens {
        let (core, end) = trim(token);
        let said = match core {
            "" => String::new(),
            _ if after_number && UNITS.contains(&core.to_uppercase().as_str()) => core.to_string(),
            _ if is_loud && core.chars().all(char::is_alphabetic) => core.to_lowercase(),
            _ => say(core, words),
        };
        after_number = end.is_empty() && core.ends_with(|c: char| c.is_ascii_digit());
        if said.is_empty() {
            // A dash, an arrow or a sign without a word is a short stop.
            let is_stop = !end.is_empty() || token.chars().any(|c| "-\u{2013}\u{2014}\u{2192}>=|".contains(c));
            if is_stop && out.ends_with(char::is_alphanumeric) {
                out.push_str(if end.is_empty() { "," } else { &end });
            }
            continue;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(&said);
        out.push_str(&end);
    }
    out
}

/// The word without the signs around it, and what of those after it is heard.
fn trim(token: &str) -> (&str, String) {
    // `C++`, `C#`, `20%` and `3 °C` keep their sign, `.env` its dot, `-5` its minus, a path its strokes.
    let is_kept = |c: char| {
        c.is_alphanumeric()
            || matches!(c, '+' | '#' | '%' | '/' | '\\' | '°' | '€' | '$' | '£' | '§' | '&' | '@' | '\u{300}'..='\u{36f}')
    };
    let core = token.trim_end_matches(|c: char| !is_kept(c));
    let end = &token[core.len()..];
    let begin = core.trim_start_matches(|c: char| !is_kept(c));
    let before = &core[..core.len() - begin.len()];
    let is_part = begin.starts_with(char::is_alphanumeric)
        && ((before.ends_with('.') && !before.ends_with(".."))
            || (before == "-" && begin.starts_with(|c: char| c.is_ascii_digit())));
    let core = if is_part { &core[before.len() - 1..] } else { begin };
    // One of them is enough: the strongest, as "..." and "?!" are one stop.
    let end = if end.contains('?') {
        "?"
    } else if end.contains('!') {
        "!"
    } else if end.contains(['.', '…']) {
        "."
    } else if end.contains(':') {
        ":"
    } else if end.contains([',', ';']) {
        ","
    } else {
        ""
    };
    (core, end.to_string())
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
    // `main.rs:42`, `127.0.0.1:8080`; "15:30" and "1:0" stay.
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
    // Numbers, prices, dates and hours: the voice reads them by itself.
    if !core.chars().any(char::is_alphabetic) && core.chars().any(|c| c.is_ascii_digit()) {
        return number(core, words);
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
        return core.to_string();
    }
    let has_name_of_file = parts.last().is_some_and(|last| last.trim_start_matches('.').contains('.'));
    let is_path = parts.len() > 2 || has_name_of_file || core.starts_with(['/', '\\', '.', '~', '@']) || core.contains('\\');
    let said = if is_path { &parts[parts.len().saturating_sub(1)..] } else { &parts[..] };
    said.iter().map(|part| say(part, words)).collect::<Vec<_>>().join(" ")
}

/// "1.3.0", "v2.0.4-beta" and "127.0.0.1" with the dots said; None for a date, "3.14" or "1.250.000".
fn version(core: &str, words: &Words) -> Option<String> {
    let digits = core.strip_prefix(['v', 'V']).unwrap_or(core);
    let (digits, rest) = digits.find(|c: char| !c.is_ascii_digit() && c != '.').map_or((digits, ""), |at| digits.split_at(at));
    let groups: Vec<&str> = digits.split('.').collect();
    if groups.len() < 3 || groups.iter().any(|group| group.is_empty()) {
        return None;
    }
    let is_date = groups.len() == 3 && groups[2].len() == 4 && groups[0].len() <= 2 && groups[1].len() <= 2;
    let is_thousands = groups[1..].iter().all(|group| group.len() == 3) && groups[0] != "0";
    if is_date || is_thousands {
        return None;
    }
    let said: Vec<String> = groups
        .iter()
        .map(|group| {
            words.count.zip(group.parse().ok().filter(|n| *n < 1_000_000)).map_or(group.to_string(), |(count, n)| count(n))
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
    let letters: Vec<&str> = small.bytes().map(|b| words.letters[usize::from(b - b'a')]).collect();
    letters.join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_sentences_stay_as_they_are() {
        for (language, text) in [
            ("pl", "Gotowe, wszystkie 128 testów przeszło w 35 sekund."),
            ("pl", "Spotkanie jest 14.01.2027 o 15:30, koszt to 49 zł i 20% rabatu."),
            ("pl", "Czy zmienić to jeszcze dziś, np. po południu?"),
            ("en", "I've changed the file, and it's faster now."),
            ("de", "Das Ergebnis ist 1.250.000 Euro größer als früher."),
            ("es", "¿Quieres que siga con la siguiente tarea?"),
            ("fr", "C'est prêt : l'écran s'ouvre en moins d'une seconde."),
            ("pt", "Não há mais erros, a compilação terminou às 10:05."),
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
        assert_eq!(read("127.0.0.1:8080", "en"), "127 dot 0 dot 0 dot 1 8080");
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
        // A year, hours, a date, a long number, other signs.
        for same in ["W 2026 roku", "o 14:30", "347 plików", "0048123456", "12345678", "1,2,3", "95%", "49,05"] {
            assert_eq!(read(same, "pl"), same);
        }
        assert_eq!(read("1250 tests in 3.5 s", "en"), "1250 tests in 3.5 s");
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
        assert_eq!(read("MC_FAKE=1 --force -5", "en"), "em see FAKE 1 force -5");
        assert_eq!(read("Przed ```rust\nfn main() {}\n``` po", "pl"), "Przed po");
        assert_eq!(read("🎉 *** ``", "pl"), "");
        assert_eq!(read("", "pl"), "");
    }

    #[test]
    fn whatever_comes_it_does_not_break() {
        for text in
            ["://", "/", "\\", "@", "#", ":", "a:", ":1", "...", "-", "v..", "1..2", "@/", "\u{301}", "a\u{301}b.", "ß//.", "?!"]
        {
            for language in ["pl", "en", "de", "es", "fr", "pt", "xx"] {
                read(text, language);
            }
        }
    }
}
