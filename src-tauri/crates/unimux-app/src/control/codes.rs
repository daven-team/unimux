//! What agents typed into fields that may take a code. The helper hides such a field, but a program may show the same text
//! elsewhere: no chat, no log, no picture and no agent gets it from there.

use parking_lot::Mutex;
use unimux_chat::redact::MASK;
use unimux_control::typed::{one_line, without};
use unimux_control::{Outcome, Step};

/// Shorter ones are too common, above all as the lines of a long text. A longer part than that may be cut on its way here.
const SHORTEST: usize = 3;
const SHORTEST_LINE: usize = 8;
const PART: usize = 60;
/// So many of each kind are known. The parts of one text that is as long as can be typed are fewer.
const MOST: usize = 2_000;

/// Only in memory, until unimux ends.
#[derive(Default)]
pub struct Codes(Mutex<Known>);

#[derive(Default)]
struct Known {
    /// Short texts of one line, as a code is one. No long text pushes one of them out.
    short: Vec<String>,
    /// The parts of long texts.
    parts: Vec<String>,
}

impl Codes {
    pub fn add(&self, step: &Step) {
        let Some(text) = step.text.as_deref().filter(|_| step.may_be_secret) else { return };
        let is_long = text.trim().chars().count() > PART || text.trim().contains('\n');
        let mut known = self.0.lock();
        let (all, least) = if is_long { (&mut known.parts, SHORTEST_LINE) } else { (&mut known.short, SHORTEST) };
        // As the helper gives them.
        for line in text.lines().map(one_line) {
            let signs: Vec<char> = line.chars().collect();
            for part in signs.chunks(PART).map(String::from_iter).filter(|part| part.trim().chars().count() >= least) {
                // The one that was typed last stays the longest.
                all.retain(|one| *one != part);
                all.push(part);
            }
        }
        let extra = all.len().saturating_sub(MOST);
        all.drain(..extra);
    }

    /// Every text that is hidden, for what is no text yet: a picture.
    pub fn all(&self) -> Vec<String> {
        let known = self.0.lock();
        known.short.iter().chain(&known.parts).cloned().collect()
    }

    /// `text` without the codes.
    pub fn hide(&self, text: &str) -> String {
        self.hidden_in(text).unwrap_or_else(|| text.to_string())
    }

    /// The same, when there was one in it.
    fn hidden_in(&self, text: &str) -> Option<String> {
        without(text, &self.all(), MASK)
    }

    /// Whether one of them is in `text`.
    pub fn has(&self, text: &str) -> bool {
        self.hidden_in(text).is_some()
    }

    /// A step as everybody else gets it: its codes are remembered, and none is left in it, also none of an earlier one.
    pub fn clean(&self, step: Step) -> Step {
        self.add(&step);
        let hide = |words: Option<String>| words.map(|words| self.hide(&words));
        Step { element: hide(step.element), text: hide(step.text), ..step }
    }

    /// What a step brought back, without the codes, and whether the window said one: who reads it has to hear that the program
    /// shows something else there.
    pub fn out_of(&self, Outcome { text, picture, step }: Outcome) -> (Outcome, bool) {
        let step = self.clean(step);
        let hidden = self.hidden_in(&text);
        let has_hidden = hidden.is_some();
        (Outcome { text: hidden.unwrap_or(text), picture, step }, has_hidden)
    }
}

#[cfg(test)]
mod tests {
    use unimux_control::StepKind;

    use super::*;

    fn step(text: &str, may_be_secret: bool) -> Step {
        Step { text: Some(text.into()), may_be_secret, ..Step::new(StepKind::Typed, Some("Bank")) }
    }

    #[test]
    fn a_typed_code_is_hidden_wherever_it_stands() {
        let codes = Codes::default();
        codes.add(&step("Jan Kowalski", false));
        codes.add(&step("ab", true));
        codes.add(&step("493817", true));
        codes.add(&step(&format!("yes\nmy  \"long\" word {}", "x7".repeat(100)), true));
        let seen = codes
            .hide("yes, Jan Kowalski ab: code 493817 sent, my 'long' word x7x7x7x7x7x7x7x7x7x7x7x7x7x7x7x7x7x7x7x7x7x7x7x7x7...");
        assert_eq!(seen.matches("***").count(), 2, "{seen}");
        assert!(seen.starts_with("yes, Jan Kowalski ab: code *** sent, ***") && !seen.contains("4938"), "{seen}");
    }

    /// The same long text again and again takes the place of its own lines only, and all of them are known.
    #[test]
    fn a_long_text_pushes_no_code_out() {
        let codes = Codes::default();
        codes.add(&step("493817", true));
        for nth in 0..5 {
            let lines: Vec<String> = (0..600).map(|line| format!("row {nth} of {line:05}")).collect();
            codes.add(&step(&lines.join("\n"), true));
            assert_eq!(codes.hide(&format!("{} and {}", lines[0], lines[599])), "*** and ***");
        }
        assert_eq!(codes.hide("your code: 493817"), "your code: ***");
    }

    #[test]
    fn an_ordinary_short_text_changes_nothing_that_only_has_its_signs() {
        let codes = Codes::default();
        codes.add(&step("100", true));
        let outcome = |text: &str| Outcome { text: text.into(), picture: None, step: Step::new(StepKind::Looked, None) };
        let bill = "Suma: 2100,00 zł, w tym 1000 rabatu";
        let (seen, has_hidden) = codes.out_of(outcome(bill));
        assert_eq!((seen.text.as_str(), has_hidden), (bill, false));
        let (seen, has_hidden) = codes.out_of(outcome("PIN: 100"));
        assert_eq!((seen.text.as_str(), has_hidden), ("PIN: ***", true));
    }
}
