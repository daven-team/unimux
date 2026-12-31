//! The real program with the real models. Nothing is played aloud and nothing is fetched that is there already.
//!
//!   npm run cargo -- build --release -p unimux-voice --features engine --example voice --manifest-path src-tauri/Cargo.toml
//!   npm run cargo -- test -p unimux-voice --test real --manifest-path src-tauri/Cargo.toml -- --ignored --nocapture
//!
//! `UNIMUX_VOICE_PROGRAM`: the program of the first line. `UNIMUX_VOICE_MODELS`: the folder of the models as unimux has it (what
//! misses there is downloaded: 1.3 GB). `UNIMUX_VOICE_SPEECH`: a folder with `test.tsv` of FLEURS (Polish) and its WAV files.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use unimux_voice::{Engine, Fault, HearModel, Pack, Say, Shelf, Speaker, Speech, system};

fn given(name: &str) -> PathBuf {
    std::env::var_os(name).unwrap_or_else(|| panic!("{name} is not set")).into()
}

/// The samples of a WAV file: 16 kHz, mono; those of FLEURS are floats.
fn wav(path: &Path) -> Vec<i16> {
    let bytes = std::fs::read(path).unwrap();
    let number = |at: usize| u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap()) as usize;
    let (mut at, mut kind) = (12, (0, 0));
    loop {
        let (name, long) = (&bytes[at..at + 4], number(at + 4));
        let body = &bytes[at + 8..bytes.len().min(at + 8 + long)];
        match name {
            b"fmt " => {
                assert_eq!((body[2], number(at + 12)), (1, 16_000), "{}", path.display());
                kind = (body[0], body[14]);
            }
            b"data" if kind.1 == 16 => return body.as_chunks().0.iter().map(|b| i16::from_le_bytes(*b)).collect(),
            b"data" => {
                assert_eq!(kind, (3, 32));
                return body.as_chunks().0.iter().map(|b| (f32::from_le_bytes(*b) * 32767.0) as i16).collect();
            }
            _ => {}
        }
        at += 8 + long + long % 2;
    }
}

fn words(text: &str) -> Vec<String> {
    let plain: String = text.to_lowercase().chars().map(|c| if c.is_alphanumeric() { c } else { ' ' }).collect();
    plain.split_whitespace().map(str::to_string).collect()
}

/// How many words have to be changed, added or taken away.
fn wrong(wanted: &[String], heard: &[String]) -> usize {
    let mut before: Vec<usize> = (0..=heard.len()).collect();
    for (i, word) in wanted.iter().enumerate() {
        let mut now = vec![i + 1];
        for (j, other) in heard.iter().enumerate() {
            now.push((before[j + 1] + 1).min(now[j] + 1).min(before[j] + usize::from(word != other)));
        }
        before = now;
    }
    before[heard.len()]
}

/// 100 ms at a time, as the page sends it.
async fn feed(engine: &Arc<dyn Engine>, session: u64, sound: &[i16]) -> unimux_voice::Heard {
    let mut heard = unimux_voice::Heard::default();
    for part in sound.chunks(1600) {
        heard = engine.feed(session, part.to_vec()).await.unwrap();
    }
    heard
}

fn say(session: u64, language: &str, text: &str, speaker: Speaker) -> Say {
    Say { session, text: text.into(), language: language.into(), speaker, speed: 1.0 }
}

/// 44.1 kHz to the 16 kHz of the microphone; good enough for a recogniser.
fn as_microphone(rate: u32, pcm: &[i16]) -> Vec<i16> {
    let step = f64::from(rate) / 16_000.0;
    (0..(pcm.len() as f64 / step) as usize)
        .map(|i| {
            let (from, to) = ((i as f64 * step) as usize, (((i + 1) as f64 * step) as usize).min(pcm.len()));
            (pcm[from..to].iter().map(|s| i32::from(*s)).sum::<i32>() / (to - from).max(1) as i32) as i16
        })
        .collect()
}

async fn ready(shelf: &Arc<dyn Shelf>, packs: &[Pack]) {
    for pack in packs {
        let begun = Instant::now();
        let status = shelf.status().packs.into_iter().find(|status| status.id == *pack).unwrap();
        println!("{pack:?}: {} bytes to load", status.bytes - status.done);
        shelf.fetch(*pack).await.unwrap();
        println!("{pack:?} ready after {:.1} s", begun.elapsed().as_secs_f32());
    }
}

/// What the user of a Polish computer speaks.
fn polish() -> Speech {
    Speech { language: "pl".into(), system: vec!["pl".into()] }
}

async fn speech(engine: &Arc<dyn Engine>, hear: HearModel, clips: usize) -> f64 {
    let folder = given("UNIMUX_VOICE_SPEECH");
    let list = std::fs::read_to_string(folder.join("test.tsv")).unwrap();
    engine.open(1, hear, polish(), true).await.unwrap();
    let (mut bad, mut all, mut long, mut worst) = (0, 0, 0.0, 0f32);
    let begun = Instant::now();
    for line in list.lines().take(clips) {
        let columns: Vec<&str> = line.split('\t').collect();
        let sound = wav(&folder.join("x").join("test").join(columns[1]));
        long += sound.len() as f32 / 16_000.0;
        feed(engine, 1, &sound).await;
        let waits = Instant::now();
        let text = engine.hear(1, polish()).await.unwrap().text;
        worst = worst.max(waits.elapsed().as_secs_f32());
        engine.forget(1);
        let wanted = words(columns[3]);
        bad += wrong(&wanted, &words(&text));
        all += wanted.len();
    }
    engine.close(1);
    let (rate, took) = (bad as f64 / all as f64, begun.elapsed().as_secs_f32());
    println!(
        "{hear:?}: {clips} clips, {long:.0} s of speech in {took:.0} s, {:.1} % wrong words, longest wait {worst:.2} s",
        rate * 100.0
    );
    rate
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the program and the models (see above)"]
async fn it_understands_polish_speech() {
    let (shelf, engine) = system(given("UNIMUX_VOICE_MODELS"), given("UNIMUX_VOICE_PROGRAM"));
    ready(&shelf, &[Pack::Ultra, Pack::Redux, Pack::QuickPl]).await;
    assert!(speech(&engine, HearModel::Quick, 60).await < 0.11);
    assert!(speech(&engine, HearModel::Ultra, 60).await < 0.10);
    assert!(speech(&engine, HearModel::Redux, 60).await < 0.14);

    // A dictation of some minutes, without anything between the clips: cut in pauses, and most of it heard while it runs.
    let folder = given("UNIMUX_VOICE_SPEECH");
    let list = std::fs::read_to_string(folder.join("test.tsv")).unwrap();
    engine.open(2, HearModel::Ultra, polish(), false).await.unwrap();
    let (mut wanted, mut long) = (Vec::new(), 0);
    for line in list.lines().take(22) {
        let columns: Vec<&str> = line.split('\t').collect();
        let sound = wav(&folder.join("x").join("test").join(columns[1]));
        long += sound.len() / 16_000;
        wanted.extend(words(columns[3]));
        feed(&engine, 2, &sound).await;
    }
    let begun = Instant::now();
    let text = engine.hear(2, polish()).await.unwrap().text;
    let bad = wrong(&wanted, &words(&text)) as f64 / wanted.len() as f64;
    println!(
        "{long} s in one turn: {:.1} % wrong words, {:.1} s after the end\n{text}",
        bad * 100.0,
        begun.elapsed().as_secs_f32()
    );
    assert!(bad < 0.12 && !text.contains("<unk>"));
    engine.end();
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the program and the models (see above)"]
async fn what_it_says_it_understands() {
    let (shelf, engine) = system(given("UNIMUX_VOICE_MODELS"), given("UNIMUX_VOICE_PROGRAM"));
    ready(&shelf, &[Pack::Ultra, Pack::Supertonic]).await;
    let begun = Instant::now();
    println!("both loaded in {:.1} s", begun.elapsed().as_secs_f32());
    engine.open(1, HearModel::Ultra, Speech::auto(), true).await.unwrap();
    let (mut bad, mut all) = (0, 0);
    for (language, text) in [
        ("pl", "Gotowe, wszystkie testy przeszły. Zmieniłem dwa pliki i dodałem nowy."),
        ("pl", "Czy mam teraz poprawić wygląd okna, czy najpierw sprawdzić błędy?"),
        ("en", "The build is ready. I changed two files and all tests pass."),
        ("de", "Der Fehler ist behoben und alle Tests laufen wieder."),
        ("es", "He corregido el error y ahora todo funciona bien."),
        ("fr", "J'ai corrigé l'erreur et tous les tests passent."),
        ("pt", "Corrigi o erro e agora todos os testes passam."),
    ] {
        for speaker in [Speaker::F1, Speaker::F2, Speaker::M1, Speaker::M2] {
            let begun = Instant::now();
            let sound = engine.say(say(1, language, text, speaker)).await.unwrap();
            let (took, long) = (begun.elapsed().as_secs_f32(), sound.pcm.len() as f32 / sound.rate as f32);
            feed(&engine, 1, &as_microphone(sound.rate, &sound.pcm)).await;
            let heard = engine.hear(1, Speech::auto()).await.unwrap().text;
            engine.forget(1);
            let mistakes = wrong(&words(text), &words(&heard));
            println!("{language} {speaker:?} {long:.1} s in {took:.1} s, {mistakes} wrong: {heard}");
            bad += mistakes;
            all += words(text).len();
        }
    }
    println!("{bad} of {all} words wrong");
    assert!(bad * 20 < all);

    // Interrupted, the next sentence does not wait for the old one.
    let long = "To jest dłuższe zdanie, które ktoś przerywa, zanim się skończy. ".repeat(9);
    let hushed = tokio::join!(engine.say(say(1, "pl", &long, Speaker::F1)), async {
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        engine.hush(1);
    });
    assert_eq!(hushed.0, Err(Fault::Cancelled));
    let begun = Instant::now();
    engine.say(say(1, "pl", "Dobrze, już.", Speaker::F1)).await.unwrap();
    println!("the next one after {:.1} s", begun.elapsed().as_secs_f32());
    engine.end();
}

/// Dates and hours as an agent writes them, heard back with what the reading table makes of them.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the program and the models (see above)"]
async fn it_says_dates_and_hours_right() {
    let (shelf, engine) = system(given("UNIMUX_VOICE_MODELS"), given("UNIMUX_VOICE_PROGRAM"));
    ready(&shelf, &[Pack::Ultra, Pack::Supertonic]).await;
    engine.open(1, HearModel::Ultra, Speech::auto(), true).await.unwrap();
    let (mut bad, mut all) = (Vec::new(), 0);
    // The recogniser writes them in numbers again, the hour with a dot, a colon or "h", or as one number.
    for (language, text, wanted) in [
        ("pl", "Spotkanie jest 15.03.2026 o 14:30.", "15 marca 2026 1430"),
        ("pl", "Kopia z 2026-03-15 09:05 jest cała.", "15 marca 2026 905"),
        ("pl", "Test trwał od 9:00 do 17:45.", "1745"),
        ("pl", "Wydanie z 3.11.2025 r. działa.", "3 listopada 2025"),
        ("pl", "Dziś jest 22:10, a termin to 31.12.1999.", "2210 31 grudnia 1999"),
        ("en", "The meeting is on 2026-03-15 at 14:30.", "march 15 2026 230 pm"),
        ("en", "The copy of 2025-11-03 09:05 is complete.", "november 3 2025 905"),
        ("en", "The office is open 8:15-17:00.", "815 5 pm"),
        ("en", "It ends on 12/31/1999 at 10:10.", "december 31 1999 1010"),
        ("de", "Er fehlt seit dem 21.12.2001, 9:05 Uhr.", "21 dezember 2001 905"),
        ("de", "Das Treffen ist am 15.03.2026 um 14:30 Uhr.", "15 märz 2026 1430"),
        ("es", "La reunión es el 15/03/2026 a las 14:30.", "15 de marzo de 2026 14 30"),
        ("fr", "La réunion est le 15/03/2026 à 14:30.", "15 mars 2026 14h30"),
        ("pt", "A reunião é em 15/03/2026 às 14:30.", "15 de março de 2026 14h 30"),
    ] {
        for speaker in [Speaker::F1, Speaker::F2, Speaker::M1, Speaker::M2] {
            let sound = engine.say(say(1, language, text, speaker)).await.unwrap();
            feed(&engine, 1, &as_microphone(sound.rate, &sound.pcm)).await;
            let heard = engine.hear(1, Speech::auto()).await.unwrap().text;
            engine.forget(1);
            let bare = |text: &str| {
                text.to_lowercase().replace("trzydzieści", "30").chars().filter(|c| c.is_alphanumeric()).collect::<String>()
            };
            let (found, mut from) = (bare(&heard), 0);
            let is_right = wanted.split(' ').all(|word| {
                let at = found[from..].find(word);
                from += at.map_or(0, |at| at + word.len());
                at.is_some()
            });
            println!("{} {language} {speaker:?} {text} => {heard}", if is_right { "ok " } else { "BAD" });
            all += 1;
            if !is_right {
                bad.push(format!("{language} {speaker:?} {heard}"));
            }
        }
    }
    engine.end();
    println!("{} of {all} wrong", bad.len());
    assert!(bad.len() * 10 <= all, "{bad:#?}");
}

/// Our own programs, and no other of that name.
fn children() -> Vec<String> {
    let me = std::process::id();
    let output = if cfg!(windows) {
        let ask =
            format!("(Get-CimInstance Win32_Process -Filter 'ParentProcessId={me}' | ? Name -like 'unimux-voice*').ProcessId");
        std::process::Command::new("powershell").args(["-NoProfile", "-Command", &ask]).output()
    } else {
        std::process::Command::new("pgrep").args(["-P", &me.to_string(), "-f", "unimux-voice"]).output()
    };
    String::from_utf8(output.unwrap().stdout).unwrap().split_whitespace().map(str::to_string).collect()
}

fn kill(pid: &str) {
    let (program, args) = if cfg!(windows) { ("taskkill", vec!["/F", "/PID", pid]) } else { ("kill", vec!["-9", pid]) };
    assert!(std::process::Command::new(program).args(args).output().unwrap().status.success());
}

/// Alone: `-- --ignored --test-threads=1`, as it looks for the programs of this process.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the program and the models (see above)"]
async fn killed_it_comes_back_and_with_us_it_goes() {
    let (shelf, engine) = system(given("UNIMUX_VOICE_MODELS"), given("UNIMUX_VOICE_PROGRAM"));
    ready(&shelf, &[Pack::Ultra, Pack::Supertonic]).await;
    engine.open(1, HearModel::Ultra, Speech::auto(), true).await.unwrap();
    let first = children();
    assert_eq!(first.len(), 1);
    // In the middle of a sentence.
    let long = "To jest dłuższe zdanie, które ktoś przerywa, zanim się skończy. ".repeat(9);
    let broken = tokio::join!(engine.say(say(1, "pl", &long, Speaker::F1)), async {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        kill(&first[0]);
    });
    println!("killed while it spoke: {:?}", broken.0.as_ref().map(|sound| sound.pcm.len()));
    let begun = Instant::now();
    let sound = engine.say(say(1, "pl", "Jestem z powrotem.", Speaker::F1)).await.unwrap();
    println!("speaks again after {:.1} s", begun.elapsed().as_secs_f32());
    feed(&engine, 1, &as_microphone(sound.rate, &sound.pcm)).await;
    println!("hears again: {}", engine.hear(1, Speech::auto()).await.unwrap().text);
    let second = children();
    assert!(second.len() == 1 && second != first);
    // Ended in the middle of its work.
    let begun = Instant::now();
    let ended = tokio::join!(engine.say(say(1, "pl", &long, Speaker::F1)), async {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        engine.end();
    });
    assert!(ended.0.is_err());
    println!("the end took {:.1} s", begun.elapsed().as_secs_f32() - 0.5);
    assert!(children().is_empty());

    // Alone, without the job that ends it: idle, and with its stdin closed while it loads a model.
    let start = |idle: &str| {
        std::process::Command::new(given("UNIMUX_VOICE_PROGRAM"))
            .arg("--folder")
            .arg(given("UNIMUX_VOICE_MODELS"))
            .args(["--idle-ms", idle])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap()
    };
    let (begun, mut idle) = (Instant::now(), start("1500"));
    let _open = idle.stdin.take();
    assert!(idle.wait().unwrap().success());
    println!("idle, it ended after {:.1} s", begun.elapsed().as_secs_f32());
    let mut loading = start("60000");
    let mut stdin = loading.stdin.take().unwrap();
    let folder = given("UNIMUX_VOICE_MODELS").join("parakeet-ultra-4b0343ca").to_string_lossy().into_owned();
    let hear = unimux_voice::wire::HearAt { model: HearModel::Ultra, folder };
    let open = unimux_voice::wire::Asked {
        id: 1,
        ask: unimux_voice::wire::Ask::Open { session: 1, hear, speech: Speech::auto(), live: None },
    };
    std::io::Write::write_all(&mut stdin, &unimux_voice::wire::frame(&open, &[])).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(500));
    drop(stdin);
    let begun = Instant::now();
    assert!(loading.wait().unwrap().success());
    println!("without us, it ended after {:.2} s", begun.elapsed().as_secs_f32());
}

/// Prints what is heard of texts as an agent writes them; for the ear of a person who changes the reading table.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the program and the models (see above)"]
async fn how_signs_and_short_forms_sound() {
    let (shelf, engine) = system(given("UNIMUX_VOICE_MODELS"), given("UNIMUX_VOICE_PROGRAM"));
    ready(&shelf, &[Pack::Ultra, Pack::Supertonic]).await;
    engine.open(1, HearModel::Ultra, Speech::auto(), true).await.unwrap();
    for (language, text) in [
        ("pl", "Wersja 1.3.0 jest gotowa, a testów jest 1250."),
        ("pl", "Zmieniłem plik src/shared/messages.ts i package.json."),
        ("pl", "Ten PR naprawia API, a CI przeszło w 95%."),
        ("pl", "Otwórz https://github.com/openai i sprawdź błąd #12."),
        ("pl", "Serwer MCP działa na porcie 8080, a AI odpowiada w JSON."),
        ("pl", "Użyj C# albo C++, a plik zajmuje 20 MB."),
        ("pl", "Spotkanie jest 15.03.2026 o 14:30, zajęło to 3,5 sekundy."),
        ("en", "Version 1.3.0 is ready, the API returns JSON in 95% of cases."),
        ("en", "I changed src/shared/messages.ts and fixed issue #12."),
        ("de", "Version 1.3.0 ist fertig, die API antwortet mit JSON."),
        ("es", "La versión 1.3.0 está lista y la API responde."),
        ("fr", "La version 1.3.0 est prête et l'API répond."),
        ("pt", "A versão 1.3.0 está pronta e a API responde."),
        ("pl", "Pokażę ci wynik, a potem powiem ci więcej. Czy ci się podoba?"),
        ("pl", "Przeszło 1 250 testów, czyli 95 %, a koszt to 20 € albo 5 $."),
        ("pl", "Zmieniłem m.in. nagłówek, np. jego kolor, tzn. tło itd."),
        ("pl", "Procesor ma 63 °C, a na dworze jest -7 °C."),
        ("pl", "Wynik 5 + 3 = 8 trwał ok. 3,5 s, a 1250/1250 testów przeszło."),
        ("en", "It passes 95 % of 1,250 tests, e.g. the slow ones, for $20 a month."),
        ("de", "95 % der 1.250 Tests laufen, z. B. mit Redis, und es kostet 20 €."),
        ("es", "El programa usa la base, el 95 % de 1250 pruebas pasa y cuesta 20 €."),
        ("fr", "J'ai eu une erreur, 95 % des 1 250 tests passent, il fait 3 °C."),
        ("pt", "Eu corrigi o erro. O app usa a API, 95% de 1.250 testes por R$ 20."),
    ] {
        let sound = engine.say(say(1, language, text, Speaker::F1)).await.unwrap();
        feed(&engine, 1, &as_microphone(sound.rate, &sound.pcm)).await;
        println!(
            "{text}\n    {:.1} s: {}",
            sound.pcm.len() as f32 / sound.rate as f32,
            engine.hear(1, Speech::auto()).await.unwrap().text
        );
        engine.forget(1);
    }
    engine.end();
}

/// From nothing, as at the first use: 130 MB. Every address has to answer, and the content has to be the known one.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "downloads the small models"]
async fn the_small_models_come_from_their_addresses() {
    let folder = std::env::temp_dir().join(format!("unimux-voice-fetch-{}", std::process::id()));
    let (shelf, _) = system(folder.clone(), given("UNIMUX_VOICE_PROGRAM"));
    for pack in [Pack::QuickPl, Pack::QuickEn, Pack::QuickEsPt, Pack::QuickDeFr] {
        let answer = shelf.fetch(pack).await;
        println!("{pack:?}: {answer:?}");
        assert_eq!(answer, Ok(()));
    }
    std::fs::remove_dir_all(folder).unwrap();
}
