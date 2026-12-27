//! What agents typed into fields that may take a code. The helper hides such a field, but a program may show the same text
//! elsewhere: no chat, no log and no agent gets it from there.

use parking_lot::Mutex;
use unimux_chat::redact::MASK;
use unimux_control::{Outcome, Step};

/// Shorter ones are too common, above all as the lines of a long text. A longer part than that may be cut on its way here.
const SHORTEST: usize = 3;
const SHORTEST_LINE: usize = 8;
const PART: usize = 60;
const MOST: usize = 500;

/// Only in memory, until unimux ends.
#[derive(Default)]
pub struct Codes(Mutex<Vec<String>>);

impl Codes {
    pub fn add(&self, step: &Step) {
        let Some(text) = step.text.as_deref().filter(|_| step.may_be_secret) else { return };
        let least = if text.trim().chars().count() > PART || text.trim().contains('\n') { SHORTEST_LINE } else { SHORTEST };
        let mut codes = self.0.lock();
        for line in text.lines() {
            // As the helper gives it: in one line, with other quotes.
            let line = line.split_whitespace().collect::<Vec<_>>().join(" ").replace('"', "'");
            let signs: Vec<char> = line.chars().collect();
            for part in signs.chunks(PART).map(String::from_iter) {
                if part.trim().chars().count() >= least && !codes.contains(&part) {
                    codes.push(part);
                }
            }
        }
        // The long ones first: one may stand in another.
        let extra = codes.len().saturating_sub(MOST);
        codes.drain(..extra);
    }

    /// `text` without the codes.
    pub fn hide(&self, text: &str) -> String {
        let mut codes = self.0.lock().clone();
        codes.sort_by_key(|code| std::cmp::Reverse(code.len()));
        codes.iter().fold(text.to_string(), |text, code| text.replace(code.as_str(), MASK))
    }

    /// A step as everybody else gets it: its codes are remembered, and none is left in it, also none of an earlier one.
    pub fn clean(&self, step: Step) -> Step {
        self.add(&step);
        let hide = |words: Option<String>| words.map(|words| self.hide(&words));
        Step { element: hide(step.element), text: hide(step.text), ..step }
    }

    /// What a step brought back, without the codes.
    pub fn out_of(&self, Outcome { text, picture, step }: Outcome) -> Outcome {
        let step = self.clean(step);
        Outcome { text: self.hide(&text), picture, step }
    }
}

#[cfg(test)]
mod tests {
    use unimux_control::StepKind;

    use super::*;

    #[test]
    fn a_typed_code_is_hidden_wherever_it_stands() {
        let codes = Codes::default();
        let step = |text: &str, may_be_secret| Step {
            text: Some(text.into()),
            may_be_secret,
            ..Step::new(StepKind::Typed, Some("Bank"))
        };
        codes.add(&step("Jan Kowalski", false));
        codes.add(&step("ab", true));
        codes.add(&step("493817", true));
        codes.add(&step(&format!("yes\nmy  \"long\" word {}", "x7".repeat(100)), true));
        let seen = codes
            .hide("yes, Jan Kowalski ab: code 493817 sent, my 'long' word x7x7x7x7x7x7x7x7x7x7x7x7x7x7x7x7x7x7x7x7x7x7x7x7x7...");
        assert_eq!(seen.matches("***").count(), 2, "{seen}");
        assert!(seen.starts_with("yes, Jan Kowalski ab: code *** sent, ***") && !seen.contains("4938"), "{seen}");
    }
}
