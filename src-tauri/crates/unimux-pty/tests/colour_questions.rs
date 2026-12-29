//! A program in a cell asks its terminal for the colours (`OSC 10 ; ?`, `OSC 11 ; ?`) and to be told when they change
//! (`CSI ? 996 n`, `CSI ? 2031 h`). The questions have to reach the page and its answers the program: a console host that
//! answered by itself would say black whatever the theme. Windows only (the console host sits in between).
#![cfg(windows)]

mod common;

use std::io::{Read, Write};
use std::time::Duration;

use common::*;
use windows::Win32::System::Console::{
    CONSOLE_MODE, DISABLE_NEWLINE_AUTO_RETURN, ENABLE_PROCESSED_OUTPUT, ENABLE_VIRTUAL_TERMINAL_INPUT,
    ENABLE_VIRTUAL_TERMINAL_PROCESSING, GetStdHandle, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, SetConsoleMode,
};

const ASK: &str = "\x1b]10;?\x1b\\\x1b]11;?\x1b\\\x1b[?996n\x1b[?2031h";
const ANSWERS: &str = "\x1b]10;rgb:2a2a/2f2f/3838\x1b\\\x1b]11;rgb:ffff/ffff/ffff\x1b\\\x1b[?997;2n";
const LATER: &str = "\x1b[?997;1n";

/// The program in the cell: this test file again, started by the test below (`UNIMUX_ASK_CHILD`).
#[test]
fn ask_child() {
    if std::env::var_os("UNIMUX_ASK_CHILD").is_none() {
        return;
    }
    // SAFETY: the console handles of this process; only their modes change.
    unsafe {
        let input = GetStdHandle(STD_INPUT_HANDLE).unwrap();
        SetConsoleMode(input, CONSOLE_MODE(ENABLE_VIRTUAL_TERMINAL_INPUT.0)).unwrap();
        let output = GetStdHandle(STD_OUTPUT_HANDLE).unwrap();
        SetConsoleMode(output, ENABLE_PROCESSED_OUTPUT | ENABLE_VIRTUAL_TERMINAL_PROCESSING | DISABLE_NEWLINE_AUTO_RETURN)
            .unwrap();
    }
    let mut out = std::io::stdout();
    write!(out, "{ASK}ASKED;").unwrap();
    out.flush().unwrap();
    let mut heard = Vec::new();
    let mut buffer = [0u8; 256];
    let mut input = std::io::stdin();
    while !heard.ends_with(b"q") {
        let n = input.read(&mut buffer).unwrap();
        if n == 0 {
            break;
        }
        heard.extend_from_slice(&buffer[..n]);
    }
    write!(out, "HEARD {};", String::from_utf8_lossy(&heard).escape_debug()).unwrap();
    out.flush().unwrap();
}

#[test]
fn questions_about_colours_reach_the_page_and_its_answers_the_program() {
    let exe = std::env::current_exe().unwrap();
    let mut o = unimux_pty::conpty::SpawnOptions::new(exe.to_string_lossy(), &["--exact", "ask_child", "--nocapture"]);
    o.cols = 200;
    o.rows = 30;
    o.env = Some(std::env::vars().chain([("UNIMUX_ASK_CHILD".to_string(), "1".to_string())]).collect());
    let out = Collector::default();
    let pty = out.spawn(bundled(), &o);
    assert!(out.wait_text(Duration::from_secs(10), "ASKED;"), "{:?}", out.text());
    assert!(out.text().contains(ASK), "the console host kept a question for itself: {:?}", out.text());
    pty.write(ANSWERS.as_bytes());
    pty.write(LATER.as_bytes());
    pty.write(b"q");
    assert_eq!(out.wait_exit(Duration::from_secs(10)), Some(0));
    let heard = format!("HEARD {};", format!("{ANSWERS}{LATER}q").escape_debug());
    assert!(out.text().contains(&heard), "not what the page said: {:?}", out.text());
}
