//! A copy of the last stage of the model that hears which never writes a letter that no language of ours has: Cyrillic, Greek,
//! the letters of Czech. The user downloads nothing for it. The number that says how likely a token is before anything is heard
//! lies at a fixed place of the file; for the tokens with such letters it is set so low that they never come. The file is a
//! checked one, so the copy is one of two known files; anything else is not used.

use std::path::{Path, PathBuf};

use sha2::{Digest as _, Sha256};

use crate::HearModel;
use crate::steer::is_ours;

pub const JOINER: &str = "joiner.int8.onnx";
pub const TOKENS: &str = "tokens.txt";
/// Beside the file it is made of, so that it goes with the model.
const COPY: &str = "joiner.masked.onnx";
/// Where the numbers of the tokens begin.
const NUMBERS_AT: usize = 8859;
const NEVER: f32 = -10_000.0;

/// The sha256 of the copy.
pub fn sum_of(model: HearModel) -> &'static str {
    match model {
        HearModel::Ultra => "02aeaaf747bce677fbc3535ab8ab8482c80d0a0a45e21c29bf26cd8a87469e9d",
        HearModel::Redux => "87d2b0751def5e4351ea75a76306233d4c390a9108129dc3802af8e61b6e47a4",
        // It takes the language itself.
        HearModel::Quick => "",
    }
}

fn sum(content: &[u8]) -> String {
    Sha256::digest(content).iter().map(|byte| format!("{byte:02x}")).collect()
}

/// `tokens`: a token and its number in every line. Those in `<>` are signs of the model.
fn masked(mut joiner: Vec<u8>, tokens: &str) -> Option<Vec<u8>> {
    for (token, number) in tokens.lines().filter_map(|line| line.rsplit_once(' ')) {
        if !token.starts_with('<') && token.chars().any(|c| c.is_alphabetic() && !is_ours(c)) {
            let at = NUMBERS_AT + 4 * number.parse::<usize>().ok()?;
            joiner.get_mut(at..at + 4)?.copy_from_slice(&NEVER.to_le_bytes());
        }
    }
    Some(joiner)
}

/// The copy for the model in `folder`, made when it is not there. None when it is not the one it must be ([`sum_of`]): then the
/// model is used as it came.
pub fn copy_in(folder: &Path, wanted: &str) -> Option<PathBuf> {
    let path = folder.join(COPY);
    if std::fs::read(&path).is_ok_and(|content| sum(&content) == wanted) {
        return Some(path);
    }
    let copy = masked(std::fs::read(folder.join(JOINER)).ok()?, &std::fs::read_to_string(folder.join(TOKENS)).ok()?)?;
    (sum(&copy) == wanted && std::fs::write(&path, copy).is_ok()).then_some(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    const WORDS: &str = "<unk> 0\n\u{2581}tak 1\n\u{2581}так 2\nż 3\nř 4\nÉ 5\n, 6\nα 7\n<ř> 8\nß 9\n";

    #[test]
    fn only_tokens_with_letters_of_nobody_are_changed_and_a_wrong_sum_is_not_used() {
        let folder = tempfile::tempdir().unwrap();
        let joiner: Vec<u8> = (0..NUMBERS_AT + 4 * 10 + 3).map(|i| i as u8).collect();
        std::fs::write(folder.path().join(JOINER), &joiner).unwrap();
        std::fs::write(folder.path().join(TOKENS), WORDS).unwrap();
        let mut wanted = joiner.clone();
        for number in [2, 4, 7] {
            wanted[NUMBERS_AT + 4 * number..][..4].copy_from_slice(&(-10_000f32).to_le_bytes());
        }
        assert_eq!(copy_in(folder.path(), &sum(&joiner)), None);
        assert!(!folder.path().join(COPY).exists());
        let copy = copy_in(folder.path(), &sum(&wanted)).unwrap();
        assert!(std::fs::read(&copy).unwrap() == wanted);
        // What somebody changed is made again.
        std::fs::write(&copy, "x").unwrap();
        assert!(std::fs::read(copy_in(folder.path(), &sum(&wanted)).unwrap()).unwrap() == wanted);
        assert!(std::fs::read(folder.path().join(JOINER)).unwrap() == joiner, "the checked file stays as it came");
        // A model that is another one than we know.
        std::fs::write(folder.path().join(TOKENS), "ř 99999\n").unwrap();
        std::fs::remove_file(copy).unwrap();
        assert_eq!(copy_in(folder.path(), &sum(&wanted)), None);
    }
}
