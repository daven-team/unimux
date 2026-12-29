//! The program that hears and speaks. The app starts it and talks to it over its stdin and stdout.
#![cfg_attr(windows, windows_subsystem = "windows")]

fn main() {
    unimux_voice::engine::main()
}
