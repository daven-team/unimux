//! From a click on the island to exactly one answer. The page gets the name of a ticket and the numbers of its buttons,
//! never the id of a request or an option, so it can only say what was drawn. A ticket is good for one request in one
//! wording, for one click, and only from half a second after the user could see it.

use super::island_card::{Drawn, Press};
use super::view::ButtonKind;

/// The second half of a double click must not answer the request that takes the place of the first.
pub const READ_MS: i64 = 500;

struct Ticket {
    name: String,
    /// The item of the model it is about.
    about: String,
    drawn: Drawn,
    /// Since when its buttons are on the screen.
    seen_at: Option<i64>,
    is_used: bool,
}

#[derive(Default)]
pub struct Tickets {
    count: u64,
    now: Option<Ticket>,
}

impl Tickets {
    /// The ticket for a card: the one there is while nothing about the card changed.
    pub fn of(&mut self, about: &str, drawn: &Drawn) -> String {
        if let Some(ticket) = self.now.as_ref().filter(|t| t.about == about && t.drawn == *drawn) {
            return ticket.name.clone();
        }
        self.count += 1;
        let name = format!("t{}", self.count);
        self.now = Some(Ticket { name: name.clone(), about: about.into(), drawn: drawn.clone(), seen_at: None, is_used: false });
        name
    }

    /// The card is on the screen.
    pub fn seen(&mut self, now: i64) {
        if let Some(ticket) = &mut self.now {
            ticket.seen_at.get_or_insert(now);
        }
    }

    /// No card: what the page still says about one counts no more.
    pub fn clear(&mut self) {
        self.now = None;
    }

    /// What the button `n` of the ticket `name` does, once. `None`: an old, early, second or foreign click.
    pub fn take(&mut self, name: &str, n: u32, now: i64) -> Option<(String, Press)> {
        let ticket = self.now.as_mut().filter(|t| t.name == name && !t.is_used)?;
        let choice = ticket.drawn.choices.get(n as usize)?;
        // To open something is no answer.
        let is_read = ticket.seen_at.is_some_and(|at| now - at >= READ_MS);
        if choice.kind != ButtonKind::Show {
            if !is_read {
                return None;
            }
            ticket.is_used = true;
        }
        Some((ticket.about.clone(), choice.press.clone()))
    }
}

#[cfg(test)]
mod tests {
    use super::super::island_card::Choice;
    use super::*;

    fn card(text: &str) -> Drawn {
        let press = |allow| Press::Cell { cell: "c".into(), token: "n.1".into(), allow, command: text.into() };
        let choice = |kind, press| Choice { kind, label: String::new(), hint: None, press };
        let choices = vec![
            choice(ButtonKind::Deny, press(false)),
            choice(ButtonKind::Show, Press::Show),
            choice(ButtonKind::Allow, press(true)),
        ];
        Drawn { text: text.into(), choices, ..Drawn::default() }
    }

    #[test]
    fn a_click_counts_once_and_not_before_the_card_could_be_read() {
        let mut tickets = Tickets::default();
        let name = tickets.of("a", &card("ls"));
        assert_eq!(tickets.take(&name, 2, 5_000), None, "not on the screen");
        tickets.seen(1_000);
        assert_eq!(tickets.take(&name, 2, 1_499), None, "early");
        assert_eq!(tickets.take(&name, 7, 2_000), None, "no such button");
        assert_eq!(tickets.take(&name, 2, 1_500), Some(("a".into(), card("ls").choices[2].press.clone())));
        assert_eq!(tickets.take(&name, 2, 1_600), None, "the second click");
        assert_eq!(tickets.take(&name, 0, 1_600), None, "another button after an answer");
    }

    #[test]
    fn every_request_and_every_wording_has_a_ticket_of_its_own() {
        let mut tickets = Tickets::default();
        let first = tickets.of("a", &card("ls"));
        tickets.seen(0);
        assert_eq!(tickets.of("a", &card("ls")), first, "drawn again");
        let other = tickets.of("a", &card("rm -r build"));
        assert_ne!(other, first);
        assert_eq!(tickets.take(&first, 2, 9_000), None, "the old wording");
        assert_eq!(tickets.take(&other, 2, 9_000), None, "nobody has seen the new one");
        tickets.seen(9_000);
        // The second half of a double click on the card before.
        let next = tickets.of("b", &card("rm -r build"));
        tickets.seen(9_010);
        assert_eq!((tickets.take(&next, 2, 9_200), tickets.take("t99", 2, 9_900)), (None, None));
        tickets.clear();
        assert_eq!(tickets.take(&next, 2, 20_000), None, "the card is gone");
    }

    #[test]
    fn to_open_it_is_no_answer() {
        let mut tickets = Tickets::default();
        let name = tickets.of("a", &card("ls"));
        assert_eq!(tickets.take(&name, 1, 0), Some(("a".into(), Press::Show)));
        assert_eq!(tickets.take(&name, 1, 0), Some(("a".into(), Press::Show)));
    }
}
