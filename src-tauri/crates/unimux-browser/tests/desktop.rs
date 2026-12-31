//! The checks of the browser with real pages. This program starts itself again on a Win32 desktop of its own: nobody sees that
//! desktop, and nothing on it can reach the windows, the mouse or the keyboard of the person running this. The pages come from
//! the fake web, the data folder is a temporary one.
//!
//! `cargo test -p unimux-browser --test desktop -- <part of a name>` runs some. Those that begin
//! with `asked_` run only that way.

#[cfg(windows)]
#[path = "desktop/agent.rs"]
mod agent;
#[cfg(windows)]
#[path = "desktop/checks.rs"]
mod checks;
#[cfg(windows)]
#[path = "desktop/own_desktop.rs"]
mod own_desktop;
#[cfg(windows)]
#[path = "desktop/stage.rs"]
mod stage;
#[cfg(windows)]
mod web;

#[cfg(windows)]
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    std::process::exit(match args.first().map(String::as_str) {
        Some("--checks") => stage::run(&args[1..], &[checks::ALL, agent::ALL].concat()),
        // What `cargo test` asks when it lists the tests.
        Some("--list") => 0,
        _ => own_desktop::run_checks(&args),
    });
}

#[cfg(not(windows))]
fn main() {}
