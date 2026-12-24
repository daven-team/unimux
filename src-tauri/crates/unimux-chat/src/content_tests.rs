//! The shapes of a content, what is refused in it, and what becomes of the pictures.
use std::sync::Arc;

use base64::engine::general_purpose::STANDARD;
use parking_lot::Mutex;
use serde_json::json;

use super::*;
use crate::adapter::EventSink;
use crate::ids::ThreadId;
use crate::media::header::tests::{gif_of, png_of};
use crate::store::ChatDirs;

/// The start of a small picture that a program made.
pub(crate) fn png() -> Vec<u8> {
    png_of(4, 3, 8, &[])
}

pub(crate) fn encoded(bytes: &[u8]) -> String {
    STANDARD.encode(bytes)
}

/// The names of the pictures and the notes.
pub(crate) fn seen(found: &Found) -> (Vec<(&str, MediaOrigin)>, &[Note]) {
    (found.pictures.iter().map(|p| (p.name.as_str(), p.origin)).collect(), &found.notes)
}

/// Collects what an adapter hands over.
#[derive(Default)]
pub(crate) struct Seen(pub Mutex<Vec<(ThreadEvent, Found)>>);

impl Seen {
    pub fn new() -> Arc<Seen> {
        Arc::default()
    }

    /// How many pictures and which notes came with the completed items.
    pub fn completed(&self) -> Vec<(usize, Vec<Note>)> {
        let events = self.0.lock();
        let done = events.iter().filter(|(event, _)| matches!(event, ThreadEvent::ItemCompleted { .. }));
        done.map(|(_, found)| (found.pictures.len(), found.notes.clone())).collect()
    }
}

impl EventSink for Seen {
    fn emit(&self, thread: &ThreadId, event: ThreadEvent) {
        self.emit_with(thread, event, Found::default());
    }

    fn emit_with(&self, _: &ThreadId, event: ThreadEvent, found: Found) {
        self.0.lock().push((event, found));
    }
}

fn bytes_of(found: &Found) -> Vec<&[u8]> {
    let of = |picture| match picture {
        &NewPicture { from: PictureSource::Bytes(ref bytes), .. } => bytes.as_slice(),
        _ => panic!("no file is read because a result names it"),
    };
    found.pictures.iter().map(of).collect()
}

#[test]
fn every_shape_of_a_picture_is_read_between_the_texts() {
    let (png, gif) = (png(), gif_of(2, 2, 1));
    let data = encoded(&png);
    for picture in [
        json!({ "type": "image", "data": data, "mimeType": "image/png" }),
        // The type is what the bytes say.
        json!({ "type": "image", "data": data, "mimeType": "text/html" }),
        json!({ "type": "image", "source": { "type": "base64", "media_type": "image/png", "data": data } }),
        json!({ "type": "image", "source": { "type": "url", "url": format!("data:image/png;base64,{data}") } }),
        json!({ "type": "image", "data": format!("data:image/png;base64,{data}") }),
        json!({ "type": "inputImage", "imageUrl": format!("data:image/png;base64,{data}") }),
        json!({ "type": "resource", "resource": { "uri": "a.png", "mimeType": "image/png", "blob": data } }),
        // Without padding, and in lines.
        json!({ "type": "image", "data": data.trim_end_matches('=') }),
        json!({ "type": "image", "data": data.as_bytes().chunks(7).map(|c| std::str::from_utf8(c).unwrap()).collect::<Vec<_>>().join("\r\n") }),
    ] {
        let more = json!({ "type": "image", "data": encoded(&gif), "mimeType": "image/gif" });
        let content = json!([{ "type": "text", "text": "one" }, picture, { "type": "text", "text": "two" }, more]);
        let Content { text, found } = read(&content);
        assert_eq!((text.as_str(), bytes_of(&found)), ("one\ntwo", vec![png.as_slice(), gif.as_slice()]), "{picture}");
        assert_eq!(found.notes, []);
    }
    let plain = read(&json!("just text"));
    assert_eq!((plain.text.as_str(), plain.found), ("just text", Found::default()));
}

#[test]
fn what_cannot_be_shown_is_counted_and_never_silent() {
    let image = |data: &str| json!({ "type": "image", "data": data, "mimeType": "image/png" });
    let good = encoded(&png());
    let html = encoded(b"<html><script>alert(1)</script></html>");
    let svg = encoded(b"<svg xmlns='http://www.w3.org/2000/svg'></svg>");
    let broken = format!("{good}%%%");
    let content = read(&json!([image(&broken), image("%%%"), image(&html), image(&svg), image(&good)]));
    assert_eq!((content.found.pictures.len(), content.found.notes), (1, vec![Note::NoPicture(4)]));

    let nine = read(&Value::Array(vec![image(&good); 10]));
    assert_eq!((nine.found.pictures.len(), nine.found.notes), (PICTURES_PER_RESULT, vec![Note::More(2)]));
}

/// Its content is no base64 at all: with the length alone it is refused.
#[test]
fn a_picture_is_too_large_before_it_is_decoded() {
    let limit = usize::try_from(PICTURE_BYTES).unwrap();
    let content = read(&json!({ "type": "image", "data": "%".repeat((limit + 1024 * 1024) / 3 * 4) }));
    assert_eq!((content.found.pictures.len(), content.found.notes), (0, vec![Note::TooLarge(1)]));

    let mut whole = png();
    whole.resize(limit, 0);
    assert_eq!(read(&json!({ "type": "image", "data": encoded(&whole) })).found.pictures.len(), 1);
}

#[test]
fn addresses_and_paths_are_only_shown() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("a.png");
    std::fs::write(&file, png()).unwrap();
    let path = file.to_str().unwrap();
    let content = read(&json!([
        { "type": "resource_link", "name": ".env", "uri": "file:///p/.env" },
        { "type": "resource_link", "name": "a", "title": "A picture", "uri": path, "mimeType": "image/png" },
        { "type": "image", "source": { "type": "url", "url": "https://host.invalid/a.png" } },
        { "type": "image", "uri": path },
        { "type": "inputImage", "imageUrl": "http://host.invalid/b.png" },
        { "type": "resource", "resource": { "uri": "file:///p/a.pdf", "blob": encoded(b"%PDF-1.7 and more of it") } },
        { "type": "resource", "resource": { "uri": "file:///p/a.txt", "text": "the text" } },
        { "type": "audio", "data": "AAAA" },
        { "type": "resource_link", "name": "long", "uri": "x".repeat(5000) },
    ]));
    assert_eq!(content.found, Found::default());
    let lines: Vec<&str> = content.text.lines().collect();
    let link = format!("A picture ({path})");
    let first = [".env (file:///p/.env)", &link, "https://host.invalid/a.png", path, "http://host.invalid/b.png"];
    assert_eq!(lines[..5], first);
    assert_eq!(lines[5..8], ["file:///p/a.pdf", "the text", "[audio]"]);
    assert_eq!(lines[8].chars().count(), "long ()".len() + ADDRESS_CHARS);
}

#[test]
fn pictures_are_named_after_their_tool_and_never_print_their_content() {
    let image = json!({ "type": "image", "data": encoded(&png()) });
    let resource = json!({ "type": "resource", "resource": { "uri": "file:///p/chart.v2.png?x=1", "blob": encoded(&png()) } });
    let found = read(&json!([image, resource, image])).found.called("mcp/shot\\of", MediaOrigin::ToolResult);
    let names: Vec<&str> = found.pictures.iter().map(|p| p.name.as_str()).collect();
    assert_eq!(names, ["mcp shot of", "chart.v2", "mcp shot of-3"]);
    let printed = format!("{found:?}");
    assert!(printed.contains(&format!("{} bytes", png().len())) && !printed.contains("80, 78, 71"), "{printed}");
}

struct Rig {
    dir: tempfile::TempDir,
    store: MediaStore,
}

impl Rig {
    fn new() -> Rig {
        let dir = tempfile::tempdir().unwrap();
        let store = MediaStore::new(&ChatDirs::in_data_dir(&dir.path().join("data")));
        for folder in ["p", "home", "other"] {
            std::fs::create_dir(dir.path().join(folder)).unwrap();
        }
        Rig { dir, store }
    }

    /// Keeps `picture` for a thread in `p`.
    fn keep(&self, picture: NewPicture) -> (Vec<ChatMedia>, Vec<Note>) {
        let project = self.dir.path().join("p");
        let data_dir = self.dir.path().join("data");
        let place = MediaPlace { base: project.clone(), roots: Roots::new([project]).never(&data_dir) };
        let owner = MediaOwner::from(&ThreadId::new());
        let to = Keeper { store: &self.store, owner, place: Some(place), data_dir: &data_dir };
        Found { pictures: vec![picture], notes: Vec::new() }.keep(&to)
    }

    fn file(&self, path: &str, origin: MediaOrigin, or: Option<Vec<u8>>) -> (Vec<ChatMedia>, Vec<Note>) {
        let from = PictureSource::File { path: path.into(), also: vec![self.dir.path().join("home")], or };
        self.keep(NewPicture { name: "image".into(), origin, from })
    }

    fn write(&self, path: &str, content: &[u8]) -> String {
        let file = self.dir.path().join(path);
        std::fs::write(&file, content).unwrap();
        file.to_str().unwrap().into()
    }
}

#[test]
fn the_type_and_the_extension_come_from_the_bytes() {
    let rig = Rig::new();
    let picture =
        |bytes: Vec<u8>| NewPicture { name: "shot".into(), origin: MediaOrigin::ToolResult, from: PictureSource::Bytes(bytes) };
    let (kept, notes) = rig.keep(picture(gif_of(30, 20, 1)));
    assert_eq!(
        (kept[0].name.as_str(), kept[0].mime.as_str(), kept[0].width, kept[0].height),
        ("shot.gif", "image/gif", Some(30), Some(20))
    );
    assert_eq!(notes, []);
    let (kept, notes) = rig.keep(picture(b"no picture".to_vec()));
    assert_eq!((kept, notes), (Vec::new(), vec![Note::NoPicture(1)]));
}

#[test]
fn a_file_of_the_provider_has_to_lie_in_a_folder_of_the_thread_or_its_home() {
    let rig = Rig::new();
    let made = MediaOrigin::Generated;
    for good in [rig.write("p/a.png", &png()), rig.write("home/a.png", &png()), "a.png".into()] {
        let (kept, notes) = rig.file(&good, made, None);
        assert_eq!((kept.len(), kept[0].name.as_str(), kept[0].origin, notes.len()), (1, "a.png", made, 0), "{good}");
    }
    let private = rig.write("other/id_rsa.png", &png());
    let share = if cfg!(windows) { r"\\host.invalid\share\a.png" } else { "//host.invalid/share/a.png" };
    let (outside, gone) = (Note::Outside, Note::NotThere);
    for (bad, why) in [(private.as_str(), outside), ("../other/id_rsa.png", outside), (share, outside), ("gone.png", gone)] {
        assert_eq!(rig.file(bad, made, None), (Vec::new(), vec![Note::NoFile]), "{bad}");
        // The content in the event is used instead.
        let (kept, notes) = rig.file(bad, made, Some(png()));
        assert_eq!((kept.len(), kept[0].name.as_str(), notes.len()), (1, "image.png", 0), "{bad}");
        assert_eq!(rig.file(bad, MediaOrigin::Viewed, None), (Vec::new(), vec![why]), "{bad}");
    }
}

/// The user has the file on his disk, so the true reason counts and not that none arrived.
#[test]
fn a_file_that_cannot_be_kept_tells_why() {
    let rig = Rig::new();
    let text = rig.write("p/auth.json", b"{\"key\":\"secret\"}");
    let mut large = png();
    large.resize(usize::try_from(PICTURE_BYTES).unwrap() + 1, 0);
    let large = rig.write("home/large.png", &large);
    let origins = [MediaOrigin::Generated, MediaOrigin::Viewed];
    for origin in origins {
        assert_eq!(rig.file(&text, origin, None), (Vec::new(), vec![Note::NoPicture(1)]));
        assert_eq!(rig.file(&large, origin, None), (Vec::new(), vec![Note::TooLarge(1)]));
    }
    // A store that cannot be written, as on a full disk.
    let good = rig.write("p/a.png", &png());
    let data = rig.dir.path().join("data");
    std::fs::remove_dir_all(&data).unwrap();
    std::fs::write(&data, "").unwrap();
    for origin in origins {
        assert_eq!(rig.file(&good, origin, None), (Vec::new(), vec![Note::NotKept(1)]));
    }
}

#[test]
fn a_link_out_of_the_folders_is_not_followed() {
    let rig = Rig::new();
    rig.write("other/a.png", &png());
    let (target, link) = (rig.dir.path().join("other"), rig.dir.path().join("home").join("link"));
    #[cfg(windows)]
    junction::create(&target, &link).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&target, &link).unwrap();
    let file = link.join("a.png");
    assert!(file.exists());
    assert_eq!(rig.file(file.to_str().unwrap(), MediaOrigin::Generated, None).1, [Note::NoFile]);
}

#[test]
fn a_dropped_line_counts_for_one_turn() {
    let mut lines = DroppedLines::default();
    lines.count(1);
    assert!(lines.turn_over());
    assert!(!lines.turn_over());
    lines.count(2);
    assert!(lines.turn_over());
}

/// Every text of a note is one the app can translate.
#[test]
fn the_notes_are_in_the_message_table() {
    let table = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../src/shared/chatToolPictureMessages.ts");
    let table = std::fs::read_to_string(table).unwrap();
    for key in [TOO_LARGE, NO_PICTURE, MORE, NOT_KEPT, NO_FILE, OUTSIDE, NOT_THERE, PICTURE_LIMIT, NOT_RECEIVED] {
        assert!(table.contains(&format!("'{key}':")), "{key}");
    }
}
