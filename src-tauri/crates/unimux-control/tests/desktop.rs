//! The checks of the control on real windows. This one program is all of them, each in a process of its own:
//!
//! - without a flag it makes a Win32 desktop of its own and starts the checks there. Nobody sees that desktop, and nothing on
//!   it can reach the windows, the mouse or the keyboard of the person running this;
//! - `--checks` runs them, `--control-helper` is the real helper, `--window` the program that is used.
//!
//! `cargo test -p unimux-control --test desktop -- <part of a name>` runs some, `-- --measure` prints the numbers.

#[cfg(windows)]
#[path = "desktop/checks.rs"]
mod checks;
#[cfg(windows)]
#[path = "desktop/own_desktop.rs"]
mod own_desktop;
#[cfg(windows)]
#[path = "desktop/program.rs"]
mod program;

#[cfg(windows)]
fn main() {
    if unimux_control::helper_arg() {
        std::process::exit(unimux_control::run_helper());
    }
    let args: Vec<String> = std::env::args().skip(1).collect();
    std::process::exit(match args.first().map(String::as_str) {
        Some("--window") => program::run(&args[1..]),
        Some("--checks") => checks::run(&args[1..]),
        // Started by the control, without arguments: a copy has another name than this test.
        None if !checks::is_this_test() => program::run(&[]),
        // What `cargo test` asks when it lists the tests.
        Some("--list") => 0,
        _ => own_desktop::run_checks(&args),
    });
}

#[cfg(not(windows))]
fn main() {}
