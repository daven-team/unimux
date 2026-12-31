//! What the output that a replay tail had to drop left switched on in the terminal: a program sets its mouse, paste and key
//! modes and the alternate screen once, at its start, and a long session drops exactly these bytes first. Without them a
//! replayed terminal (a page loaded again, a grid moved to another window) sent no clicks to the program any more.
//!
//! [`TerminalModes::feed`] reads every dropped byte once; [`TerminalModes::restore`] is what goes in front of the kept bytes.

use std::collections::BTreeSet;

/// Private modes that are on in a fresh terminal: line wrap and the visible cursor.
const ON_AT_START: [u16; 2] = [7, 25];
/// Never restored: 132 columns (it clears the screen), saving the cursor, and a frame being drawn (its end may never come).
const SKIPPED: [u16; 3] = [3, 1048, 2026];
const ALTERNATE: [u16; 3] = [47, 1047, 1049];
/// The longest control sequence that is kept over the cut, and the most modes remembered.
const MAX_SEQUENCE: usize = 128;
const MAX_MODES: usize = 64;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
enum State {
    #[default]
    Text,
    /// After ESC, and its intermediate bytes.
    Escape,
    Csi,
    /// The text of an OSC, or of a DCS, APC, PM or SOS; `true` after an ESC that may end it.
    Osc(bool),
    Other(bool),
}

#[derive(Debug, Default)]
pub struct TerminalModes {
    state: State,
    /// The control sequence being read, from its ESC on.
    sequence: Vec<u8>,
    alternate: Option<u16>,
    on: BTreeSet<u16>,
    /// The modes of [`ON_AT_START`] that were switched off.
    off: BTreeSet<u16>,
    keypad: bool,
}

impl TerminalModes {
    pub fn feed(&mut self, bytes: &[u8]) {
        let mut rest = bytes;
        while let Some(&byte) = rest.first() {
            if self.state == State::Text {
                // Most output is text: go straight to the next ESC.
                let Some(at) = rest.iter().position(|b| *b == 0x1b) else { return };
                rest = &rest[at + 1..];
                self.begin();
                continue;
            }
            rest = &rest[1..];
            self.step(byte);
        }
    }

    fn begin(&mut self) {
        self.state = State::Escape;
        self.sequence.clear();
        self.sequence.push(0x1b);
    }

    fn step(&mut self, byte: u8) {
        match self.state {
            State::Text => {}
            State::Osc(ending) | State::Other(ending) => {
                let is_osc = matches!(self.state, State::Osc(_));
                self.state = match byte {
                    0x18 | 0x1a => State::Text,
                    0x07 if is_osc => State::Text,
                    b'\\' if ending => State::Text,
                    _ if is_osc => State::Osc(byte == 0x1b),
                    _ => State::Other(byte == 0x1b),
                };
            }
            _ if byte == 0x1b => self.begin(),
            _ if byte == 0x18 || byte == 0x1a => self.state = State::Text,
            State::Escape => {
                self.sequence.push(byte);
                match byte {
                    b'[' if self.sequence.len() == 2 => self.state = State::Csi,
                    b']' if self.sequence.len() == 2 => self.state = State::Osc(false),
                    b'P' | b'X' | b'^' | b'_' if self.sequence.len() == 2 => self.state = State::Other(false),
                    0x30..=0x7e => {
                        if self.sequence.len() == 2 {
                            self.escape(byte);
                        }
                        self.state = State::Text;
                    }
                    _ if self.sequence.len() > MAX_SEQUENCE => self.state = State::Text,
                    _ => {}
                }
            }
            State::Csi => {
                if self.sequence.len() < MAX_SEQUENCE {
                    self.sequence.push(byte);
                }
                if (0x40..=0x7e).contains(&byte) {
                    self.state = State::Text;
                    self.csi(byte);
                }
            }
        }
    }

    fn escape(&mut self, last: u8) {
        match last {
            b'=' => self.keypad = true,
            b'>' => self.keypad = false,
            // A full reset.
            b'c' => *self = Self::default(),
            _ => {}
        }
    }

    fn csi(&mut self, last: u8) {
        let body = &self.sequence[2..self.sequence.len().max(3) - 1];
        if last == b'p' && body == b"!" {
            // A soft reset.
            self.on.remove(&1);
            self.off.clear();
            self.keypad = false;
            return;
        }
        if !matches!(last, b'h' | b'l') || self.sequence.len() >= MAX_SEQUENCE {
            return;
        }
        let Some(params) = body.strip_prefix(b"?").and_then(|p| std::str::from_utf8(p).ok()) else { return };
        let modes: Vec<u16> = params.split(';').filter_map(|p| p.parse().ok()).collect();
        for mode in modes {
            self.set(mode, last == b'h');
        }
    }

    fn set(&mut self, mode: u16, on: bool) {
        if SKIPPED.contains(&mode) {
            return;
        }
        if ALTERNATE.contains(&mode) {
            self.alternate = on.then_some(mode);
        } else if ON_AT_START.contains(&mode) {
            if on {
                self.off.remove(&mode)
            } else {
                self.off.insert(mode)
            };
        } else if !on {
            self.on.remove(&mode);
        } else if self.on.len() < MAX_MODES {
            self.on.insert(mode);
        }
    }

    /// The control sequences that bring a fresh terminal to this state, with the beginning of a sequence the cut went
    /// through. The alternate screen comes first: the page knows by it that the screen may lack parts (TerminalManager.ts).
    pub fn restore(&self) -> Vec<u8> {
        let mut out = Vec::new();
        for (mode, end) in
            self.alternate.iter().chain(&self.on).map(|mode| (mode, 'h')).chain(self.off.iter().map(|mode| (mode, 'l')))
        {
            out.extend_from_slice(format!("\x1b[?{mode}{end}").as_bytes());
        }
        if self.keypad {
            out.extend_from_slice(b"\x1b=");
        }
        match self.state {
            State::Text => {}
            State::Escape | State::Csi => out.extend_from_slice(&self.sequence),
            // The rest of a text nobody can read any more: into a command no terminal knows.
            State::Osc(ending) | State::Other(ending) => {
                out.extend_from_slice(if matches!(self.state, State::Osc(_)) { b"\x1b]7777;" } else { b"\x1b_" });
                if ending {
                    out.push(0x1b);
                }
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn after(bytes: &[u8]) -> String {
        let mut modes = TerminalModes::default();
        modes.feed(bytes);
        String::from_utf8(modes.restore()).unwrap()
    }

    #[test]
    fn keeps_what_is_on_and_forgets_what_was_switched_off() {
        assert_eq!(after(b"plain \x1b[31mtext\x1b[0m"), "");
        assert_eq!(after(b"\x1b[?1049h\x1b[?1003h\x1b[?1006h x \x1b[?2004h"), "\x1b[?1049h\x1b[?1003h\x1b[?1006h\x1b[?2004h");
        assert_eq!(after(b"\x1b[?1000;1002;1006h\x1b[?1000;1002l"), "\x1b[?1006h");
        assert_eq!(after(b"\x1b[?1049h\x1b[?1049l\x1b[?25l"), "\x1b[?25l");
        assert_eq!(after(b"\x1b[?25l\x1b[?25h\x1b[?7l\x1b[?7h"), "");
        assert_eq!(after(b"\x1b[?2026h\x1b[?1048h\x1b[4h"), "", "no frame that never ends, no saved cursor, no ANSI modes");
    }

    #[test]
    fn a_reset_of_the_terminal_counts() {
        assert_eq!(after(b"\x1b[?1003h\x1b[?1049h\x1b=\x1bc"), "");
        assert_eq!(after(b"\x1b[?1h\x1b=\x1b[?25l\x1b[?1003h\x1b[!p"), "\x1b[?1003h");
        assert_eq!(after(b"\x1b=\x1b(B"), "\x1b=");
    }

    #[test]
    fn a_sequence_cut_in_two_is_whole_again() {
        let stream = b"\x1b[?1049h\x1b[?1003h\x1b]52;c;aGk=\x07\x1b[38;5;12mX\x1bP1$r\x1b\\\x1b[?25l";
        for cut in 0..=stream.len() {
            let mut modes = TerminalModes::default();
            modes.feed(&stream[..cut]);
            let mut whole = modes.restore();
            whole.extend_from_slice(&stream[cut..]);
            let mut again = TerminalModes::default();
            again.feed(&whole);
            assert_eq!(again.restore(), b"\x1b[?1049h\x1b[?1003h\x1b[?25l", "cut at {cut}");
        }
        assert_eq!(after(b"\x1b[?10"), "\x1b[?10");
        assert_eq!(after(b"\x1b]0;a title"), "\x1b]7777;");
    }

    #[test]
    fn modes_in_the_text_of_a_command_do_not_count() {
        assert_eq!(after(b"\x1b]0;[?1003h\x07"), "");
        assert_eq!(after(b"\x1bPq[?1003h\x07still\x1b\\"), "");
    }
}
