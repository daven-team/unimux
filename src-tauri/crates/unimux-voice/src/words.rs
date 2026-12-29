//! How the languages say numbers, signs, letters and short forms, for `reading`. The voice reads the written forms wrong or not
//! at all; the last test of `tests/real.rs` prints what is heard of them.

use crate::dates::{self, Dates};

/// When a written abbreviation means what the table says, and whether its dot can end the sentence too.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum When {
    Always,
    /// Often the last word: its dot stays when a new sentence follows.
    End,
    /// Only with a number behind it: "ok. 5", but not "Ok. Dalej".
    Number,
}
use When::{Always, End, Number};

pub(crate) enum Count {
    /// Every number can be written in words.
    Words(fn(u32) -> String),
    /// Only the word for thousand and million: (with a one, with more). "12 thousand 500" is read right, "12500" is not.
    Big { thousand: [&'static str; 2], million: [&'static str; 2] },
}

/// The words of a language.
pub(crate) struct Words {
    pub dot: &'static str,
    /// `@` in an address.
    pub at: &'static str,
    /// `#12`
    pub number: &'static str,
    pub and: &'static str,
    /// The sign before the decimals, and its word.
    pub decimal: (char, &'static str),
    /// "1.250" (in English "1,250") is more than a thousand here, and no number with three decimals.
    pub has_groups: bool,
    /// The voice swallows thousands in every language; in Polish also single digits between dots, and decimals.
    pub count: Count,
    /// Signs of measure and money beside a number, which the voice does not know: (sign, [one, 2 to 4, more]). The longer first.
    pub units: &'static [(&'static str, [&'static str; 3])],
    /// `+`, `-`, `×`, `=`, `<`, `>`, `≤`, `≥`
    pub signs: [&'static str; 8],
    /// In small letters, with their dots.
    pub short: &'static [(&'static str, &'static str, When)],
    /// Of [`SPELLED`], what is an everyday word here when it is not written in capitals.
    pub plain: &'static [&'static str],
    /// From A to Z.
    pub letters: [&'static str; 26],
    /// Said in another way than its letters or its spelling: (in small letters, said).
    pub said: &'static [(&'static str, &'static str)],
    pub dates: Dates,
}

const POLISH: Words = Words {
    dot: "kropka",
    at: "małpa",
    number: "numer",
    and: "i",
    decimal: (',', "przecinek"),
    has_groups: false,
    count: Count::Words(polish_number),
    units: &[
        ("%", ["procent", "procent", "procent"]),
        ("€", ["euro", "euro", "euro"]),
        ("$", ["dolar", "dolary", "dolarów"]),
        ("£", ["funt", "funty", "funtów"]),
        ("°C", ["stopień Celsjusza", "stopnie Celsjusza", "stopni Celsjusza"]),
        ("°F", ["stopień Fahrenheita", "stopnie Fahrenheita", "stopni Fahrenheita"]),
        ("°", ["stopień", "stopnie", "stopni"]),
    ],
    signs: ["plus", "minus", "razy", "równa się", "mniej niż", "więcej niż", "najwyżej", "co najmniej"],
    short: &[
        ("m.in.", "między innymi", Always),
        ("np.", "na przykład", Always),
        ("tzn.", "to znaczy", Always),
        ("tj.", "to jest", Always),
        ("tzw.", "tak zwany", Always),
        ("itd.", "i tak dalej", End),
        ("itp.", "i tym podobne", End),
        ("ok.", "około", Number),
        ("wg", "według", Always),
        ("nr", "numer", Number),
    ],
    plain: &["ci"],
    letters: [
        "a", "be", "ce", "de", "e", "ef", "gie", "ha", "i", "jot", "ka", "el", "em", "en", "o", "pe", "ku", "er", "es", "te",
        "u", "fał", "wu", "iks", "igrek", "zet",
    ],
    said: &[("npm", "en pi em"), ("ai", "ej aj"), ("json", "dżejson"), ("oauth", "o auf")],
    dates: Dates {
        months: [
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
        is_month_first: false,
        joins: ["o", "do"],
        behind: ('.', &["dnia", "dniu"]),
        lasts: &["trwa", "trwał", "trwała", "trwało", "zajmuje", "zajął", "zajęła", "zajęło"],
        has_h: false,
        bends: true,
        seconds: ["sekunda", "sekundy", "sekund"],
        date: dates::polish_date,
        hour: dates::polish_hour,
    },
};
const ENGLISH: Words = Words {
    dot: "dot",
    at: "at",
    number: "number",
    and: "and",
    decimal: ('.', "point"),
    has_groups: true,
    count: Count::Big { thousand: ["one thousand", "thousand"], million: ["one million", "million"] },
    units: &[
        ("%", ["percent", "percent", "percent"]),
        ("€", ["euro", "euros", "euros"]),
        ("$", ["dollar", "dollars", "dollars"]),
        ("£", ["pound", "pounds", "pounds"]),
        ("°C", ["degree Celsius", "degrees Celsius", "degrees Celsius"]),
        ("°F", ["degree Fahrenheit", "degrees Fahrenheit", "degrees Fahrenheit"]),
        ("°", ["degree", "degrees", "degrees"]),
    ],
    signs: ["plus", "minus", "times", "equals", "less than", "more than", "at most", "at least"],
    short: &[
        ("e.g.", "for example", Always),
        ("i.e.", "that is", Always),
        ("vs.", "versus", Always),
        ("vs", "versus", Always),
        ("approx.", "approximately", Always),
        ("no.", "number", Number),
    ],
    plain: &[],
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
    dates: Dates {
        months: [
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
        is_month_first: true,
        joins: ["at", "to"],
        behind: ('/', &[]),
        lasts: &["lasts", "lasted", "takes", "took"],
        has_h: false,
        bends: false,
        seconds: ["second", "seconds", "seconds"],
        date: dates::english_date,
        hour: dates::english_hour,
    },
};
const GERMAN: Words = Words {
    dot: "Punkt",
    at: "ät",
    number: "Nummer",
    and: "und",
    decimal: (',', "Komma"),
    has_groups: true,
    count: Count::Big { thousand: ["eintausend", "tausend"], million: ["eine Million", "Millionen"] },
    units: &[
        ("%", ["Prozent", "Prozent", "Prozent"]),
        ("€", ["Euro", "Euro", "Euro"]),
        ("$", ["Dollar", "Dollar", "Dollar"]),
        ("£", ["Pfund", "Pfund", "Pfund"]),
        ("°C", ["Grad Celsius", "Grad Celsius", "Grad Celsius"]),
        ("°F", ["Grad Fahrenheit", "Grad Fahrenheit", "Grad Fahrenheit"]),
        ("°", ["Grad", "Grad", "Grad"]),
    ],
    signs: ["plus", "minus", "mal", "gleich", "weniger als", "mehr als", "höchstens", "mindestens"],
    short: &[
        ("z.b.", "zum Beispiel", Always),
        ("d.h.", "das heißt", Always),
        ("i.e.", "das heißt", Always),
        ("u.a.", "unter anderem", Always),
        ("z.t.", "zum Teil", Always),
        ("i.d.r.", "in der Regel", Always),
        ("bzw.", "beziehungsweise", Always),
        ("ca.", "circa", Always),
        ("evtl.", "eventuell", Always),
        ("ggf.", "gegebenenfalls", Always),
        ("inkl.", "inklusive", Always),
        ("vgl.", "vergleiche", Always),
        ("nr.", "Nummer", Number),
        ("usw.", "und so weiter", End),
        ("o.ä.", "oder Ähnliches", End),
    ],
    plain: &[],
    letters: [
        "ah", "beh", "zeh", "deh", "eh", "eff", "geh", "hah", "ih", "jott", "kah", "ell", "emm", "enn", "oh", "peh", "kuh",
        "err", "ess", "teh", "uh", "vau", "weh", "iks", "üpsilon", "zett",
    ],
    said: &[("oauth", "oh auth")],
    dates: Dates {
        months: [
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
        is_month_first: false,
        joins: ["um", "bis"],
        behind: ('.', &["am", "vom"]),
        lasts: &["dauert", "dauerte"],
        has_h: false,
        bends: false,
        seconds: ["Sekunde", "Sekunden", "Sekunden"],
        date: dates::german_date,
        hour: dates::german_hour,
    },
};
const SPANISH: Words = Words {
    dot: "punto",
    at: "arroba",
    number: "número",
    and: "y",
    decimal: (',', "coma"),
    has_groups: true,
    count: Count::Big { thousand: ["mil", "mil"], million: ["un millón", "millones"] },
    units: &[
        ("%", ["por ciento", "por ciento", "por ciento"]),
        ("€", ["euro", "euros", "euros"]),
        ("$", ["dólar", "dólares", "dólares"]),
        ("£", ["libra", "libras", "libras"]),
        ("°C", ["grado Celsius", "grados Celsius", "grados Celsius"]),
        ("°F", ["grado Fahrenheit", "grados Fahrenheit", "grados Fahrenheit"]),
        ("°", ["grado", "grados", "grados"]),
    ],
    signs: ["más", "menos", "por", "igual a", "menos de", "más de", "como máximo", "al menos"],
    short: &[
        ("p.ej.", "por ejemplo", Always),
        ("i.e.", "es decir", Always),
        ("aprox.", "aproximadamente", Always),
        ("núm.", "número", Number),
        ("n.º", "número", Number),
        ("nº", "número", Number),
        ("etc.", "etcétera", End),
        ("ee.uu.", "Estados Unidos", End),
    ],
    plain: &["usa"],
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
    dates: Dates {
        months: [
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
        is_month_first: false,
        joins: ["a las", "a"],
        behind: ('/', &["el", "día"]),
        lasts: &["dura", "duró", "tardó"],
        has_h: false,
        bends: false,
        seconds: ["segundo", "segundos", "segundos"],
        date: dates::spanish_date,
        hour: dates::spanish_hour,
    },
};
const FRENCH: Words = Words {
    dot: "point",
    at: "arobase",
    number: "numéro",
    and: "et",
    decimal: (',', "virgule"),
    has_groups: false,
    count: Count::Big { thousand: ["mille", "mille"], million: ["un million", "millions"] },
    units: &[
        ("%", ["pour cent", "pour cent", "pour cent"]),
        ("€", ["euro", "euros", "euros"]),
        ("$", ["dollar", "dollars", "dollars"]),
        ("£", ["livre", "livres", "livres"]),
        ("°C", ["degré Celsius", "degrés Celsius", "degrés Celsius"]),
        ("°F", ["degré Fahrenheit", "degrés Fahrenheit", "degrés Fahrenheit"]),
        ("°", ["degré", "degrés", "degrés"]),
    ],
    signs: ["plus", "moins", "fois", "égale", "moins de", "plus de", "au plus", "au moins"],
    short: &[
        ("p.ex.", "par exemple", Always),
        ("c.-à-d.", "c'est-à-dire", Always),
        ("i.e.", "c'est-à-dire", Always),
        ("env.", "environ", Number),
        ("n°", "numéro", Number),
        ("nº", "numéro", Number),
    ],
    plain: &["ci", "eu", "usa"],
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
    dates: Dates {
        months: [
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
        is_month_first: false,
        joins: ["à", "à"],
        behind: ('/', &["le"]),
        lasts: &["dure", "duré", "pris"],
        has_h: true,
        bends: false,
        seconds: ["seconde", "secondes", "secondes"],
        date: dates::french_date,
        hour: dates::french_hour,
    },
};
const PORTUGUESE: Words = Words {
    dot: "ponto",
    at: "arroba",
    number: "número",
    and: "e",
    decimal: (',', "vírgula"),
    has_groups: true,
    count: Count::Big { thousand: ["mil", "mil"], million: ["um milhão", "milhões"] },
    units: &[
        ("%", ["por cento", "por cento", "por cento"]),
        ("R$", ["real", "reais", "reais"]),
        ("€", ["euro", "euros", "euros"]),
        ("$", ["dólar", "dólares", "dólares"]),
        ("£", ["libra", "libras", "libras"]),
        ("°C", ["grau Celsius", "graus Celsius", "graus Celsius"]),
        ("°F", ["grau Fahrenheit", "graus Fahrenheit", "graus Fahrenheit"]),
        ("°", ["grau", "graus", "graus"]),
    ],
    signs: ["mais", "menos", "vezes", "igual a", "menos de", "mais de", "no máximo", "pelo menos"],
    short: &[
        ("p.ex.", "por exemplo", Always),
        ("i.e.", "isto é", Always),
        ("aprox.", "aproximadamente", Always),
        ("n.º", "número", Number),
        ("nº", "número", Number),
        ("n°", "número", Number),
    ],
    plain: &["eu", "usa"],
    letters: [
        "á", "bê", "cê", "dê", "é", "efe", "gê", "agá", "i", "jota", "cá", "ele", "eme", "ene", "ó", "pê", "quê", "erre", "esse",
        "tê", "u", "vê", "dáblio", "xis", "ípsilon", "zê",
    ],
    said: &[("oauth", "o auth")],
    dates: Dates {
        months: [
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
        is_month_first: false,
        joins: ["às", "às"],
        behind: ('/', &["dia"]),
        lasts: &["dura", "durou", "levou"],
        has_h: true,
        bends: false,
        seconds: ["segundo", "segundos", "segundos"],
        date: dates::portuguese_date,
        hour: dates::portuguese_hour,
    },
};

pub(crate) fn words_of(language: &str) -> &'static Words {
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
pub(crate) const SPELLED: &[&str] = &[
    "acp", "aws", "cli", "ci", "cpu", "cd", "css", "csv", "dns", "dll", "eu", "exe", "gpu", "html", "http", "https", "ide", "ip",
    "js", "npm", "npx", "pdf", "php", "png", "pr", "py", "rs", "sdk", "sql", "ssh", "svg", "tcp", "tls", "ts", "tsx", "tui",
    "ue", "ui", "url", "usa", "usb", "utf", "ux", "vpn", "wsl", "xml", "yml",
];

/// Units of measure: the voice knows them after a number.
pub(crate) const UNITS: &[&str] = &[
    "B", "KB", "MB", "GB", "TB", "PB", "HZ", "KHZ", "MHZ", "GHZ", "KG", "KM", "CM", "MM", "MS", "KWH", "DB", "PX", "KM/H",
    "MB/S", "GB/S",
];

/// Which of the forms for one, 2 to 4 and more a word has after `number`. Only Polish has three.
pub(crate) fn form_of(number: u32) -> usize {
    match (number, number % 100, number % 10) {
        (1, ..) => 0,
        (_, 12..=14, _) => 2,
        (.., 2..=4) => 1,
        _ => 2,
    }
}

/// Below a billion, in the basic form.
pub(crate) fn polish_number(number: u32) -> String {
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
    let mut said = Vec::new();
    for (count, forms) in
        [(number / 1_000_000, ["milion", "miliony", "milionów"]), (number / 1000 % 1000, ["tysiąc", "tysiące", "tysięcy"])]
    {
        if count > 1 {
            said.push(polish_number(count));
        }
        if count > 0 {
            said.push(forms[form_of(count)].to_string());
        }
    }
    let rest = number % 1000;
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
