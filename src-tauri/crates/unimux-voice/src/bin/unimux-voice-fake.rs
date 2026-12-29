//! `unimux-voice` with models made of nothing, for the tests of the app side: loud sound is speech, the text of a sound says
//! how long it is, a spoken text is as many samples as it has characters. A model whose folder holds a file `broken` gives
//! nothing, one with `crash` ends the program; so do the sample 7777 and the text "crash", once for every file `crash-once`.

use std::path::Path;
use std::time::Duration;

use unimux_voice::helper::{Detector, Ear, Mouth, serve};
use unimux_voice::wire::{HearAt, Line, No};

struct Loud;

impl Detector for Loud {
    fn is_speech(&mut self, window: &[i16]) -> bool {
        if window.contains(&7777) {
            std::process::exit(9);
        }
        window.iter().any(|s| s.unsigned_abs() > 1000)
    }
    fn reset(&mut self) {}
}

fn load(folder: &str) -> Result<(), No> {
    let has = |name: &str| Path::new(folder).join(name).exists();
    if has("crash") {
        std::process::exit(9);
    }
    if has("crash-once") {
        std::fs::remove_file(Path::new(folder).join("crash-once")).unwrap();
        std::process::exit(9);
    }
    if has("broken") { Err(No::Model) } else { Ok(()) }
}

struct FakeEar;

impl Ear for FakeEar {
    fn load(&mut self, hear: &HearAt) -> Result<(), No> {
        load(&hear.folder)
    }
    fn detector(&mut self) -> Result<Box<dyn Detector>, No> {
        Ok(Box::new(Loud))
    }
    fn text(&mut self, sound: &[i16]) -> Result<String, No> {
        Ok(format!("{}s", (sound.len() as f32 / 16_000.0).round()))
    }
}

struct FakeMouth;

impl Mouth for FakeMouth {
    fn load(&mut self, folder: &str) -> Result<(), No> {
        load(folder)
    }
    fn say(&mut self, line: &Line) -> Result<(u32, Vec<f32>), No> {
        match line.text.as_str() {
            "crash" => std::process::exit(9),
            "hang" => std::thread::sleep(Duration::from_secs(60)),
            // What the program sees of our environment.
            "secret" => return Ok((1000, vec![0.5; std::env::vars().filter(|(name, _)| name.contains("UNIMUX_TEST")).count()])),
            _ => std::thread::sleep(Duration::from_millis(40)),
        }
        Ok((1000, vec![0.5; line.text.chars().count()]))
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let idle = args.iter().position(|a| a == "--idle-ms").and_then(|at| args[at + 1].parse().ok()).unwrap_or(60_000);
    // More than a pipe holds: nobody would get on if the app did not read it.
    eprintln!("{}", "note ".repeat(100_000));
    serve(std::io::stdin(), std::io::stdout(), FakeEar, FakeMouth, Duration::from_millis(idle));
}
