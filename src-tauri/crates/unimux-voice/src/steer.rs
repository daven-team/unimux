//! How the model that hears is held to a language. It guesses among 25 and has no setting for one, and in a second of speech it
//! easily takes a neighbour. So a short sound is heard twice: as it is, and behind an opener, a sentence of two seconds in the
//! language of the user, whose words are dropped again by their times. The better text counts. What still has letters of
//! another language is [`HeardText::is_doubtful`]. Nothing here knows a model; [`crate::mask`] is the other half.

use crate::helper::floats;
use crate::{AUTO, HeardText, RATE, Speech};

/// Every language of ours: its code, its letters outside of ASCII and its opener (16 kHz, mono, i16, spoken by the voice of
/// unimux). English and German have some letters of words they took over.
const OURS: [(&str, &str, &[u8]); 6] = [
    ("pl", "ąćęłńóśźż", include_bytes!("../openers/pl.wav")),
    ("en", "éïç", include_bytes!("../openers/en.wav")),
    ("de", "äöüßéà", include_bytes!("../openers/de.wav")),
    ("es", "áéíñóúü", include_bytes!("../openers/es.wav")),
    ("fr", "àâæçèéêëîïôùûüÿœ", include_bytes!("../openers/fr.wav")),
    ("pt", "ãáâàçéêíóôõúü", include_bytes!("../openers/pt.wav")),
];

/// The head of a WAV file.
const HEAD: usize = 44;
/// The faint noise at the end of every opener.
const OPENER_REST: usize = RATE as usize * 3 / 10;
/// A longer sound is heard once: there is nothing to gain, and it would take most of a second.
const SHORT: usize = 5 * RATE as usize;
/// The time of a word may be told this much too early.
const EARLY: f32 = 0.08;
const LOUDEST_GAIN: f32 = 30.0;
const QUIETEST_GAIN: f32 = 0.1;

/// A piece of a word as the model gives it.
#[derive(Debug, Clone, PartialEq)]
pub struct Token {
    pub text: String,
    /// Seconds from the start of the sound.
    pub at: f32,
    /// The logarithm of how probable the model thinks it.
    pub sure: f32,
}

/// What the model makes of a sound.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Said {
    pub text: String,
    pub tokens: Vec<Token>,
}

type Ours = &'static (&'static str, &'static str, &'static [u8]);

/// One of our languages by its tag: `pl`, `pl-PL`.
fn ours(tag: &str) -> Option<Ours> {
    let code = tag.split(['-', '_']).next().unwrap_or_default();
    OURS.iter().find(|(known, ..)| known.eq_ignore_ascii_case(code))
}

/// The languages the user may speak, the likely one first; empty when one of them is none of ours or nobody knows any: then
/// no letter can be called wrong.
fn expected(speech: &Speech) -> Vec<Ours> {
    let tags = if speech.language == AUTO { speech.system.iter().map(String::as_str).collect() } else { vec![&*speech.language] };
    tags.into_iter().map(ours).collect::<Option<_>>().unwrap_or_default()
}

/// The code of the language the user speaks most: the chosen one, else the first of the system that is one of ours.
pub fn main_language(speech: &Speech) -> Option<&'static str> {
    let chosen = (speech.language != AUTO).then_some(&speech.language);
    chosen.into_iter().chain(&speech.system).find_map(|tag| ours(tag)).map(|(code, ..)| *code)
}

/// Whether the model may be kept from the letters that no language of ours has.
pub fn is_masked(speech: &Speech) -> bool {
    !expected(speech).is_empty()
}

/// Whether a language of ours writes this letter.
pub fn is_ours(letter: char) -> bool {
    letter.is_ascii() || letter.to_lowercase().all(|low| OURS.iter().any(|(_, letters, _)| letters.contains(low)))
}

/// Whether the text has a letter that none of these languages has. The letters of English are in all of them.
fn is_foreign(text: &str, languages: &[Ours]) -> bool {
    let is_known = |c: char| c.to_lowercase().all(|low| languages.iter().any(|(_, letters, _)| letters.contains(low)));
    !languages.is_empty() && text.chars().any(|c| c.is_alphabetic() && !c.is_ascii() && !is_known(c))
}

/// Whether the text has a letter that the chosen language does not have. Never when the model finds out the language by itself.
pub fn is_doubtful(text: &str, speech: &Speech) -> bool {
    speech.language != AUTO && is_foreign(text, &expected(speech))
}

fn words(text: &str) -> usize {
    text.split(|c: char| !c.is_alphanumeric()).filter(|word| !word.is_empty()).count()
}

/// How sure the model is of all of it.
fn sureness(tokens: &[Token]) -> f32 {
    if tokens.is_empty() { f32::NEG_INFINITY } else { tokens.iter().map(|t| t.sure).sum::<f32>() / tokens.len() as f32 }
}

/// Whether the steered text takes the place of the plain one. The opener costs words now and then, so it needs at least as many;
/// and the model has to be as sure of it, unless the plain one is surely wrong.
fn is_better(plain: &Said, steered: &Said, is_wrong: impl Fn(&str) -> bool) -> bool {
    let (before, now) = (sureness(&plain.tokens), sureness(&steered.tokens));
    let is_as_sure = now.is_finite() && now >= before;
    !steered.text.is_empty()
        && words(&steered.text) >= words(&plain.text)
        && (is_as_sure || is_wrong(&plain.text) && !is_wrong(&steered.text))
}

/// The loudness of the loud parts: the 90th percentile of windows of 25 ms.
fn loudness(sound: &[f32]) -> f32 {
    let mut powers: Vec<f32> = sound.as_chunks::<{ RATE as usize / 40 }>().0.iter().map(|w| root_mean_square(w)).collect();
    powers.sort_by(f32::total_cmp);
    powers.get((powers.len().saturating_sub(1)) * 9 / 10).copied().unwrap_or_default()
}

pub(crate) fn root_mean_square(sound: &[f32]) -> f32 {
    (sound.iter().map(|s| s * s).sum::<f32>() / sound.len().max(1) as f32).sqrt()
}

/// The opener and the sound behind it, as loud as the opener: quiet speech would get lost. And the second it begins at.
fn behind(opener: &[u8], sound: &[f32]) -> (Vec<f32>, f32) {
    let samples: Vec<i16> = opener[HEAD..].as_chunks().0.iter().map(|b| i16::from_le_bytes(*b)).collect();
    let mut all = floats(&samples);
    let begins = all.len() as f32 / RATE as f32;
    let gain = loudness(&all[..all.len() - OPENER_REST]) / loudness(sound).max(1e-6);
    let gain = gain.clamp(QUIETEST_GAIN, LOUDEST_GAIN);
    all.extend(sound.iter().map(|s| (s * gain).clamp(-1.0, 1.0)));
    (all, begins)
}

/// What was said from this second on.
fn after(said: Said, begins: f32) -> Said {
    let tokens: Vec<Token> = said.tokens.into_iter().filter(|token| token.at >= begins - EARLY).collect();
    let text = tokens.iter().map(|token| token.text.as_str()).collect::<String>().replace('\u{2581}', " ");
    // The end of the sentence before.
    Said { text: text.trim_start_matches(['.', ',', ':', ';', '?', '!', ' ']).trim_end().into(), tokens }
}

/// The text of a sound; `listen` is the model.
pub fn hear<E>(mut listen: impl FnMut(&[f32]) -> Result<Said, E>, sound: &[i16], speech: &Speech) -> Result<HeardText, E> {
    let sound = floats(sound);
    let mut said = listen(&sound)?;
    let languages = expected(speech);
    let is_wrong = |text: &str| is_foreign(text, &languages);
    let is_chosen = speech.language != AUTO;
    if let Some((_, _, opener)) = languages.first()
        && (is_wrong(&said.text) || is_chosen && sound.len() <= SHORT)
    {
        let (all, begins) = behind(opener, &sound);
        let steered = after(listen(&all)?, begins);
        // Who mixes languages may well have spoken another one: there only how sure the model is counts.
        if is_better(&said, &steered, |text| is_chosen && is_wrong(text)) {
            said = steered;
        }
    }
    Ok(HeardText { is_doubtful: is_doubtful(&said.text, speech), text: said.text })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn speech(language: &str, system: &[&str]) -> Speech {
        Speech { language: language.into(), system: system.iter().map(ToString::to_string).collect() }
    }

    /// Words as the model gives them, one every tenth of a second from `at` on.
    fn said(text: &str, at: f32, sure: f32) -> Said {
        let token = |(i, word): (usize, &str)| Token { text: format!("\u{2581}{word}"), at: at + i as f32 / 10.0, sure };
        Said { text: text.into(), tokens: text.split_whitespace().enumerate().map(token).collect() }
    }

    const OPENER: &str = "Dobrze, mówię teraz po polsku.";

    /// A model that hears `plain`, and `steered` when the opener of this language comes before it. Gives the text and how often
    /// it was asked.
    fn heard(speech: &Speech, seconds: usize, plain: (&str, f32), steered: (&str, f32)) -> (HeardText, usize) {
        let mut asked = Vec::new();
        let sound = vec![3000; seconds * RATE as usize];
        let listen = |sound: &[f32]| {
            asked.push(sound.len());
            if asked.len() == 1 {
                return Ok::<_, ()>(said(plain.0, 0.5, plain.1));
            }
            let begins = (sound.len() - asked[0]) as f32 / RATE as f32;
            let mut all = said(OPENER, 0.1, -0.01);
            all.tokens.extend(said(steered.0, begins + 0.4, steered.1).tokens);
            Ok(all)
        };
        (hear(listen, &sound, speech).unwrap(), asked.len())
    }

    #[test]
    fn the_steered_text_counts_when_it_is_as_long_and_the_model_as_sure() {
        let polish = speech("pl", &[]);
        let text = |plain, steered| heard(&polish, 2, plain, steered).0.text;
        assert_eq!(text(("Hajkub se klej.", -0.4), ("Hej, kup se klej.", -0.2)), "Hej, kup se klej.");
        assert_eq!(text(("Hej, kup se klej.", -0.2), ("Hej, kup są klej.", -0.4)), "Hej, kup se klej.");
        // A lost word, or all of them.
        assert_eq!(text(("Hej, kup klej.", -0.4), ("kup klej.", -0.1)), "Hej, kup klej.");
        assert_eq!(text(("Tak.", -0.9), ("", 0.0)), "Tak.");
        // The plain one heard nothing.
        assert_eq!(text(("", 0.0), ("Tak.", -0.9)), "Tak.");
        // Letters of another language are surely wrong, however sure the model is.
        assert_eq!(text(("Ať je to.", -0.1), ("A co to?", -0.5)), "A co to?");
        let both = heard(&polish, 2, ("Ať je to.", -0.1), ("Ať co to.", -0.5)).0;
        assert_eq!(both, HeardText { text: "Ať je to.".into(), is_doubtful: true });
    }

    #[test]
    fn the_words_of_the_opener_and_its_last_sign_go() {
        let token = |text: &str, at| Token { text: text.into(), at, sure: 0.0 };
        let tokens =
            vec![token("\u{2581}polsku", 1.7), token(".", 1.93), token("\u{2581}Ku", 2.1), token("p", 2.3), token(".", 2.5)];
        let left = after(Said { text: String::new(), tokens }, 2.0);
        assert_eq!((left.text.as_str(), left.tokens.len()), ("Kup.", 4));
    }

    #[test]
    fn only_a_short_sound_is_heard_twice_unless_it_is_surely_wrong() {
        let polish = speech("pl", &[]);
        let right = ("Tak, jasne.", -0.1);
        assert_eq!(heard(&polish, 5, right, right).1, 2);
        assert_eq!(heard(&polish, 6, right, right).1, 1);
        assert_eq!(heard(&polish, 6, ("Tak, ясне.", -0.1), right), (HeardText { text: right.0.into(), is_doubtful: false }, 2));
        let (text, asked) = heard(&polish, 6, ("Tak, ясне.", -0.1), ("Так, ясне.", -0.2));
        assert!(text.is_doubtful && asked == 2, "{text:?}");
        // English words in between are no reason to doubt, and neither is a word that English took over.
        assert!(!is_doubtful("Zrób commit i push do main, żółć!", &polish));
        assert!(!is_doubtful("The café is naïve.", &speech("en", &[])) && is_doubtful("Señor", &speech("en", &[])));
    }

    #[test]
    fn auto_uses_the_opener_only_for_letters_of_nobody_and_never_doubts() {
        let polish = speech(AUTO, &["pl-PL", "en-US"]);
        assert_eq!(
            heard(&polish, 2, ("Tak jasne", -0.5), ("Tak, jasne.", -0.1)),
            (HeardText { text: "Tak jasne".into(), ..HeardText::default() }, 1)
        );
        assert_eq!(heard(&polish, 2, ("Ano jasně", -0.5), ("Tak, jasne.", -0.1)).0.text, "Tak, jasne.");
        // Spanish on a Polish computer: the opener makes nothing better of it.
        let spanish = heard(&polish, 2, ("Hasta mañana.", -0.1), ("Asta maniana.", -0.9));
        assert_eq!(spanish, (HeardText { text: "Hasta mañana.".into(), is_doubtful: false }, 2));
        // A language we know nothing about, or no list: nobody can say what is wrong.
        for system in [&["cs", "pl"][..], &["pl", "uk-UA"], &[]] {
            assert_eq!(heard(&speech(AUTO, system), 2, ("Ano, jasně так", -0.5), ("Tak.", 0.0)).1, 1, "{system:?}");
            assert!(!is_masked(&speech(AUTO, system)) && is_masked(&speech("pl", system)));
        }
        assert!(is_masked(&polish) && !is_masked(&speech("cs", &["pl"])));
    }

    #[test]
    fn a_quiet_and_a_loud_sound_are_brought_to_the_opener() {
        for (_, _, opener) in OURS {
            // 16 kHz, mono, 16 bits, and nothing but sound behind the head.
            assert_eq!((&opener[..4], &opener[36..40]), (&b"RIFF"[..], &b"data"[..]));
            assert_eq!((opener[20], opener[22], &opener[24..28], opener[34]), (1, 1, &RATE.to_le_bytes()[..], 16));
            let (all, begins) = behind(opener, &[]);
            assert!((1.5..3.0).contains(&begins), "{begins}");
            let speech = &all[..all.len() - OPENER_REST];
            let wanted = loudness(speech);
            for level in [0.004, 0.05, 0.5] {
                let sound = vec![level; RATE as usize];
                let (all, _) = behind(opener, &sound);
                let is = loudness(&all[all.len() - sound.len()..]);
                assert!((is - wanted).abs() < 0.01, "{level}: {is} {wanted}");
            }
            // Next to nothing stays quiet, and silence silence.
            let faint = |level: f32| loudness(&behind(opener, &[level; 16_000]).0[all.len()..]);
            assert!((faint(0.0001) - 0.003).abs() < 1e-4 && faint(0.0) == 0.0);
        }
    }
}
