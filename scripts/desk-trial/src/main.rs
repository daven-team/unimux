//! The desk trial: can a dock and a pill of web pages stand above every program without ever taking the keyboard?
//!
//!   node ../msvc-run.mjs cargo build --release        (in this folder, with a CARGO_TARGET_DIR outside the repository)
//!   desk-trial <scenario> <folder for the results>
//!
//! focus  twenty clicks against every way to build such a window     tip    the label of a face
//! hit    which pixels take a click, at 100, 125 and 150 percent     look   pictures of the outline, light and dark
//! top    above a full-screen program and after it                   cost   private memory of all processes
//! build  how long the UI thread and the terminals wait              cpu, dots   processor at rest and with a moving mark
//! shared two pages in one process, only for information
//!
//! `DESK_WAY=covered` builds the windows with Tauri instead of the own way of `composed.rs`. `DESK_FAR=1` runs cost, cpu,
//! dots, build and look on the desktop of the user, far outside every screen, without a click.
//!
//! The windows open on a desktop of their own (CreateDesktop), which no screen shows and no mouse reaches, so a run never
//! touches the desktop somebody works on. A job ends everything the run started, at the latest after a minute.

#[cfg(windows)]
mod app;
#[cfg(windows)]
mod composed;
#[cfg(windows)]
mod front;
#[cfg(windows)]
mod launch;
mod outline;
#[cfg(windows)]
mod scenarios;
#[cfg(windows)]
mod win;

#[cfg(windows)]
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        ["front"] => front::run(),
        ["host", scenario, out] => app::run(scenario, out.as_ref()),
        [scenario, out] => std::process::exit(launch::run(scenario, out.as_ref())),
        _ => {
            eprintln!("desk-trial <focus|tip|hit|top|cost|cpu|dots|build|look|shared> <folder>");
            std::process::exit(2);
        }
    }
}

#[cfg(not(windows))]
fn main() {
    eprintln!("The desk trial is about Windows only.");
}
