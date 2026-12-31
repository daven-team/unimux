//! The program `unimux-voice`: the models themselves (sherpa-onnx with ONNX Runtime, linked statically, and for the small ones
//! tinyasr). It opens no network,
//! reads only the folder of the models, and writes there what the library wants as files: its settings, the pause detector and the
//! copy of [`mask`].

use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::Duration;

use parking_lot::Mutex;

use sherpa_onnx::{
    GenerationConfig, OfflineRecognizer, OfflineRecognizerConfig, OfflineTts, OfflineTtsConfig, OfflineTtsSupertonicModelConfig,
    SileroVadModelConfig, VadModelConfig, VoiceActivityDetector,
};

use crate::helper::{Detector, Ear, Live, Mouth, floats, serve};
use crate::mask::{self, JOINER, TOKENS};
use crate::steer::{self, Said, Token};
use crate::turn::WINDOW;
use crate::wire::{HearAt, Line, No};
use crate::{HearModel, RATE, Speech};

/// The library comes checked from scripts/fetch-voice-lib.mjs. Without this its own build script would download it unchecked.
const _: &str =
    env!("SHERPA_ONNX_LIB_DIR", "build through npm (`npm run build:check:voice`), which fetches and checks the voice library");
/// The pause detector (Silero VAD v5, MIT).
static SILERO: &[u8] = include_bytes!(env!("UNIMUX_SILERO", "build through npm, which fetches the pause detector"));
const _: () = assert!(SILERO.len() == 2_313_101, "the pause detector is another file");

const SILERO_FILE: &str = "silero_vad_v5.onnx";
/// Without the arena the recogniser stays at 700 MB instead of growing to 1.2 GB. It costs a tenth of the speed.
/// `disable_prepacking`, which the int4 model comes with, stays out: measured, it takes 80 MB more and three times as long.
const SETTINGS: (&str, &str) = ("ort.config", "EnableCpuMemArena=0\n");

/// More of them make it slower again: tried with 2, 4, 6 and 8.
fn threads() -> i32 {
    let cores = std::thread::available_parallelism().map_or(4, |n| n.get());
    (cores / 2).clamp(2, 4) as i32
}

/// Writes the file unless it is there as it should be, and gives its path.
fn put(folder: &Path, name: &str, content: &[u8]) -> Result<String, No> {
    let path = folder.join(name);
    if std::fs::read(&path).ok().as_deref() != Some(content) {
        std::fs::create_dir_all(folder).and_then(|()| std::fs::write(&path, content)).map_err(|_| No::Failed)?;
    }
    Ok(path.to_string_lossy().into_owned())
}

fn provider(folder: &Path) -> Result<Option<String>, No> {
    let (name, text) = SETTINGS;
    Ok(Some(format!("cpu:{}", put(folder, name, text.as_bytes())?)))
}

struct Silero(VoiceActivityDetector);

impl Silero {
    fn new(folder: &Path) -> Result<Self, No> {
        let config = VadModelConfig {
            silero_vad: SileroVadModelConfig {
                model: Some(put(folder, SILERO_FILE, SILERO)?),
                threshold: 0.5,
                // Only whether somebody speaks now is asked; how long a pause has to be is up to the page.
                min_silence_duration: 0.1,
                min_speech_duration: 0.1,
                window_size: WINDOW as i32,
                max_speech_duration: 30.0,
            },
            sample_rate: RATE as i32,
            num_threads: 1,
            provider: provider(folder)?,
            ..VadModelConfig::default()
        };
        VoiceActivityDetector::create(&config, 60.0).map(Silero).ok_or(No::Failed)
    }
}

impl Detector for Silero {
    fn is_speech(&mut self, window: &[i16]) -> bool {
        self.0.accept_waveform(&floats(window));
        // It keeps the sound of every speech until somebody takes it.
        self.0.clear();
        self.0.detected()
    }

    fn reset(&mut self) {
        self.0.reset();
    }
}

/// The small model that is loaded, by its folder: the one that hears and the one that writes along are the same.
type Shared = Arc<Mutex<Option<(String, Arc<tinyasr::Models>)>>>;

/// More than any of them unpacks to (40 MB).
const MOST_UNPACKED: u64 = 200 * 1024 * 1024;
/// It writes along while the agents work: on 4 it is hardly quicker, and takes a third more of the processor.
const SMALL_THREADS: usize = 2;
/// How many readings of a sound it weighs against each other.
const BEAM: usize = 4;
/// A sound up to this long of which it made nothing is heard once more, in the way of the words that are written along.
const SHORT: usize = 5 * RATE as usize;

fn small(shared: &Shared, folder: &str) -> Result<Arc<tinyasr::Models>, No> {
    let mut shared = shared.lock();
    if let Some((is, models)) = shared.as_ref()
        && is == folder
    {
        return Ok(models.clone());
    }
    *shared = None;
    let files = std::fs::read_dir(folder).map_err(|_| No::Failed)?;
    let packed =
        files.flatten().map(|file| file.path()).find(|path| path.extension().is_some_and(|is| is == "gz")).ok_or(No::Model)?;
    let packed = std::fs::File::open(packed).map_err(|_| No::Failed)?;
    let mut asr = Vec::new();
    flate2::read::GzDecoder::new(std::io::BufReader::new(packed))
        .take(MOST_UNPACKED)
        .read_to_end(&mut asr)
        .map_err(|_| No::Model)?;
    let mut models = tinyasr::Models::load(tinyasr::Files { asr: &asr, vad: SILERO }).map_err(|_| No::Model)?;
    models.set_threads(SMALL_THREADS);
    let models = Arc::new(models);
    *shared = Some((folder.into(), models.clone()));
    Ok(models)
}

/// The language it is told: it takes one, and has each of ours in one of its files.
fn told(speech: &Speech) -> &'static str {
    steer::main_language(speech).unwrap_or("en")
}

fn add(text: &mut String, words: &[tinyasr::Word]) {
    for word in words {
        if !word.join && !text.is_empty() {
            text.push(' ');
        }
        text.push_str(&word.text);
    }
}

fn session<'m>(models: &'m tinyasr::Models, language: &str) -> Result<tinyasr::Session<'m>, No> {
    tinyasr::Session::new(models, language, tinyasr::Options { beam: BEAM, ..Default::default() }).map_err(|_| No::Failed)
}

fn heard_by(models: &tinyasr::Models, language: &str, sound: &[f32]) -> Result<String, No> {
    let mut text = String::new();
    let mut whole = tinyasr::Transcription::new(models, language, BEAM).map_err(|_| No::Failed)?;
    whole.push(sound);
    whole.finish();
    while let Some(words) = whole.next() {
        add(&mut text, &words);
    }
    if text.is_empty() && sound.len() <= SHORT {
        let mut along = session(models, language)?;
        let events = along.push(sound).into_iter().chain(along.finish()).collect::<Vec<_>>();
        for event in events {
            if let tinyasr::Event::Commit(words) = event {
                add(&mut text, &words);
            }
        }
    }
    Ok(text)
}

/// Writes along on a thread of its own, so that neither the pause detector nor the answer to a sound waits for the model. What
/// comes in while it is busy it takes together, so it never falls behind for long.
struct Along {
    sound: Sender<Vec<f32>>,
    text: Arc<Mutex<String>>,
}

impl Along {
    fn new(shared: Shared, folder: String, language: &'static str) -> Self {
        let (sound, comes) = channel();
        let text = Arc::new(Mutex::new(String::new()));
        let into = text.clone();
        std::thread::spawn(move || {
            // Without it the words come at the end.
            if let Ok(models) = small(&shared, &folder) {
                write_along(&models, language, &comes, &into);
            }
        });
        Self { sound, text }
    }
}

fn write_along(models: &tinyasr::Models, language: &str, comes: &Receiver<Vec<f32>>, into: &Mutex<String>) {
    let Ok(mut along) = session(models, language) else { return };
    let mut sure = String::new();
    while let Ok(mut sound) = comes.recv() {
        comes.try_iter().for_each(|more| sound.extend(more));
        let mut now = None;
        for event in along.push(&sound) {
            match event {
                tinyasr::Event::Commit(words) => {
                    add(&mut sure, &words);
                    now = Some(sure.clone());
                }
                tinyasr::Event::Partial { open, tail } => {
                    let mut text = sure.clone();
                    add(&mut text, &open);
                    add(&mut text, &tail);
                    now = Some(text);
                }
                _ => {}
            }
        }
        if let Some(now) = now {
            *into.lock() = now;
        }
    }
}

impl Live for Along {
    fn push(&mut self, sound: &[i16]) {
        let _ = self.sound.send(floats(sound));
    }

    fn text(&self) -> String {
        self.text.lock().clone()
    }
}

enum Model {
    Big(HearAt, bool, OfflineRecognizer),
    Small(Arc<tinyasr::Models>, &'static str),
}

struct Hears {
    folder: PathBuf,
    loaded: Option<Model>,
    small: Shared,
}

impl Hears {
    fn create(&self, hear: &HearAt, is_masked: bool) -> Result<OfflineRecognizer, No> {
        let at = |name: &str| Some(Path::new(&hear.folder).join(name).to_string_lossy().into_owned());
        let copy = if is_masked { mask::copy_in(Path::new(&hear.folder), mask::sum_of(hear.model)) } else { None };
        if is_masked && copy.is_none() {
            // Only for who runs the program by hand: the app reads no notes of it.
            eprintln!("unimux-voice: no copy without foreign letters, the model is used as it came");
        }
        let encoder = match hear.model {
            HearModel::Redux => "encoder.int4.onnx",
            _ => "encoder.int8.onnx",
        };
        let mut config = OfflineRecognizerConfig::default();
        config.feat_config.sample_rate = RATE as i32;
        config.feat_config.feature_dim = 80;
        config.model_config.transducer.encoder = at(encoder);
        config.model_config.transducer.decoder = at("decoder.int8.onnx");
        config.model_config.transducer.joiner = copy.map(|path| path.to_string_lossy().into_owned()).or_else(|| at(JOINER));
        config.model_config.tokens = at(TOKENS);
        config.model_config.model_type = Some("nemo_transducer".into());
        config.model_config.num_threads = threads();
        config.model_config.provider = provider(&self.folder)?;
        OfflineRecognizer::create(&config).ok_or(No::Model)
    }
}

impl Ear for Hears {
    fn load(&mut self, hear: &HearAt, speech: &Speech) -> Result<(), No> {
        if hear.model == HearModel::Quick {
            self.loaded = None;
            self.loaded = Some(Model::Small(small(&self.small, &hear.folder)?, told(speech)));
            return Ok(());
        }
        // It writes no letter that no language of ours has.
        let is_masked = steer::is_masked(speech);
        if !matches!(&self.loaded, Some(Model::Big(is, was_masked, _)) if is == hear && *was_masked == is_masked) {
            // The old one goes first: both together would take too much memory.
            self.loaded = None;
            self.loaded = Some(Model::Big(hear.clone(), is_masked, self.create(hear, is_masked)?));
        }
        Ok(())
    }

    fn detector(&mut self) -> Result<Box<dyn Detector>, No> {
        Ok(Box::new(Silero::new(&self.folder)?))
    }

    fn listen(&mut self, sound: &[f32]) -> Result<Said, No> {
        let recognizer = match self.loaded.as_ref().ok_or(No::Failed)? {
            Model::Big(_, _, recognizer) => recognizer,
            Model::Small(models, language) => return Ok(Said { text: heard_by(models, language, sound)?, tokens: Vec::new() }),
        };
        let stream = recognizer.create_stream();
        stream.accept_waveform(RATE as i32, sound);
        recognizer.decode(&stream);
        let heard = stream.get_result().ok_or(No::Failed)?;
        let (times, sure) = (heard.timestamps.unwrap_or_default(), heard.ys_log_probs);
        // One without a time belongs to the start, and one without a probability is unsure.
        let of = |list: &[f32], i: usize, else_: f32| list.get(i).copied().unwrap_or(else_);
        let token = |(i, text)| Token { text, at: of(&times, i, 0.0), sure: of(&sure, i, f32::NEG_INFINITY) };
        Ok(Said { text: heard.text, tokens: heard.tokens.into_iter().enumerate().map(token).collect() })
    }

    fn live(&mut self, with: &HearAt, speech: &Speech) -> Option<Box<dyn Live>> {
        Some(Box::new(Along::new(self.small.clone(), with.folder.clone(), told(speech))))
    }
}

struct Speaks {
    folder: PathBuf,
    loaded: Option<(String, OfflineTts)>,
}

impl Mouth for Speaks {
    fn load(&mut self, folder: &str) -> Result<(), No> {
        if self.loaded.as_ref().is_some_and(|(is, _)| is == folder) {
            return Ok(());
        }
        let at = |name: &str| Some(Path::new(folder).join(name).to_string_lossy().into_owned());
        let mut config = OfflineTtsConfig::default();
        config.model.supertonic = OfflineTtsSupertonicModelConfig {
            duration_predictor: at("duration_predictor.int8.onnx"),
            text_encoder: at("text_encoder.int8.onnx"),
            vector_estimator: at("vector_estimator.int8.onnx"),
            vocoder: at("vocoder.onnx"),
            tts_json: at("tts.json"),
            unicode_indexer: at("unicode_indexer.bin"),
            voice_style: at("voice.bin"),
        };
        config.model.num_threads = threads();
        config.model.provider = provider(&self.folder)?;
        config.max_num_sentences = 1;
        self.loaded = Some((folder.into(), OfflineTts::create(&config).ok_or(No::Model)?));
        Ok(())
    }

    fn say(&mut self, line: &Line) -> Result<(u32, Vec<f32>), No> {
        let (_, voice) = self.loaded.as_ref().ok_or(No::Failed)?;
        let config = GenerationConfig {
            sid: line.voice,
            num_steps: line.steps,
            speed: line.speed,
            extra: Some([("lang".to_string(), serde_json::json!(line.language))].into()),
            ..GenerationConfig::default()
        };
        let sound = voice.generate_with_config(&line.text, &config, None::<fn(&[f32], f32) -> bool>).ok_or(No::Failed)?;
        Ok((sound.sample_rate() as u32, sound.samples().to_vec()))
    }

    fn rest(&mut self) {
        self.loaded = None;
    }
}

/// Ends the process without the clean-up of the library: another thread may still be in the middle of a model.
fn leave(code: i32) -> ! {
    unsafe extern "C" {
        fn _exit(code: i32) -> !;
    }
    // SAFETY: the C runtime both systems have; it takes any number.
    unsafe { _exit(code) }
}

/// `--check`: whether the library is linked and works, without a model. Prints one line; for the builds.
fn check() -> i32 {
    let folder = std::env::temp_dir().join(format!("unimux-voice-check-{}", std::process::id()));
    let hears_silence = Silero::new(&folder).map(|mut silero| (0..40).all(|_| !silero.is_speech(&[0; WINDOW])));
    let _ = std::fs::remove_dir_all(&folder);
    let is_right = hears_silence == Ok(true);
    println!("unimux-voice {}: {}", env!("CARGO_PKG_VERSION"), if is_right { "works" } else { "the engine does not work" });
    i32::from(!is_right)
}

/// The whole program: `--folder <models> --idle-ms <n>`, or `--check`.
pub fn main() -> ! {
    // No window of the system when the library breaks down: the app starts it again and says so itself.
    #[cfg(windows)]
    {
        use windows::Win32::System::Diagnostics::Debug::{SEM_FAILCRITICALERRORS, SEM_NOGPFAULTERRORBOX, SetErrorMode};
        // SAFETY: a plain call.
        unsafe { SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX) };
        // As the app itself: somebody waits for the words while the agents keep every core busy. Measured so, on four threads: the
        // voice is loaded after 1.7 s instead of 3.9 s, and a sentence is made in 1.5 s instead of 4.9 s.
        use windows::Win32::System::Threading::{ABOVE_NORMAL_PRIORITY_CLASS, GetCurrentProcess, SetPriorityClass};
        // SAFETY: a plain call on the own process.
        let _ = unsafe { SetPriorityClass(GetCurrentProcess(), ABOVE_NORMAL_PRIORITY_CLASS) };
    }
    // A thread that breaks down must not leave the others waiting for it.
    std::panic::set_hook(Box::new(|_| leave(3)));
    let args: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    let after = |name: &str| args.iter().position(|a| a == name).and_then(|at| args.get(at + 1));
    if args.iter().any(|a| a == "--check") {
        leave(check());
    }
    let idle = after("--idle-ms").and_then(|ms| ms.to_str()?.parse().ok()).map(Duration::from_millis);
    let (Some(folder), Some(idle)) = (after("--folder").map(PathBuf::from), idle) else { leave(2) };
    let ear = Hears { folder: folder.clone(), loaded: None, small: Shared::default() };
    serve(std::io::stdin(), std::io::stdout(), ear, Speaks { folder, loaded: None }, idle);
    leave(0)
}
