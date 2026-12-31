//! The files of every pack: where they come from, how big they are and what is in them. All of it is fixed here; the page only
//! names a pack. A file with another size or sha256 is never loaded.

use crate::Pack;

/// Where the files are, over https.
pub(crate) const HOST: &str = "https://huggingface.co";

/// A repository at one revision, so that a file never changes under its address.
#[derive(Debug, Clone, Copy)]
struct Repo {
    name: &'static str,
    revision: &'static str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ModelFile {
    pub name: String,
    /// The path of its address.
    pub path: String,
    pub bytes: u64,
    pub sha256: String,
}

/// The files of a pack and the name of their folder.
#[derive(Debug, Clone)]
pub(crate) struct PackFiles {
    pub folder: String,
    pub files: Vec<ModelFile>,
    /// Files of an earlier version, which go once the pack is whole.
    pub old: &'static [&'static str],
}

impl PackFiles {
    pub fn bytes(&self) -> u64 {
        self.files.iter().map(|f| f.bytes).sum()
    }
}

const ULTRA: Repo = Repo {
    name: "csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8",
    revision: "4b0343cafa24552cee726dedd0c36d7aaf97d87d",
};
const REDUX: Repo = Repo {
    name: "csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-redux-int4",
    revision: "1c67bb26a4625f3167c2e6fc16394cba227151a3",
};
const SUPERTONIC: Repo = Repo {
    name: "csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11",
    revision: "cca5a0e6c96e1d2c720986bf7e75fcc81dee3ae4",
};
/// The licence of the weights (OpenRAIL-M) lies with their makers; the file `LICENSE` of the other one is about sample code.
/// So does the last stage of the voice as they made it: the smaller one of the other repository sounds rougher.
const SUPERTONIC_MAKERS: Repo = Repo { name: "Supertone/supertonic-3", revision: "3cadd1ee6394adea1bd021217a0e650ede09a323" };

/// The small models (Apache-2.0), one file for a few languages.
const TINY: Repo = Repo { name: "TelegramMessenger/TinyASR", revision: "0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239" };

/// The path in the repository ends with the name the file has here.
type Entry = (Repo, &'static str, u64, &'static str);

const ULTRA_FILES: &[Entry] = &[
    (ULTRA, "encoder.int8.onnx", 653_312_951, "11c856ea0e80397aeff33bdb14ff80e7adf67d331da1797626a9c57b16aa1250"),
    (ULTRA, "decoder.int8.onnx", 11_845_274, "1fab98fe6c12aded87d2da66272cc9e148d0a0044ce3850a12fe56302ec4a922"),
    (ULTRA, "joiner.int8.onnx", 6_355_277, "8a71aaccfdba3d451775507a889afd2257d2e754463fd81095a8c8f290f924c2"),
    (ULTRA, "tokens.txt", 93_939, "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d"),
];
const REDUX_FILES: &[Entry] = &[
    (REDUX, "encoder.int4.weights", 328_192_000, "5fbbdc7f17fc2ef4895210425a656472b9015afd66183a3dab6822219def1a91"),
    (REDUX, "encoder.int4.onnx", 41_929_245, "cb828d8fafdaa1cc6d1778bc3f2749bd537a84c4203f461abe703f5cc246f0ee"),
    (REDUX, "decoder.int8.onnx", 11_845_274, "208eb17e9580245ee596a467045e5bd013e4a4225df30f53b801743406223453"),
    (REDUX, "joiner.int8.onnx", 6_355_277, "b37a7e10c1747684caba81f4209068a9dc8427f80ba4a180b9d9b05d045d2e40"),
    (REDUX, "tokens.txt", 93_939, "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d"),
    (REDUX, "ort.config", 43, "50e7833bd35c72db4196a611dfa432ad0446a7c2fa06dbaa93b6d4ae2c864b14"),
];
const SUPERTONIC_FILES: &[Entry] = &[
    (SUPERTONIC, "vector_estimator.int8.onnx", 78_400_833, "20cd86fa5c6effedfda0e7cffe5b0569ca401c440a0c3a1d72bf39286c0db3fd"),
    (SUPERTONIC, "text_encoder.int8.onnx", 36_416_150, "c7befd5ea8c3119769e8a6c1486c4edc6a3bc8365c67621c881bbb774b9902ff"),
    (SUPERTONIC_MAKERS, "onnx/vocoder.onnx", 101_424_195, "085de76dd8e8d5836d6ca66826601f615939218f90e519f70ee8a36ed2a4c4ba"),
    (SUPERTONIC, "duration_predictor.int8.onnx", 3_700_147, "c3eb91414d5ff8a7a239b7fe9e34e7e2bf8a8140d8375ffb14718b1c639325db"),
    (SUPERTONIC, "voice.bin", 517_168, "67d5209b0ee8ce6c74105ffbe12fe6a7628aea3b4ba2fcb308a4a67938a93ce8"),
    (SUPERTONIC, "unicode_indexer.bin", 262_144, "8402ca48e5189a8950138580b0fff64db6f072f24ac07cd54ba8b2fbb9883b30"),
    (SUPERTONIC, "tts.json", 8_253, "42078d3aef1cd43ab43021f3c54f47d2d75ceb4e75f627f118890128b06a0d09"),
    (SUPERTONIC_MAKERS, "LICENSE", 15_007, "0d944a9110fed9a9602d60e0423a272903e7bd21ab060490774efc77c2275e9f"),
];

const QUICK_PL_FILES: &[Entry] =
    &[(TINY, "models/pl-cs-sk.tzf.gz", 31_813_763, "66ecf9a7b787e9dc77e8b1eb56357e38f309101ea8c531825b34961f8da891fd")];
const QUICK_EN_FILES: &[Entry] =
    &[(TINY, "models/en-ru-uk.tzf.gz", 33_400_935, "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53")];
const QUICK_ES_PT_FILES: &[Entry] =
    &[(TINY, "models/en-es-it-pt.tzf.gz", 32_201_841, "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20")];
const QUICK_DE_FR_FILES: &[Entry] =
    &[(TINY, "models/fr-de.tzf.gz", 32_274_593, "bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226")];

fn entries(pack: Pack) -> (&'static str, Repo, &'static [Entry]) {
    match pack {
        Pack::Ultra => ("parakeet-ultra", ULTRA, ULTRA_FILES),
        Pack::Redux => ("parakeet-redux", REDUX, REDUX_FILES),
        Pack::Supertonic => ("supertonic-3", SUPERTONIC, SUPERTONIC_FILES),
        Pack::QuickPl => ("quick-pl", TINY, QUICK_PL_FILES),
        Pack::QuickEn => ("quick-en", TINY, QUICK_EN_FILES),
        Pack::QuickEsPt => ("quick-es-pt", TINY, QUICK_ES_PT_FILES),
        Pack::QuickDeFr => ("quick-de-fr", TINY, QUICK_DE_FR_FILES),
    }
}

/// The size of a pack on the disk.
pub(crate) fn bytes_of(pack: Pack) -> u64 {
    entries(pack).2.iter().map(|(_, _, bytes, _)| bytes).sum()
}

/// `<pack>-<first 8 of the revision>`: a newer model never mixes with the files of an older one.
pub(crate) fn files_of(pack: Pack) -> PackFiles {
    let (name, repo, entries) = entries(pack);
    let old: &[&str] = if pack == Pack::Supertonic { &["vocoder.int8.onnx"] } else { &[] };
    let file = |(repo, path, bytes, sha256): &Entry| ModelFile {
        name: path.rsplit('/').next().unwrap_or(path).into(),
        path: format!("{}/resolve/{}/{path}", repo.name, repo.revision),
        bytes: *bytes,
        sha256: sha256.to_string(),
    };
    PackFiles { folder: format!("{name}-{}", &repo.revision[..8]), files: entries.iter().map(file).collect(), old }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_file_has_a_fixed_address_and_a_fixed_content() {
        assert_eq!(bytes_of(Pack::Ultra), 671_607_441);
        assert_eq!(bytes_of(Pack::Redux), 388_415_778);
        // The licence comes along.
        assert_eq!(bytes_of(Pack::Supertonic), 220_728_890 + 15_007);
        for pack in Pack::ALL {
            let files = files_of(pack);
            assert_eq!(files.bytes(), bytes_of(pack));
            assert!(files.folder.len() > 9 && !files.folder.contains(['/', '\\']), "{}", files.folder);
            for file in &files.files {
                assert!(file.sha256.len() == 64 && file.sha256.bytes().all(|b| b.is_ascii_hexdigit()), "{}", file.name);
                let revision = file.path.split("/resolve/").nth(1).and_then(|rest| rest.split('/').next()).unwrap();
                assert!(revision.len() == 40 && revision.bytes().all(|b| b.is_ascii_hexdigit()), "{}", file.path);
                assert!(file.path.ends_with(&format!("/{}", file.name)) && !file.name.contains(".."), "{}", file.path);
                assert!(!file.name.contains('/') && !files.old.contains(&&*file.name), "{}", file.name);
            }
        }
        assert_eq!(files_of(Pack::Ultra).folder, "parakeet-ultra-4b0343ca");
        // They lie in a folder of their repository.
        let small = &files_of(Pack::QuickPl).files[0];
        assert_eq!(small.name, "pl-cs-sk.tzf.gz");
        assert_eq!(
            small.path,
            "TelegramMessenger/TinyASR/resolve/0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239/models/pl-cs-sk.tzf.gz"
        );
    }
}
