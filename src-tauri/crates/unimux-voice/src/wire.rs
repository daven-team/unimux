//! What the app and the program `unimux-voice` say to each other over its stdin and stdout: frames of
//! `[u32 length][JSON][u32 length][samples, i16]`, little endian. Sound never travels as text.

use std::io::{self, Error, ErrorKind};

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt};

use crate::{Fault, HearModel, HeardText, Speech};

/// The longest JSON of a frame: a part of an answer and two paths.
const MAX_TEXT: usize = 256 * 1024;
/// The most samples of a frame: 10 minutes at 48 kHz.
const MAX_SAMPLES: usize = 10 * 60 * 48_000;

/// A model that hears, and where its files are.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HearAt {
    pub model: HearModel,
    pub folder: String,
}

/// A piece of work for the voice.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Line {
    pub text: String,
    pub language: String,
    /// The number of the speaker in the model.
    pub voice: i32,
    pub speed: f32,
    /// More of them sound better and take longer.
    pub steps: i32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "do", rename_all = "camelCase")]
pub enum Ask {
    LoadHear {
        hear: HearAt,
        speech: Speech,
    },
    LoadVoice {
        folder: String,
    },
    /// Loads the model by itself, after the answer. A session that is open stays as it is.
    Open {
        session: u64,
        hear: HearAt,
        speech: Speech,
        /// The model that writes the words while they are said.
        live: Option<HearAt>,
    },
    /// With the samples.
    Feed {
        session: u64,
    },
    Hear {
        session: u64,
        /// Both as they are now: they count for what is not heard yet.
        hear: HearAt,
        speech: Speech,
    },
    Forget {
        session: u64,
    },
    Say {
        session: u64,
        folder: String,
        line: Line,
    },
    Hush {
        session: u64,
    },
    Close {
        session: u64,
    },
}

/// `id` 0: nobody waits for an answer.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Asked {
    pub id: u64,
    #[serde(flatten)]
    pub ask: Ask,
}

/// Why the helper could not do it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum No {
    /// The files are there and no model comes out of them.
    Model,
    Cancelled,
    Gone,
    Failed,
}

impl From<No> for Fault {
    fn from(no: No) -> Fault {
        match no {
            No::Model => Fault::Damaged,
            No::Cancelled => Fault::Cancelled,
            No::Gone => Fault::Gone,
            No::Failed => Fault::Engine,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Told {
    Done,
    Heard {
        speech: u32,
        silence: u32,
        /// The words so far.
        live: Option<String>,
    },
    Text(HeardText),
    /// With the samples.
    Sound {
        rate: u32,
    },
    No(No),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Answer {
    pub id: u64,
    pub told: Told,
}

pub fn frame<T: Serialize>(head: &T, samples: &[i16]) -> Vec<u8> {
    let head = serde_json::to_vec(head).expect("plain data");
    let mut out = Vec::with_capacity(8 + head.len() + samples.len() * 2);
    out.extend_from_slice(&(head.len() as u32).to_le_bytes());
    out.extend_from_slice(&head);
    out.extend_from_slice(&(samples.len() as u32 * 2).to_le_bytes());
    for sample in samples {
        out.extend_from_slice(&sample.to_le_bytes());
    }
    out
}

fn length(bytes: [u8; 4], most: usize) -> io::Result<usize> {
    let length = u32::from_le_bytes(bytes) as usize;
    if length > most { Err(Error::new(ErrorKind::InvalidData, "a frame that is too long")) } else { Ok(length) }
}

fn parts<T: for<'a> Deserialize<'a>>(head: &[u8], body: &[u8]) -> io::Result<(T, Vec<i16>)> {
    let head = serde_json::from_slice(head).map_err(|e| Error::new(ErrorKind::InvalidData, e))?;
    Ok((head, body.as_chunks().0.iter().map(|b| i16::from_le_bytes(*b)).collect()))
}

/// The next frame, in the helper.
pub fn read<T: for<'a> Deserialize<'a>>(from: &mut impl io::Read) -> io::Result<(T, Vec<i16>)> {
    let mut four = [0; 4];
    from.read_exact(&mut four)?;
    let mut head = vec![0; length(four, MAX_TEXT)?];
    from.read_exact(&mut head)?;
    from.read_exact(&mut four)?;
    let mut body = vec![0; length(four, MAX_SAMPLES * 2)?];
    from.read_exact(&mut body)?;
    parts(&head, &body)
}

/// The next frame, in the app.
pub async fn next<T: for<'a> Deserialize<'a>>(from: &mut (impl AsyncRead + Unpin)) -> io::Result<(T, Vec<i16>)> {
    let mut four = [0; 4];
    from.read_exact(&mut four).await?;
    let mut head = vec![0; length(four, MAX_TEXT)?];
    from.read_exact(&mut head).await?;
    from.read_exact(&mut four).await?;
    let mut body = vec![0; length(four, MAX_SAMPLES * 2)?];
    from.read_exact(&mut body).await?;
    parts(&head, &body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_frame_comes_out_as_it_went_in() {
        let asked = Asked { id: 7, ask: Ask::Feed { session: 3 } };
        let samples = [0, 1, -1, i16::MAX, i16::MIN];
        let mut two = frame(&asked, &samples);
        two.extend(frame(&Answer { id: 8, told: Told::Text("zażółć".into()) }, &[]));
        let mut from = two.as_slice();
        assert_eq!(read::<Asked>(&mut from).unwrap(), (asked.clone(), samples.to_vec()));
        assert_eq!(read::<Answer>(&mut from).unwrap().0.told, Told::Text("zażółć".into()));
        assert_eq!(read::<Answer>(&mut from).unwrap_err().kind(), ErrorKind::UnexpectedEof);
        let mut from = two.as_slice();
        assert_eq!(next::<Asked>(&mut from).await.unwrap(), (asked, samples.to_vec()));
    }

    #[test]
    fn a_session_and_every_text_know_what_the_user_speaks() {
        let of = |ask: Ask| serde_json::to_value(Asked { id: 1, ask }).unwrap();
        let hear = HearAt { model: HearModel::Ultra, folder: "m".into() };
        let speech = Speech { language: "pl".into(), system: vec!["pl".into(), "en-US".into()] };
        let told = serde_json::json!({ "language": "pl", "system": ["pl", "en-US"] });
        let model = serde_json::json!({ "model": "parakeet-ultra", "folder": "m" });
        assert_eq!(
            of(Ask::Open { session: 3, hear: hear.clone(), speech, live: None }),
            serde_json::json!({ "id": 1, "do": "open", "session": 3, "hear": model, "speech": told, "live": null })
        );
        assert_eq!(
            of(Ask::Hear { session: 3, hear, speech: Speech::auto() }),
            serde_json::json!({ "id": 1, "do": "hear", "session": 3, "hear": model, "speech": { "language": "auto", "system": [] } })
        );
    }

    #[test]
    fn garbage_is_no_reason_to_take_all_the_memory() {
        let read = |bytes: &[u8]| read::<Asked>(&mut &bytes[..]).unwrap_err().kind();
        assert_eq!(read(b"Hello, this is no frame"), ErrorKind::InvalidData);
        let mut long = frame(&Asked { id: 1, ask: Ask::Feed { session: 3 } }, &[]);
        let at = long.len() - 4;
        long[at..].copy_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(read(&long), ErrorKind::InvalidData);
    }
}
