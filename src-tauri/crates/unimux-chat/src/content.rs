//! What is in the result of a tool, or in a message: its text and its pictures, in the shapes of MCP, Claude, Codex, ACP and Pi.
//! Results come from foreign programs and servers, so
//!
//! - only a picture whose bytes ARE in the content is taken. An address or a path in it is shown and nothing more: no file is
//!   read and nothing is fetched because a result names it;
//! - the length is looked at before anything is decoded, and the type is what the first bytes say;
//! - what cannot be shown leaves a [`Note`], never silence.
//!
//! An adapter hands a [`Found`] over with its event ([`EventSink::emit_with`](crate::adapter::EventSink::emit_with)). The thread
//! actor keeps the pictures ([`Found::keep`]) before it shows the event, so the events stay in their order and no event ever
//! holds the content of a picture.
use std::fmt;
use std::path::{Path, PathBuf};

use base64::Engine;
use base64::alphabet;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use serde_json::Value;

use crate::event::{ChatMedia, MediaOrigin, ThreadEvent};
use crate::ids::ItemId;
use crate::media::header::{Format, MAGIC_BYTES};
use crate::media::{
    MediaError, MediaOwner, MediaPlace, MediaStore, NewMedia, OpenedFile, PICTURE_BYTES, PICTURES_PER_RESULT, RefuseReason,
    Resolved, Roots, open_resolved, resolve_local,
};

/// Some programs leave the padding out.
const BASE64: GeneralPurpose = GeneralPurpose::new(
    &alphabet::STANDARD,
    GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent),
);
/// How much of an address or a name is shown.
const ADDRESS_CHARS: usize = 300;
/// How much of the name of a tool becomes the name of its picture.
const NAME_CHARS: usize = 60;

/// Pictures that came with an event and are not kept yet, and what there is to say about those that are missing.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Found {
    pub pictures: Vec<NewPicture>,
    pub notes: Vec<Note>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewPicture {
    /// Without folder and extension; empty until [`Found::called`].
    pub name: String,
    pub origin: MediaOrigin,
    pub from: PictureSource,
}

#[derive(Clone, PartialEq, Eq)]
pub enum PictureSource {
    Bytes(Vec<u8>),
    /// A file the provider itself names (never a tool): only a picture that lies in a folder of the thread or in one of
    /// `also`, else `or`.
    File {
        path: String,
        also: Vec<PathBuf>,
        or: Option<Vec<u8>>,
    },
}

/// Never the content.
impl fmt::Debug for PictureSource {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            PictureSource::Bytes(bytes) => write!(f, "{} bytes", bytes.len()),
            PictureSource::File { path, also, or } => {
                write!(f, "File({path:?}, {also:?}, {:?} bytes)", or.as_ref().map(Vec::len))
            }
        }
    }
}

/// Why a picture is missing, for the user.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Note {
    /// So many are too large.
    TooLarge(usize),
    /// So many are none the chat can show: another type, or damaged.
    NoPicture(usize),
    /// So many came after the last one that is kept.
    More(usize),
    /// So many could not be written.
    NotKept(usize),
    /// Codex made one, but gave neither its content nor a file it may be copied from.
    NoFile,
    /// The agent looked at a file that lies in no folder it may be copied from.
    Outside,
    /// The agent looked at a file that is gone.
    NotThere,
    /// The limit of the account for pictures.
    PictureLimit,
    /// A call without a result, in a turn that lost a line for its length.
    NotReceived,
}

pub const TOO_LARGE: &str = "Obrazy większe niż 20 MB, których tu nie ma: {count}";
pub const NO_PICTURE: &str = "Obrazy, których nie da się tu pokazać: {count}";
pub const MORE: &str = "Kolejne obrazy z tego wyniku, których tu nie ma: {count}";
pub const NOT_KEPT: &str = "Obrazy, których nie udało się zapisać: {count}";
pub const NO_FILE: &str = "Codex zrobił obraz, ale unimux nie dostał pliku.";
pub const OUTSIDE: &str = "Obraz leży poza projektem, więc nie ma tu jego kopii.";
pub const NOT_THERE: &str = "Pliku obrazu już nie ma, więc nie ma tu jego kopii.";
pub const PICTURE_LIMIT: &str = "Codex wykorzystał limit tworzenia obrazów na tym koncie.";
pub const NOT_RECEIVED: &str = "Wynik nie dotarł. Możliwe, że był za duży.";

impl Note {
    /// The message (`src/shared/chatToolPictureMessages.ts`) and its `{count}`.
    pub fn message(self) -> (&'static str, Option<usize>) {
        match self {
            Note::TooLarge(count) => (TOO_LARGE, Some(count)),
            Note::NoPicture(count) => (NO_PICTURE, Some(count)),
            Note::More(count) => (MORE, Some(count)),
            Note::NotKept(count) => (NOT_KEPT, Some(count)),
            Note::NoFile => (NO_FILE, None),
            Note::Outside => (OUTSIDE, None),
            Note::NotThere => (NOT_THERE, None),
            Note::PictureLimit => (PICTURE_LIMIT, None),
            Note::NotReceived => (NOT_RECEIVED, None),
        }
    }
}

/// What a picture that was not kept is told as.
impl From<MediaError> for Note {
    fn from(e: MediaError) -> Note {
        match e {
            MediaError::PictureTooLarge => Note::TooLarge(1),
            MediaError::NotAPicture => Note::NoPicture(1),
            MediaError::Gone | MediaError::Refused(RefuseReason::NotFound) => Note::NotThere,
            MediaError::Refused(RefuseReason::Network | RefuseReason::Private) => Note::Outside,
            _ => Note::NotKept(1),
        }
    }
}

impl From<Note> for Found {
    fn from(note: Note) -> Found {
        Found { pictures: Vec::new(), notes: vec![note] }
    }
}

impl Found {
    pub fn is_empty(&self) -> bool {
        self.pictures.is_empty() && self.notes.is_empty()
    }

    /// Where the pictures come from, and how those without a name of their own are called.
    pub fn called(mut self, name: &str, origin: MediaOrigin) -> Found {
        let plain = name.replace(['/', '\\'], " ");
        let name: String = plain.trim().chars().take(NAME_CHARS).collect();
        for (nth, picture) in (1..).zip(&mut self.pictures) {
            picture.origin = origin;
            if picture.name.is_empty() {
                picture.name = if nth == 1 { name.clone() } else { format!("{name}-{nth}") };
            }
        }
        self
    }

    /// The bytes of the pictures.
    pub(crate) fn bytes(&self) -> usize {
        let of = |from: &PictureSource| match from {
            PictureSource::Bytes(bytes) => bytes.capacity(),
            PictureSource::File { or, .. } => or.as_ref().map_or(0, Vec::capacity),
        };
        self.pictures.iter().map(|picture| of(&picture.from)).sum()
    }

    /// Notes one more; those of the same kind count together.
    pub fn note(&mut self, note: Note) {
        for known in &mut self.notes {
            match (known, note) {
                (Note::TooLarge(all), Note::TooLarge(more))
                | (Note::NoPicture(all), Note::NoPicture(more))
                | (Note::More(all), Note::More(more))
                | (Note::NotKept(all), Note::NotKept(more)) => {
                    *all += more;
                    return;
                }
                (known, note) if *known == note => return,
                _ => {}
            }
        }
        self.notes.push(note);
    }

    /// Writes the pictures into the store and answers what the event shows. Waits for the disk.
    pub(crate) fn keep(self, to: &Keeper) -> (Vec<ChatMedia>, Vec<Note>) {
        let mut left = Found { pictures: Vec::new(), notes: self.notes };
        let mut kept = Vec::new();
        for picture in self.pictures {
            let origin = picture.origin;
            match to.keep(picture) {
                Ok(media) => kept.push(media),
                // The row has the path Codex named.
                Err(Note::Outside | Note::NotThere) if origin == MediaOrigin::Generated => left.note(Note::NoFile),
                Err(note) => left.note(note),
            }
        }
        (kept, left.notes)
    }
}

/// Where the pictures of a thread go, and where files of it may come from.
pub(crate) struct Keeper<'a> {
    pub store: &'a MediaStore,
    pub owner: MediaOwner,
    pub place: Option<MediaPlace>,
    pub data_dir: &'a Path,
}

impl Keeper<'_> {
    fn keep(&self, picture: NewPicture) -> Result<ChatMedia, Note> {
        let NewPicture { name, origin, from } = picture;
        let add_bytes = |bytes: &[u8]| {
            let extension = Format::of(bytes).map_or("png", Format::extension);
            self.store.add_bytes(&self.owner, bytes, NewMedia::picture(format!("{name}.{extension}"), origin)).map_err(Note::from)
        };
        match from {
            PictureSource::Bytes(bytes) => add_bytes(&bytes),
            PictureSource::File { path, also, or } => {
                let file = self.open(&path, also).and_then(|file| {
                    let name = file.path().file_name().unwrap_or_default().to_string_lossy().into_owned();
                    self.store.add_file(&self.owner, file, NewMedia::picture(name, origin)).map_err(Note::from)
                });
                match (file, or) {
                    (Err(_), Some(bytes)) => add_bytes(&bytes),
                    (file, _) => file,
                }
            }
        }
    }

    /// The file `path`, when it lies in a folder of the thread or in one of `also`.
    fn open(&self, path: &str, also: Vec<PathBuf>) -> Result<OpenedFile, Note> {
        let base = self.place.as_ref().map_or(Path::new(""), |place| &place.base);
        let find = |roots: &Roots| match resolve_local(path, base, roots) {
            Resolved::Inside(real) => Ok(real),
            Resolved::Outside(_) => Err(Note::Outside),
            Resolved::Refused(reason) => Err(MediaError::from(reason).into()),
        };
        let of_thread = self.place.as_ref().map_or(Err(Note::Outside), |place| find(&place.roots));
        let real = of_thread.or_else(|why| {
            let also = find(&Roots::new(also).never(self.data_dir));
            // A share is only asked for a file when the project lies on it.
            also.map_err(|other| if why == Note::NotThere { why } else { other })
        })?;
        open_resolved(&real).map_err(|reason| MediaError::from(reason).into())
    }
}

/// The pictures of the events an adapter just made, until it hands the events over.
#[derive(Debug, Default)]
pub(crate) struct Finds(Vec<(ItemId, Found)>);

impl Finds {
    /// `found` belongs to the end of the item `id`.
    pub fn add(&mut self, id: &ItemId, found: Found) {
        if !found.is_empty() {
            self.0.push((id.clone(), found));
        }
    }

    /// What belongs to `event`.
    pub fn take(&mut self, event: &ThreadEvent) -> Found {
        let ThreadEvent::ItemCompleted { item } = event else { return Found::default() };
        let at = self.0.iter().position(|(id, _)| *id == item.id);
        at.map(|at| self.0.remove(at).1).unwrap_or_default()
    }
}

/// How many lines of a provider were dropped for their length.
#[derive(Debug, Default)]
pub(crate) struct DroppedLines {
    all: u64,
    before: u64,
}

impl DroppedLines {
    /// `all`: since the process began.
    pub fn count(&mut self, all: u64) {
        self.all = all;
    }

    /// A turn ends, or the next one begins; whether a line was dropped since the last time.
    pub fn turn_over(&mut self) -> bool {
        std::mem::replace(&mut self.before, self.all) != self.all
    }
}

/// A content that was read.
#[derive(Debug, Default)]
pub(crate) struct Content {
    /// The texts, a line for each part.
    pub text: String,
    pub found: Found,
}

/// Reads the parts of `content`: a text, a part or a list of parts.
pub(crate) fn read(content: &Value) -> Content {
    match content {
        Value::String(text) => Content { text: text.clone(), found: Found::default() },
        Value::Array(parts) => read_parts(parts),
        Value::Object(_) => read_parts([content]),
        _ => Content::default(),
    }
}

pub(crate) fn read_parts<'a>(parts: impl IntoIterator<Item = &'a Value>) -> Content {
    let (mut texts, mut found) = (Vec::new(), Found::default());
    for part in parts {
        match read_part(part) {
            Part::Text(text) => texts.push(text),
            Part::Picture { .. } if found.pictures.len() >= PICTURES_PER_RESULT => found.note(Note::More(1)),
            Part::Picture { data, name } => match decode(data) {
                Ok(bytes) => {
                    let from = PictureSource::Bytes(bytes);
                    found.pictures.push(NewPicture { name, origin: MediaOrigin::ToolResult, from });
                }
                Err(note) => found.note(note),
            },
            Part::Nothing => {}
        }
    }
    Content { text: texts.join("\n"), found }
}

/// The picture of a `data:` address; `None` for any other text.
pub(crate) fn read_data_address(address: &str) -> Option<Found> {
    let data = data_of(address.trim())?;
    Some(match decode(data) {
        Ok(bytes) => {
            let from = PictureSource::Bytes(bytes);
            Found { pictures: vec![NewPicture { name: String::new(), origin: MediaOrigin::ToolResult, from }], notes: Vec::new() }
        }
        Err(note) => note.into(),
    })
}

/// The picture in `data`, as base64 or as a `data:` address.
pub(crate) fn picture_bytes(data: &str) -> Option<Vec<u8>> {
    decode(data_of(data).unwrap_or(data)).ok()
}

enum Part<'a> {
    Text(String),
    Picture { data: &'a str, name: String },
    Nothing,
}

fn read_part(part: &Value) -> Part<'_> {
    let text = |value: &Value| value.as_str().filter(|text| !text.is_empty()).map(str::to_string);
    if let Some(text) = part["text"].as_str() {
        return Part::Text(text.to_string());
    }
    let Some(kind) = part["type"].as_str() else { return Part::Nothing };
    let picture = |data| Part::Picture { data, name: String::new() };
    let address = |address: &str| Part::Text(shown_address(None, address));
    match kind {
        "image" => {
            // MCP, ACP and Pi; then Claude.
            let data = part["data"].as_str().or(part["source"]["data"].as_str()).filter(|data| !data.is_empty());
            let elsewhere = || part["uri"].as_str().or(part["source"]["url"].as_str());
            match (data, elsewhere()) {
                (Some(data), _) => picture(data_of(data).unwrap_or(data)),
                (None, Some(uri)) => data_of(uri).map_or_else(|| address(uri), picture),
                (None, None) => Part::Text("[image]".into()),
            }
        }
        // Codex.
        "inputImage" => match part["imageUrl"].as_str() {
            Some(url) => data_of(url).map_or_else(|| address(url), picture),
            None => Part::Text("[image]".into()),
        },
        "resource" => {
            let resource = &part["resource"];
            let uri = resource["uri"].as_str().unwrap_or_default();
            match (text(&resource["text"]), resource["blob"].as_str()) {
                (Some(text), _) => Part::Text(text),
                (None, Some(blob)) if is_picture(blob) => Part::Picture { data: blob, name: stem_of(uri) },
                _ => Part::Text(shown_address(None, if uri.is_empty() { "[resource]" } else { uri })),
            }
        }
        "resource_link" => {
            let name = part["title"].as_str().or(part["name"].as_str());
            Part::Text(shown_address(name, part["uri"].as_str().unwrap_or_default()))
        }
        other => Part::Text(format!("[{other}]")),
    }
}

/// An address for the user: he can read it, nothing opens it.
fn shown_address(name: Option<&str>, address: &str) -> String {
    let address = if address.starts_with("data:") { "" } else { address };
    let short = |text: &str| text.chars().take(ADDRESS_CHARS).collect::<String>();
    match (name.filter(|name| !name.is_empty()), address) {
        (Some(name), "") => short(name),
        (Some(name), address) => format!("{} ({})", short(name), short(address)),
        (None, address) => short(address),
    }
}

/// The base64 of a `data:` address.
fn data_of(address: &str) -> Option<&str> {
    let (about, data) = address.strip_prefix("data:")?.split_once(',')?;
    about.ends_with(";base64").then_some(data)
}

/// The name of the file a path or an address ends with, without its extension.
pub(crate) fn stem_of(path: &str) -> String {
    let path = path.split(['?', '#']).next().unwrap_or_default();
    let name = path.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or_default();
    name.rsplit_once('.').map_or(name, |(stem, _)| stem).to_string()
}

/// Whether the start of `data` says that it is a picture.
fn is_picture(data: &str) -> bool {
    // Whole groups of four, a few more than needed: there may be line ends among them.
    let start: String = data.chars().take(64).filter(|c| !c.is_ascii_whitespace()).take(MAGIC_BYTES.div_ceil(3) * 4).collect();
    BASE64.decode(start).is_ok_and(|start| Format::of(&start).is_some())
}

fn decode(data: &str) -> Result<Vec<u8>, Note> {
    if (data.len() / 4 * 3) as u64 > PICTURE_BYTES + 2 {
        return Err(Note::TooLarge(1));
    }
    if !is_picture(data) {
        return Err(Note::NoPicture(1));
    }
    let decoded = if data.bytes().any(|b| b.is_ascii_whitespace()) {
        BASE64.decode(data.split_ascii_whitespace().collect::<String>())
    } else {
        BASE64.decode(data)
    };
    decoded.map_err(|_| Note::NoPicture(1))
}

#[cfg(test)]
#[path = "content_tests.rs"]
pub(crate) mod tests;
