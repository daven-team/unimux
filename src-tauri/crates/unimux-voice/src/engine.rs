//! The program `unimux-voice`: the models themselves (sherpa-onnx with ONNX Runtime, linked statically). It opens no network,
//! reads only the folder of the models, and writes there what the library wants as files: its settings and the pause detector.

use std::path::{Path, PathBuf};
use std::time::Duration;

use sherpa_onnx::{
    GenerationConfig, OfflineRecognizer, OfflineRecognizerConfig, OfflineTts, OfflineTtsConfig, OfflineTtsSupertonicModelConfig,
    SileroVadModelConfig, VadModelConfig, VoiceActivityDetector,
};

use crate::helper::{Detector, Ear, Mouth, floats, serve};
use crate::turn::WINDOW;
use crate::wire::{HearAt, Line, No};
use crate::{HearModel, RATE};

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

struct Hears {
    folder: PathBuf,
    loaded: Option<(HearAt, OfflineRecognizer)>,
}

impl Hears {
    fn create(&self, hear: &HearAt) -> Result<OfflineRecognizer, No> {
        let at = |name: &str| Some(Path::new(&hear.folder).join(name).to_string_lossy().into_owned());
        let encoder = match hear.model {
            HearModel::Ultra => "encoder.int8.onnx",
            HearModel::Redux => "encoder.int4.onnx",
        };
        let mut config = OfflineRecognizerConfig::default();
        config.feat_config.sample_rate = RATE as i32;
        config.feat_config.feature_dim = 80;
        config.model_config.transducer.encoder = at(encoder);
        config.model_config.transducer.decoder = at("decoder.int8.onnx");
        config.model_config.transducer.joiner = at("joiner.int8.onnx");
        config.model_config.tokens = at("tokens.txt");
        config.model_config.model_type = Some("nemo_transducer".into());
        config.model_config.num_threads = threads();
        config.model_config.provider = provider(&self.folder)?;
        OfflineRecognizer::create(&config).ok_or(No::Model)
    }
}

impl Ear for Hears {
    fn load(&mut self, hear: &HearAt) -> Result<(), No> {
        if self.loaded.as_ref().is_none_or(|(is, _)| is != hear) {
            // The old one goes first: both together would take too much memory.
            self.loaded = None;
            self.loaded = Some((hear.clone(), self.create(hear)?));
        }
        Ok(())
    }

    fn detector(&mut self) -> Result<Box<dyn Detector>, No> {
        Ok(Box::new(Silero::new(&self.folder)?))
    }

    fn text(&mut self, sound: &[i16]) -> Result<String, No> {
        let (_, recognizer) = self.loaded.as_ref().ok_or(No::Failed)?;
        let stream = recognizer.create_stream();
        stream.accept_waveform(RATE as i32, &floats(sound));
        recognizer.decode(&stream);
        Ok(stream.get_result().map(|heard| heard.text).unwrap_or_default())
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
            vocoder: at("vocoder.int8.onnx"),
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
    let ear = Hears { folder: folder.clone(), loaded: None };
    serve(std::io::stdin(), std::io::stdout(), ear, Speaks { folder, loaded: None }, idle);
    leave(0)
}
