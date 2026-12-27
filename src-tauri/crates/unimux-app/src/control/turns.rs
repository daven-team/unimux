//! Whose turn runs, in every chat and every cell. Programs of the computer are used only while the user is there: in a turn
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
struct Cell {
    tells: Tells,
    /// The user pressed Enter after a text, and no prompt came of it yet; what they had stopped and refused by then.
    entered: Option<(Instant, u64)>,
    /// The turn that runs, and whether it is the user's; without a word of the CLI the last one that began.
    turn: Option<bool>,
}

/// The cells, by what the keyboard and their CLIs say. `Some` of a method: a turn of the user begins, or they say something into
/// it. Only that lifts a stop, and none that came after they wrote it: the number is the one [`Cells::entered`] got.
#[derive(Debug, Default)]
pub struct Cells(HashMap<String, Cell>);

impl Cells {
    /// Whether the turn that runs is the user's; `None`: none runs.
    pub fn turn(&self, cell: &str) -> Option<bool> {
        self.0.get(cell)?.turn
    }

    /// The user wrote something and pressed Enter in the terminal. `nos`: [`unimux_control::Control::nos`] right then.
    pub fn entered(&mut self, cell: &str, nos: u64, now: Instant) -> Option<u64> {
        let cell = self.0.entry(cell.to_string()).or_default();
        cell.entered = Some((now, nos));
        if cell.tells != Tells::All {
            cell.turn = Some(true);
        }
        // Into their own turn: they say something to it.
        (cell.turn == Some(true)).then_some(nos)
    }

    /// unimux wrote something into the terminal and sent it: a queue, a team, a routine, a snippet.
    pub fn delivered(&mut self, cell: &str) {
        let cell = self.0.entry(cell.to_string()).or_default();
        cell.entered = None;
        if cell.tells != Tells::All {
            cell.turn = Some(false);
        }
    }

    /// The CLI has a prompt.
    pub fn prompted(&mut self, cell: &str, now: Instant) -> Option<u64> {
        let cell = self.0.entry(cell.to_string()).or_default();
        cell.tells = Tells::All;
        let entered = cell.entered.take().filter(|(at, _)| now.saturating_duration_since(*at) <= PROMPT_AFTER);
        cell.turn = Some(entered.is_some());
        entered.map(|(_, nos)| nos)
    }

    /// The CLI is done with its turn; `all`: it tells its prompts too.
    pub fn ended(&mut self, cell: &str, all: bool, now: Instant) {
        let cell = self.0.entry(cell.to_string()).or_default();
        cell.tells = if all { Tells::All } else { cell.tells.max(Tells::End) };
        // What the user wrote meanwhile goes out now.
        cell.entered = cell.entered.filter(|_| all).map(|(_, nos)| (now, nos));
        cell.turn = None;
    }

    /// The CLI or the cell is gone: the next one says for itself what it tells.
    pub fn gone(&mut self, cell: &str) {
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
        assert_eq!(cells.entered("a", 1, now), Some(1), "into their own turn");
        cells.ended("a", true, now + LATER);
        assert_eq!(cells.prompted("a", now + LATER), Some(1), "as it was when they wrote it");
        // Not into one of somebody else, before the CLI has it.
        cells.prompted("a", now + LATER);
        assert_eq!(cells.entered("a", 1, now + LATER), None);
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
        cells.gone("a");
        assert_eq!(cells.turn("a"), None);
    }
}
