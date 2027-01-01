//! What a hostile page tries, with a real browser on a desktop of its own, as in `tests/desktop.rs`. A check that fails here is a
//! hole that was found, not a broken test. `cargo test -p unimux-browser --test attack1 -- <part of a name>`.

#[cfg(windows)]
#[path = "attack1/checks.rs"]
mod checks;
#[cfg(windows)]
#[path = "desktop/own_desktop.rs"]
mod own_desktop;
#[cfg(windows)]
#[path = "attack1/site.rs"]
mod site;
#[cfg(windows)]
#[path = "desktop/stage.rs"]
#[allow(dead_code)]
mod stage;
#[cfg(windows)]
mod web;

/// Says where the program broke, before it ends.
#[cfg(windows)]
mod last_words {
    #[repr(C)]
    struct Record {
        code: u32,
        flags: u32,
        next: *mut Record,
        address: usize,
    }
    #[repr(C)]
    struct Pointers {
        record: *mut Record,
        context: usize,
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn AddVectoredExceptionHandler(first: u32, handler: unsafe extern "system" fn(*mut Pointers) -> i32) -> usize;
    }
    unsafe extern "system" fn tell(of: *mut Pointers) -> i32 {
        // SAFETY: what Windows gives its handlers.
        let (code, address) = unsafe { ((*(*of).record).code, (*(*of).record).address) };
        if code == 0xC000_0005 {
            println!("  ACCESS VIOLATION at {address:#x}\n{}", std::backtrace::Backtrace::force_capture());
        }
        0
    }
    pub fn listen() {
        // SAFETY: a handler that lives as long as the program.
        unsafe { AddVectoredExceptionHandler(1, tell) };
    }
}

#[cfg(windows)]
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    std::process::exit(match args.first().map(String::as_str) {
        Some("--checks") => {
            last_words::listen();
            stage::run(&args[1..], checks::ALL)
        }
        Some("--list") => 0,
        _ => own_desktop::run_checks(&args),
    });
}

#[cfg(not(windows))]
fn main() {}
