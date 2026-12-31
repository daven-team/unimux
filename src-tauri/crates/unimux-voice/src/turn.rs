//! What somebody says in one turn: which of the sound is kept, and where it is cut for the model that hears. Long pieces cost
//! much memory and come out with more mistakes, so a part has 15 to 20 seconds and ends in a pause. Nothing here knows a model.

use crate::{Heard, HeardText, KEPT_BEFORE_MS, MAX_SPEECH_MS, RATE};

/// The samples the pause detector looks at together (32 ms).
pub const WINDOW: usize = 512;

const PER_MS: usize = RATE as usize / 1000;
/// The silence kept before and after speech. A longer one in the middle is shortened to twice as much.
const KEPT: usize = KEPT_BEFORE_MS as usize * PER_MS;
/// From here a part ends at the next pause ...
const PART: usize = 15 * RATE as usize;
/// ... that is this long.
const PAUSE: usize = 300 * PER_MS;
/// Without a pause it ends here, at the best place behind it.
const LONGEST: usize = 20 * RATE as usize;
const SHORTEST: usize = 10 * RATE as usize;

#[derive(Clone, Copy)]
struct Look {
    is_speech: bool,
    /// The mean square of its samples.
    power: f32,
}

/// Samples that go to the model together, and their text once it is known.
#[derive(Clone, Default)]
struct Part {
    /// Its last sample + 1, in windows.
    end: usize,
    text: Option<HeardText>,
    /// What was heard in the language of before.
    before: Option<HeardText>,
}

/// The sound of a turn.
#[derive(Default)]
pub struct Turn {
    /// What is no whole window yet.
    rest: Vec<i16>,
    sound: Vec<i16>,
    /// One for every window of `sound`.
    looks: Vec<Look>,
    /// The end of a long silence: it comes before the speech that follows.
    waits: Vec<(Vec<i16>, Look)>,
    speech: usize,
    silence: usize,
    /// The parts that are complete.
    parts: Vec<Part>,
    /// The text of what comes after them, and up to which window it goes.
    last: Option<Part>,
    /// How many parts there were when [`Turn::work`] could not hear one.
    failed_at: Option<usize>,
}

impl Turn {
    /// `is_speech` is asked about every window in turn.
    pub fn take(&mut self, pcm: &[i16], mut is_speech: impl FnMut(&[i16]) -> bool) -> Heard {
        self.rest.extend_from_slice(pcm);
        let mut rest = std::mem::take(&mut self.rest);
        let whole = rest.len() / WINDOW * WINDOW;
        for window in rest[..whole].as_chunks::<WINDOW>().0 {
            // The page ends the turn here; what still comes is dropped.
            if self.is_full() {
                break;
            }
            let power = window.iter().map(|s| f32::from(*s).powi(2)).sum::<f32>() / WINDOW as f32;
            self.add(window, Look { is_speech: is_speech(window), power });
        }
        rest.drain(..whole);
        self.rest = rest;
        self.heard()
    }

    pub fn heard(&self) -> Heard {
        let ms = |samples: usize| u32::try_from(samples / PER_MS).unwrap_or(u32::MAX);
        Heard { speech_ms: ms(self.speech).min(MAX_SPEECH_MS), silence_ms: ms(self.silence), live: None }
    }

    fn is_full(&self) -> bool {
        self.speech >= MAX_SPEECH_MS as usize * PER_MS
    }

    fn add(&mut self, window: &[i16], look: Look) {
        if look.is_speech {
            self.speech += self.silence + WINDOW;
            self.silence = 0;
            for (window, look) in std::mem::take(&mut self.waits) {
                self.keep(&window, look);
            }
            self.keep(window, look);
        } else if self.speech == 0 {
            self.keep(window, look);
            let over = (self.sound.len().saturating_sub(KEPT)).div_ceil(WINDOW);
            self.sound.drain(..over * WINDOW);
            self.looks.drain(..over);
        } else {
            self.silence += WINDOW;
            if self.silence <= KEPT {
                self.keep(window, look);
            } else {
                self.waits.push((window.to_vec(), look));
                if self.waits.len() * WINDOW > KEPT {
                    self.waits.remove(0);
                }
            }
        }
    }

    fn keep(&mut self, window: &[i16], look: Look) {
        self.sound.extend_from_slice(window);
        self.looks.push(look);
        let from = self.open();
        let long = (self.looks.len() - from) * WINDOW;
        let pause = self.silence.min(KEPT) / WINDOW;
        if self.speech > 0 && long >= PART && self.silence >= PAUSE {
            self.cut(self.looks.len() - pause / 2);
        } else if long >= LONGEST {
            self.cut(from + SHORTEST / WINDOW + quietest(&self.looks[from + SHORTEST / WINDOW..]));
        }
    }

    fn cut(&mut self, end: usize) {
        self.parts.push(Part { end, ..Part::default() });
        self.last = None;
    }

    /// Where the part begins that still grows, in windows.
    fn open(&self) -> usize {
        self.parts.last().map_or(0, |part| part.end)
    }

    fn sound_of(&self, from: usize, end: usize) -> Option<&[i16]> {
        // A part without a word would only tempt the model to make one up.
        self.looks[from..end].iter().any(|look| look.is_speech).then(|| &self.sound[from * WINDOW..end * WINDOW])
    }

    /// Gives one complete part to `text`, if one waits: done while the user still speaks, so that the end comes quickly. A part
    /// that could not be heard waits on, and is tried again with the next one or by [`Turn::text`].
    pub fn work<E>(&mut self, text: impl FnOnce(&[i16]) -> Result<HeardText, E>) -> bool {
        let waits = self.failed_at != Some(self.parts.len()) && self.parts.iter().any(|part| part.text.is_none());
        if waits && self.next(text).is_err() {
            self.failed_at = Some(self.parts.len());
        }
        waits
    }

    /// The first part without a text gets it. False: all have one.
    fn next<E>(&mut self, text: impl FnOnce(&[i16]) -> Result<HeardText, E>) -> Result<bool, E> {
        let Some(next) = self.parts.iter().position(|part| part.text.is_none()) else { return Ok(false) };
        let from = if next == 0 { 0 } else { self.parts[next - 1].end };
        let heard = self.sound_of(from, self.parts[next].end).map(text).transpose()?;
        let (heard, part) = (heard.unwrap_or_default(), &mut self.parts[next]);
        // The new language does not fit either: it was said, or begun, before the user chose that one.
        part.text = Some(part.before.take().filter(|_| heard.is_doubtful).unwrap_or(heard));
        Ok(true)
    }

    /// Another language counts: [`Turn::text`] hears the parts once more whose text may be wrong by now. The text of
    /// before comes back when the new one is doubtful.
    pub fn hear_again(&mut self, is_wrong: impl Fn(&HeardText) -> bool) {
        let is_wrong = |part: &Part| part.text.as_ref().is_some_and(&is_wrong);
        for part in self.parts.iter_mut().filter(|part| is_wrong(part)) {
            part.before = part.text.take();
        }
        self.last = self.last.take().filter(|last| !is_wrong(last));
    }

    /// The text of the whole turn so far, doubtful when a part of it is. `text` is asked only about sound it has not heard yet;
    /// when it fails, nothing is lost.
    pub fn text<E>(&mut self, mut text: impl FnMut(&[i16]) -> Result<HeardText, E>) -> Result<HeardText, E> {
        if self.speech == 0 {
            return Ok(HeardText::default());
        }
        while self.next(&mut text)? {}
        let (from, end) = (self.open(), self.looks.len());
        // Silence that came after it changes nothing.
        let is_new = |last: &Part| self.looks[last.end..end].iter().any(|look| look.is_speech);
        if self.last.as_ref().is_none_or(is_new) {
            let heard = self.sound_of(from, end).map(text).transpose()?;
            self.last = Some(Part { end, text: Some(heard.unwrap_or_default()), before: None });
        }
        let heard: Vec<&HeardText> = self.parts.iter().chain(&self.last).filter_map(|part| part.text.as_ref()).collect();
        let text = clean(&heard.iter().map(|heard| heard.text.as_str()).collect::<Vec<_>>().join(" "));
        Ok(HeardText { text, is_doubtful: heard.iter().any(|heard| heard.is_doubtful) })
    }
}

/// The middle of the longest pause, else the quietest fifth of a second.
fn quietest(looks: &[Look]) -> usize {
    let mut best = 0..0;
    let mut from = 0;
    for (i, look) in looks.iter().enumerate() {
        if look.is_speech {
            from = i + 1;
        } else if i + 1 - from > best.len() {
            best = from..i + 1;
        }
    }
    if !best.is_empty() {
        return best.start + best.len() / 2;
    }
    const SPAN: usize = 6;
    let loud = |at: &usize| looks[*at..at + SPAN].iter().map(|look| look.power).sum::<f32>();
    (0..looks.len().saturating_sub(SPAN)).min_by(|a, b| loud(a).total_cmp(&loud(b))).unwrap_or(0) + SPAN / 2
}

/// The model writes `<unk>` for a sign it does not have.
fn clean(text: &str) -> String {
    let text = text.replace("<unk>", " ").split_whitespace().collect::<Vec<_>>().join(" ");
    // What stood between the word and its sign is gone.
    [" .", " ,", " ?", " !"].iter().fold(text, |text, gap| text.replace(gap, &gap[1..]))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECOND: usize = RATE as usize;

    fn heard(text: &str) -> Result<HeardText, ()> {
        Ok(text.into())
    }

    /// `ms` of sound: speech is loud. Every sample tells the second it comes from.
    fn sound(from: &mut usize, ms: usize, is_loud: bool) -> Vec<i16> {
        let begin = *from;
        *from += ms * PER_MS;
        (begin..*from).map(|at| if is_loud { 1000 + (at / SECOND) as i16 } else { 1 }).collect()
    }

    fn is_loud(window: &[i16]) -> bool {
        window.iter().filter(|s| **s >= 1000).count() > WINDOW / 2
    }

    /// Feeds it in pieces as the page does; (speech, ms) in turn.
    fn turn(pieces: &[(bool, usize)]) -> Turn {
        let (mut turn, mut at) = (Turn::default(), 0);
        for (loud, ms) in pieces {
            for piece in sound(&mut at, *ms, *loud).chunks(1700) {
                turn.take(piece, is_loud);
            }
        }
        turn
    }

    fn near(is: u32, wanted: u32) -> bool {
        is.abs_diff(wanted) <= 2 * WINDOW as u32 * 1000 / RATE
    }

    #[test]
    fn it_counts_the_speech_and_the_silence_after_it() {
        assert_eq!(turn(&[(false, 5000)]).heard(), Heard::default());
        let heard = turn(&[(false, 900), (true, 400), (false, 300)]).heard();
        assert!(near(heard.speech_ms, 400) && near(heard.silence_ms, 300), "{heard:?}");
        // A pause belongs to the speech once it goes on, however long it was.
        let heard = turn(&[(true, 400), (false, 5000), (true, 600)]).heard();
        assert!(near(heard.speech_ms, 6000) && heard.silence_ms == 0, "{heard:?}");
    }

    #[test]
    fn hours_of_silence_are_not_kept() {
        let quiet = turn(&[(false, 60_000)]);
        assert!(quiet.sound.len() <= KEPT, "{}", quiet.sound.len());
        let mut long = turn(&[(false, 60_000), (true, 1000), (false, 60_000), (true, 1000), (false, 60_000)]);
        // Half a second before, one between, half a one after.
        assert!(long.sound.len().abs_diff(4 * SECOND) < 4 * WINDOW, "{}", long.sound.len());
        assert_eq!(long.sound.len(), long.looks.len() * WINDOW);
        let mut lengths = Vec::new();
        long.text(|sound| {
            lengths.push(sound.len());
            heard("x")
        })
        .unwrap();
        assert_eq!(lengths, [long.sound.len()]);
    }

    #[test]
    fn five_minutes_and_no_more() {
        let mut long = turn(&[(true, 290_000), (false, 200), (true, 60_000)]);
        assert_eq!(long.heard().speech_ms, MAX_SPEECH_MS);
        assert!(long.sound.len() <= 301 * SECOND);
        let before = long.sound.len();
        long.take(&vec![1000; SECOND], is_loud);
        assert_eq!(long.sound.len(), before);
    }

    #[test]
    fn it_is_cut_in_pauses_and_every_part_is_heard_once() {
        // Sentences of 4 s with a pause of 0.4 s between them, 80 s in all.
        let mut long = turn(&[(true, 4000), (false, 400)].repeat(18));
        let heard = std::cell::RefCell::new(Vec::new());
        let mut hear = |sound: &[i16]| {
            heard.borrow_mut().push(sound.len());
            // Cut in a pause, a part begins and ends quietly.
            assert!(sound.len() < 2 * SECOND || (sound[0] == 1 || heard.borrow().len() == 1) && *sound.last().unwrap() == 1);
            Ok::<_, ()>(format!("part{}", heard.borrow().len()).as_str().into())
        };
        assert!(long.work(hear));
        let text = long.text(&mut hear).unwrap();
        let lengths = heard.borrow().clone();
        assert!(lengths[..lengths.len() - 1].iter().all(|len| (15 * SECOND..=20 * SECOND).contains(len)), "{lengths:?}");
        assert_eq!(lengths.iter().sum::<usize>(), long.sound.len());
        assert_eq!(text, "part1 part2 part3 part4 part5".into());
        // The same again costs nothing; more speech only what is new.
        assert_eq!(long.text::<()>(|_| unreachable!("it was heard")).unwrap(), text);
        long.take(&vec![1; SECOND / 5], is_loud);
        assert_eq!(long.text::<()>(|_| unreachable!("only silence came")).unwrap(), text);
        long.take(&vec![2000; SECOND], is_loud);
        assert_eq!(long.text(|_| self::heard("new")).unwrap(), "part1 part2 part3 part4 new".into());
    }

    #[test]
    fn a_doubt_about_one_part_is_one_about_all_of_it() {
        let mut long = turn(&[(true, 4000), (false, 400)].repeat(9));
        let doubtful = |text: &str| Ok::<_, ()>(HeardText { text: text.into(), is_doubtful: true });
        assert!(long.work(|_| doubtful("a")));
        assert_eq!(long.text(|_| heard("b")), doubtful("a b b"));
    }

    #[test]
    fn what_was_said_before_another_language_was_chosen_keeps_its_text() {
        let mut long = turn(&[(true, 4000), (false, 400)].repeat(14));
        let of = |text: &str, is_doubtful| Ok::<_, ()>(HeardText { text: text.into(), is_doubtful });
        // Right in the old language, wrong because of it, and one it does not matter for.
        for (text, is_doubtful) in [("zrób", false), ("prufung", true), ("test", false)] {
            assert!(long.work(|_| of(text, is_doubtful)));
        }
        long.hear_again(|heard| heard.text != "test");
        // What cannot be heard now is not lost.
        assert_eq!(long.text(|_| Err(())), Err(()));
        let mut heard = [of("zrub", true), of("Prüfung", false), of("Ende", false)].into_iter();
        assert_eq!(long.text(|_| heard.next().unwrap()), of("zrób Prüfung test Ende", false));
    }

    #[test]
    fn without_a_pause_it_is_cut_where_it_is_quietest() {
        let mut long = turn(&[(true, 13_000)]);
        // A breath the detector does not notice.
        long.take(&vec![40; WINDOW * 8], |_| true);
        let quiet = long.looks.len() - 8..=long.looks.len();
        long.take(&vec![3000; 12 * SECOND], |_| true);
        assert_eq!(long.parts.len(), 1);
        assert!(quiet.contains(&long.parts[0].end), "{} {quiet:?}", long.parts[0].end);
        // A pause too short to end a part is still better than the middle of a word.
        let mut long = turn(&[(true, 13_000), (false, 160), (true, 10_000)]);
        let end = long.parts[0].end * WINDOW;
        assert!(end.abs_diff(13_080 * PER_MS) <= 2 * WINDOW, "{end}");
        assert!(!long.text(|_| heard("x")).unwrap().text.is_empty());
    }

    #[test]
    fn a_part_of_silence_is_not_asked_about() {
        let mut long = turn(&[(true, 15_000), (false, 400)]);
        assert_eq!(long.parts.len(), 1);
        let mut asked = 0;
        long.text(|_| {
            asked += 1;
            heard("a")
        })
        .unwrap();
        assert_eq!(asked, 1);
        assert_eq!(turn(&[(false, 3000)]).text::<()>(|_| unreachable!()).unwrap(), "".into());
    }

    #[test]
    fn a_part_that_could_not_be_heard_is_tried_again_and_never_empty() {
        let mut long = turn(&[(true, 4000), (false, 400)].repeat(9));
        assert_eq!(long.parts.len(), 2);
        assert!(long.work(|_| Err("no memory")));
        // Not again and again without anything new.
        assert!(!long.work::<()>(|_| unreachable!("it just failed")));
        assert_eq!(long.text(|_| Err("no memory")), Err("no memory"));
        let mut asked = 0;
        let text = long.text(|_| {
            asked += 1;
            if asked == 2 { Err("no memory") } else { Ok("a".into()) }
        });
        assert_eq!(text, Err("no memory"));
        // Only what is missing is asked about, and then all of it is there.
        assert_eq!(long.text(|_| heard("b")).unwrap(), "a b b".into());
        // The next part tries once more.
        let mut long = turn(&[(true, 4000), (false, 400)].repeat(4));
        assert!(long.work(|_| Err("no memory")));
        long.take(&sound(&mut 0, 16_000, true), is_loud);
        long.take(&vec![1; SECOND / 2], is_loud);
        assert_eq!(long.parts.len(), 2);
        assert!(long.work(|_| heard("a")) && long.work(|_| heard("b")) && !long.work::<()>(|_| unreachable!()));
    }

    #[test]
    fn a_sign_the_model_does_not_have_goes() {
        assert_eq!(clean("Zmie\u{144}  <unk>nazw\u{119} <unk>. Dobrze<unk> , tak"), "Zmie\u{144} nazw\u{119}. Dobrze, tak");
        assert_eq!(clean("<unk>"), "");
    }
}
