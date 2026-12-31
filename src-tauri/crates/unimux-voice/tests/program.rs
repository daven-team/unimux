//! The program without anybody who ends it: the app died, and with it the other end of its stdin.

use std::io::Write as _;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use unimux_voice::wire::{Answer, Ask, Asked, Told, frame, read};

#[test]
fn it_ends_when_its_stdin_closes_also_with_a_session_open() {
    let mut program = Command::new(env!("CARGO_BIN_EXE_unimux-voice-fake"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut stdin = program.stdin.take().unwrap();
    let hear = unimux_voice::wire::HearAt { model: unimux_voice::HearModel::Ultra, folder: "nowhere".into() };
    stdin
        .write_all(&frame(
            &Asked { id: 5, ask: Ask::Open { session: 1, hear, speech: unimux_voice::Speech::auto(), live: None } },
            &[],
        ))
        .unwrap();
    let (answer, _) = read::<Answer>(program.stdout.as_mut().unwrap()).unwrap();
    assert_eq!(answer, Answer { id: 5, told: Told::Done });
    drop(stdin);
    let begun = Instant::now();
    loop {
        if let Some(status) = program.try_wait().unwrap() {
            assert!(status.success());
            return;
        }
        assert!(begun.elapsed() < Duration::from_secs(5), "it runs on without the app");
        std::thread::sleep(Duration::from_millis(20));
    }
}
