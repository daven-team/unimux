//! What a close does: a pure table. The user closes the main window ([`Source::Close`]), asks for the end of unimux
//! ([`Source::Quit`]), or something else closes it ([`Source::Outside`]).

/// Where a close or a quit came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    /// The main window alone: its X, Alt+F4, "Close window" of the taskbar. A WM_CLOSE that another program sends to this
    /// window alone looks the same.
    Close,
    /// `File > Quit unimux`, the menu of the tray, Cmd+Q, a restart.
    Quit,
    /// The window of the event loop, which no user can close: `taskkill`, an installer. It always means the end, also right
    /// after the main window went to the background by the same call.
    Outside,
}

/// A question that holds a close.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Question {
    /// Stay in the background or end. `remember`: the answer becomes the setting.
    Background { remember: bool },
    /// End although something works or is not saved.
    Quit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    End,
    Hide,
    Ask(Question),
}

/// What of unimux goes on without its window.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Alive {
    /// An agent in the middle of a turn, a run or a cell.
    pub works: bool,
    /// The dock is on the screen. The island alone does not count: it is there at rest too.
    pub dock: bool,
    /// An automation is on and has its next time.
    pub schedule: bool,
    /// A chat goes on by itself at a certain time.
    pub resumes: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Facts {
    pub source: Source,
    /// It ends whatever anybody says: it winds down already, the session ends, an update takes over.
    pub is_ending: bool,
    /// The page cannot ask.
    pub is_page_dead: bool,
    /// The setting; `None` when nobody chose yet.
    pub background: Option<bool>,
    pub alive: Alive,
    /// `settings.confirmCloseWorking`, also as 1.2.8 left it.
    pub asks_when_working: bool,
    /// Something in the windows would be lost: agents of the cells, transfers, transactions, texts.
    pub guard: bool,
    /// The question that is open.
    pub open: Option<Question>,
}

pub fn decide(facts: &Facts) -> Verdict {
    let Facts { source, background, alive, asks_when_working, .. } = *facts;
    if facts.is_ending {
        return Verdict::End;
    }
    // An open question whether to end is not answered by closing the window, also when nothing works any more.
    if source == Source::Close && facts.open == Some(Question::Quit) && !facts.is_page_dead {
        return Verdict::Ask(Question::Quit);
    }
    if source == Source::Close {
        if background == Some(true) {
            return Verdict::Hide;
        }
        let asks = match background {
            None => alive.works || alive.dock || alive.schedule || alive.resumes,
            _ => alive.works && asks_when_working,
        };
        if asks && !facts.is_page_dead {
            return Verdict::Ask(Question::Background { remember: background.is_none() });
        }
    }
    let loses = facts.guard || (alive.works && asks_when_working);
    if loses && !facts.is_page_dead { Verdict::Ask(Question::Quit) } else { Verdict::End }
}

#[cfg(test)]
mod tests {
    use super::*;

    const REST: Alive = Alive { works: false, dock: false, schedule: false, resumes: false };
    const WORKS: Alive = Alive { works: true, ..REST };
    const DOCK: Alive = Alive { dock: true, ..REST };
    const SCHEDULE: Alive = Alive { schedule: true, ..REST };
    const RESUMES: Alive = Alive { resumes: true, ..REST };
    const ASK: Verdict = Verdict::Ask(Question::Background { remember: true });
    const ASK_ONCE: Verdict = Verdict::Ask(Question::Background { remember: false });
    const ASK_QUIT: Verdict = Verdict::Ask(Question::Quit);

    fn close(background: Option<bool>, alive: Alive) -> Facts {
        Facts {
            source: Source::Close,
            is_ending: false,
            is_page_dead: false,
            background,
            alive,
            asks_when_working: true,
            guard: false,
            open: None,
        }
    }

    #[test]
    fn the_close_of_the_window_follows_the_table_line_by_line() {
        use Verdict::{End, Hide};
        let table = [
            // Nobody chose yet: 1.2.8 and earlier. At rest it ends as it always did.
            (None, REST, End),
            (None, WORKS, ASK),
            (None, DOCK, ASK),
            (None, SCHEDULE, ASK),
            (None, RESUMES, ASK),
            // On: it hides, always and without a question.
            (Some(true), REST, Hide),
            (Some(true), WORKS, Hide),
            (Some(true), DOCK, Hide),
            (Some(true), SCHEDULE, Hide),
            (Some(true), RESUMES, Hide),
            // Off: only work that would be cut off asks, for this once.
            (Some(false), REST, End),
            (Some(false), WORKS, ASK_ONCE),
            (Some(false), DOCK, End),
            (Some(false), SCHEDULE, End),
            (Some(false), RESUMES, End),
        ];
        for (background, alive, verdict) in table {
            assert_eq!(decide(&close(background, alive)), verdict, "{background:?} {alive:?}");
        }
    }

    #[test]
    fn whoever_told_1_2_8_not_to_ask_is_not_asked_once_the_background_is_off() {
        let quiet = |background| Facts { asks_when_working: false, ..close(background, WORKS) };
        assert_eq!(decide(&quiet(Some(false))), Verdict::End);
        assert_eq!(decide(&quiet(None)), ASK, "a new question");
        assert_eq!(decide(&Facts { source: Source::Quit, ..quiet(None) }), Verdict::End);
    }

    #[test]
    fn a_quit_never_goes_to_the_background() {
        for source in [Source::Quit, Source::Outside] {
            for background in [None, Some(true), Some(false)] {
                for alive in [REST, DOCK, SCHEDULE] {
                    assert_eq!(decide(&Facts { source, ..close(background, alive) }), Verdict::End);
                }
                assert_eq!(decide(&Facts { source, ..close(background, WORKS) }), ASK_QUIT);
                assert_eq!(decide(&Facts { source, guard: true, ..close(background, REST) }), ASK_QUIT);
            }
        }
    }

    /// A transfer or a text goes on or stays in a hidden window; at the end of unimux it is lost.
    #[test]
    fn unsaved_things_ask_only_where_unimux_ends() {
        let guarded = |background, alive| decide(&Facts { guard: true, ..close(background, alive) });
        assert_eq!(guarded(None, REST), ASK_QUIT);
        assert_eq!(guarded(Some(false), DOCK), ASK_QUIT);
        assert_eq!(guarded(None, WORKS), ASK);
        assert_eq!(guarded(Some(true), REST), Verdict::Hide);
    }

    #[test]
    fn nothing_holds_an_end_that_was_decided_and_no_dead_page_is_asked() {
        for source in [Source::Close, Source::Quit, Source::Outside] {
            for background in [None, Some(true), Some(false)] {
                let facts = Facts { source, is_ending: true, guard: true, ..close(background, WORKS) };
                assert_eq!(decide(&facts), Verdict::End);
            }
            let dead = Facts { source, is_page_dead: true, guard: true, ..close(None, WORKS) };
            assert_eq!(decide(&dead), Verdict::End);
        }
        // It comes back when the window is opened.
        assert_eq!(decide(&Facts { is_page_dead: true, ..close(Some(true), REST) }), Verdict::Hide);
    }

    #[test]
    fn an_open_question_whether_to_end_is_not_answered_by_a_close() {
        let open = |open, source| decide(&Facts { source, open, ..close(Some(true), WORKS) });
        // Neither when the agents finished meanwhile, nor when the user wants no question about them.
        for background in [None, Some(true), Some(false)] {
            for alive in [REST, WORKS, DOCK] {
                for asks_when_working in [true, false] {
                    let facts = Facts { open: Some(Question::Quit), asks_when_working, ..close(background, alive) };
                    assert_eq!(decide(&facts), ASK_QUIT, "{background:?} {alive:?} {asks_when_working}");
                }
            }
        }
        assert_eq!(open(Some(Question::Background { remember: true }), Source::Outside), ASK_QUIT);
        assert_eq!(open(Some(Question::Background { remember: true }), Source::Close), Verdict::Hide);
    }
}
