//! Whose turn runs, in every chat and every cell. Programs of the computer and the browser are used only while the user is there: in a turn
//! they began or joined, or in one that an agent began on behalf of such a turn. What nobody can tell counts as nobody.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use unimux_chat::TurnOrigin;

/// The CLI says that a prompt came so soon after the Enter of the user: it is theirs.
const PROMPT_AFTER: Duration = Duration::from_secs(5);

/// The turn that runs in a chat.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Turn {
    pub origin: TurnOrigin,
    /// The user began it, or said something into it.
    pub is_users: bool,
    /// Never the one of another turn of the same chat.
    pub number: u64,
}

/// What the CLI of a cell says about its turns.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default)]
enum Tells {
    /// Nothing, or nothing yet.
    #[default]
    Nothing,
    /// That one is over (Codex).
    End,
    /// Every prompt and every end (Claude Code).
    All,
}

#[derive(Debug, Default)]
struct Cell<N> {
    tells: Tells,
    /// The user pressed Enter after a text, and no prompt came of it yet; what they had stopped and refused by then.
    entered: Option<(Instant, N)>,
    /// The turn that runs, and whether it is the user's; without a word of the CLI the last one that began.
    turn: Option<bool>,
    /// Another one after every beginning and every end.
    number: u64,
}

impl<N> Cell<N> {
    fn turns_to(&mut self, turn: Option<bool>) {
        self.number += 1;
        self.turn = turn;
    }
}

/// The cells, by what the keyboard and their CLIs say. `Some` of a method: a turn of the user begins, or they say something into
/// it. Only that lifts a stop, and none that came after they wrote it: the number is the one [`Cells::entered`] got.
#[derive(Debug, Default)]
pub struct Cells<N>(HashMap<String, Cell<N>>);

impl<N: Clone + Default> Cells<N> {
    /// Whether the turn that runs is the user's; `None`: none runs.
    pub fn turn(&self, cell: &str) -> Option<bool> {
        self.0.get(cell)?.turn
    }

    /// What tells the turn that runs, or the rest since the last one, from every other one of this cell.
    pub fn number(&self, cell: &str) -> u64 {
        self.0.get(cell).map_or(0, |cell| cell.number)
    }

    /// The user wrote something and pressed Enter in the terminal. `nos`: how often they said no right then ([`super::Follower::nos`]). That the
    /// agent got it only its CLI can tell: where it tells its prompts the Enter alone is nothing, and where it tells its ends
    /// it is nothing before that one. It may have been the answer to a question of the CLI.
    pub fn entered(&mut self, cell: &str, nos: N, now: Instant) -> Option<N> {
        let cell = self.0.entry(cell.to_string()).or_default();
        cell.entered = Some((now, nos.clone()));
        let is_told = cell.tells == Tells::All || cell.tells == Tells::End && cell.turn.is_some();
        if is_told {
            return None;
        }
        if cell.turn != Some(true) {
            cell.turns_to(Some(true));
        }
        Some(nos)
    }

    /// unimux wrote something into the terminal and sent it: a queue, a team, a routine, a snippet.
    pub fn delivered(&mut self, cell: &str) {
        let cell = self.0.entry(cell.to_string()).or_default();
        cell.entered = None;
        if cell.tells != Tells::All {
            cell.turns_to(Some(false));
        }
    }

    /// The CLI has a prompt. One that comes while a turn runs begins another one: nobody tells that a turn was broken off.
    pub fn prompted(&mut self, cell: &str, now: Instant) -> Option<N> {
        let cell = self.0.entry(cell.to_string()).or_default();
        cell.tells = Tells::All;
        let entered = cell.entered.take().filter(|(at, _)| now.saturating_duration_since(*at) <= PROMPT_AFTER);
        cell.turns_to(Some(entered.is_some()));
        entered.map(|(_, nos)| nos)
    }

    /// The CLI is done with its turn; `all`: it tells its prompts too.
    pub fn ended(&mut self, cell: &str, all: bool, now: Instant) {
        let cell = self.0.entry(cell.to_string()).or_default();
        cell.tells = if all { Tells::All } else { cell.tells.max(Tells::End) };
        // What the user wrote meanwhile goes out now.
        cell.entered = cell.entered.take().filter(|_| all).map(|(_, nos)| (now, nos));
        cell.turns_to(None);
    }

    /// The user pressed what breaks a turn off (Esc, Ctrl+C); no CLI says so. False when there was nothing to break off.
    pub fn broken_off(&mut self, cell: &str) -> bool {
        let Some(cell) = self.0.get_mut(cell).filter(|cell| cell.turn.is_some() || cell.entered.is_some()) else { return false };
        cell.entered = None;
        cell.turns_to(None);
        true
    }

    /// The CLI or the cell is gone: the next one says for itself what it tells.
    pub fn gone(&mut self, cell: &str) {
        if let Some(cell) = self.0.get_mut(cell) {
            *cell = Cell { number: cell.number + 1, ..Cell::default() };
        }
    }

    /// The cell is closed for good.
    pub fn forget(&mut self, cell: &str) {
        self.0.remove(cell);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LATER: Duration = Duration::from_secs(60);

    #[test]
    fn a_prompt_is_the_users_only_right_after_their_enter() {
        let (mut cells, now) = (Cells::default(), Instant::now());
        assert_eq!(cells.turn("a"), None);
        assert_eq!(cells.prompted("a", now), None, "a prompt that unimux gave the CLI at its start");
        assert_eq!(cells.turn("a"), Some(false));
        cells.ended("a", true, now);
        assert_eq!(cells.turn("a"), None);
        // The Enter alone is no turn of a CLI that tells its prompts.
        assert_eq!(cells.entered("a", 3, now), None);
        assert_eq!(cells.turn("a"), None);
        assert_eq!(cells.prompted("a", now + Duration::from_secs(1)), Some(3));
        assert_eq!(cells.turn("a"), Some(true));
        cells.ended("a", true, now);
        assert_eq!(cells.prompted("a", now), None, "one Enter is one prompt");
        cells.entered("a", 3, now);
        assert_eq!(cells.prompted("a", now + LATER), None);
        // What unimux sent after it takes its place.
        cells.entered("a", 3, now);
        cells.delivered("a");
        assert_eq!(cells.prompted("a", now), None);
    }

    #[test]
    fn what_the_user_wrote_into_a_turn_is_the_next_one() {
        let (mut cells, now) = (Cells::default(), Instant::now());
        cells.entered("a", 0, now);
        cells.prompted("a", now);
        assert_eq!(cells.entered("a", 1, now), None, "it may have been a menu: the prompt says that the agent got it");
        cells.ended("a", true, now + LATER);
        assert_eq!(cells.prompted("a", now + LATER), Some(1), "as it was when they wrote it");
        // Not into one of somebody else, before the CLI has it.
        cells.prompted("a", now + LATER);
        assert_eq!(cells.entered("a", 1, now + LATER), None);
    }

    #[test]
    fn every_turn_of_a_cell_has_a_number_of_its_own() {
        let (mut cells, now) = (Cells::default(), Instant::now());
        let mut seen = std::collections::HashSet::from([cells.number("a")]);
        cells.entered("a", 0, now);
        cells.prompted("a", now);
        assert!(seen.insert(cells.number("a")));
        // Broken off with Esc, which Claude Code does not tell, so the next prompt says it.
        cells.entered("a", 0, now);
        assert!(!seen.insert(cells.number("a")), "still the same one");
        cells.prompted("a", now);
        assert!(seen.insert(cells.number("a")));
        assert!(cells.broken_off("a") && cells.turn("a").is_none() && !cells.broken_off("a"));
        assert!(seen.insert(cells.number("a")));
        cells.prompted("a", now);
        cells.gone("a");
        assert!(seen.insert(cells.number("a")));
        cells.entered("a", 0, now);
        assert!(cells.turn("a") == Some(true) && seen.insert(cells.number("a")));
        cells.delivered("a");
        assert!(seen.insert(cells.number("a")));
        // What was sent right before is broken off as well.
        cells.prompted("b", now);
        cells.ended("b", true, now);
        cells.entered("b", 0, now);
        assert!(cells.broken_off("b"));
        assert_eq!(cells.prompted("b", now), None);
    }

    #[test]
    fn a_cli_that_says_less_goes_by_the_enter() {
        let (mut cells, now) = (Cells::default(), Instant::now());
        assert_eq!(cells.entered("a", 0, now), Some(0));
        assert_eq!(cells.turn("a"), Some(true));
        cells.delivered("a");
        assert_eq!(cells.turn("a"), Some(false));
        assert_eq!(cells.entered("a", 0, now), Some(0));
        cells.ended("a", false, now);
        assert_eq!(cells.turn("a"), None, "Codex says that it is over");
        assert_eq!(cells.entered("a", 0, now), Some(0));
        assert_eq!(cells.entered("a", 1, now), None, "its turn runs: this may have been a menu");
        assert!(cells.broken_off("a"));
        assert_eq!(cells.entered("a", 1, now), Some(1));
        cells.ended("a", false, now);
        cells.delivered("a");
        assert_eq!((cells.entered("a", 1, now), cells.turn("a")), (None, Some(false)), "it stays the turn of unimux");
        cells.gone("a");
        assert_eq!(cells.turn("a"), None);
    }
}
