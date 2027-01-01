//! What a review of the engine found, with a real browser on a desktop of its own, as in `tests/desktop.rs`.
//! `cargo test -p unimux-browser --test review1 -- <part of a name>`.

#[cfg(windows)]
#[path = "review1/checks.rs"]
mod checks;
#[cfg(windows)]
#[path = "desktop/own_desktop.rs"]
mod own_desktop;
#[cfg(windows)]
#[path = "attack1/site.rs"]
#[allow(dead_code)]
mod site;
#[cfg(windows)]
#[path = "desktop/stage.rs"]
#[allow(dead_code)]
mod stage;
#[cfg(windows)]
mod web;

#[cfg(windows)]
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    std::process::exit(match args.first().map(String::as_str) {
        Some("--checks") => stage::run(&args[1..], checks::ALL),
        Some("--list") => 0,
        _ => own_desktop::run_checks(&args),
    });
}

#[cfg(not(windows))]
fn main() {}
