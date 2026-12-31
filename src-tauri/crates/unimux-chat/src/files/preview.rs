//! What the page shows of one file without opening it. A picture is drawn, a text is shown as text: the source of a page or of an SVG
//! too, so nothing in a file ever runs or loads anything. Everything else is told by its name and its size.
use std::io::Read;
use std::path::Path;

use serde::Serialize;

use crate::media::{OpenedFile, Original, PICTURE_BYTES, header};

/// What is shown of a long text.
pub const TEXT_BYTES: u64 = 256 * 1024;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PreviewKind {
    Image,
    Text,
    /// Neither: only its name and size are shown.
    #[default]
    None,
    /// It is not there any more.
    Gone,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePreview {
    pub kind: PreviewKind,
    pub size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// `text` is only the start.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub is_cut: bool,
    /// The content of a picture of a project; one of a chat has an address of its own (`mediaUrl`).
    #[serde(skip)]
    pub bytes: Option<Vec<u8>>,
    /// The type of `bytes`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mime: Option<&'static str>,
    /// Of a copy that a chat keeps: what became of the file it was made of.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub original: Option<Original>,
    /// Of a file of a project: when it was written last (ms).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changed_at: Option<i64>,
}

impl FilePreview {
    pub(crate) fn gone() -> FilePreview {
        FilePreview { kind: PreviewKind::Gone, ..FilePreview::default() }
    }

    pub(crate) fn of_start(start: &[u8], size: u64) -> FilePreview {
        let is_cut = (start.len() as u64) < size;
        match text_of(start, is_cut) {
            Some(text) => FilePreview { kind: PreviewKind::Text, size, text: Some(text), is_cut, ..FilePreview::default() },
            None => FilePreview { size, ..FilePreview::default() },
        }
    }

    /// Of a file of a project, open: what is read is the file that was looked at.
    pub(crate) fn of_file(mut file: OpenedFile) -> std::io::Result<FilePreview> {
        let size = file.size();
        let mut start = Vec::new();
        file.by_ref().take(TEXT_BYTES).read_to_end(&mut start)?;
        if header::Format::of(&start).is_none() || size > PICTURE_BYTES {
            return Ok(FilePreview::of_start(&start, size));
        }
        file.take(PICTURE_BYTES + 1 - start.len() as u64).read_to_end(&mut start)?;
        let Some(picture) = header::read(&start).filter(|p| start.len() as u64 <= PICTURE_BYTES && crate::media::is_drawable(*p))
        else {
            return Ok(FilePreview { size, ..FilePreview::default() });
        };
        header::end_jpeg(&mut start);
        Ok(FilePreview {
            kind: PreviewKind::Image,
            size,
            mime: Some(picture.format.mime()),
            bytes: Some(start),
            ..FilePreview::default()
        })
    }
}

/// `bytes` as a text; `None` for what is none. `is_cut`: they may end in the middle of a letter.
fn text_of(bytes: &[u8], is_cut: bool) -> Option<String> {
    let wide = |of: fn([u8; 2]) -> u16| {
        let units = bytes[2..].chunks_exact(2).map(|pair| of([pair[0], pair[1]]));
        char::decode_utf16(units).map(|c| c.unwrap_or(char::REPLACEMENT_CHARACTER)).collect::<String>()
    };
    let text = match bytes {
        [0xff, 0xfe, ..] => wide(u16::from_le_bytes),
        [0xfe, 0xff, ..] => wide(u16::from_be_bytes),
        _ => {
            let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
            if bytes.starts_with(b"%PDF") || bytes.contains(&0) {
                return None;
            }
            match std::str::from_utf8(bytes) {
                Ok(text) => text.to_string(),
                Err(e) if is_cut && e.error_len().is_none() => String::from_utf8_lossy(&bytes[..e.valid_up_to()]).into_owned(),
                // An older encoding still reads well enough to tell which file it is; a program does not.
                Err(_) => String::from_utf8_lossy(bytes).into_owned(),
            }
        }
    };
    let odd = text
        .chars()
        .filter(|c| (c.is_control() && !matches!(c, '\n' | '\r' | '\t' | '\u{c}' | '\u{1b}')) || *c == '\u{fffd}')
        .count();
    (odd * 10 <= text.chars().count()).then_some(text)
}

/// When a file was written last.
pub(crate) fn changed_at(path: &Path) -> Option<i64> {
    let at = std::fs::metadata(path).ok()?.modified().ok()?;
    i64::try_from(at.duration_since(std::time::SystemTime::UNIX_EPOCH).ok()?.as_millis()).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_is_shown_as_text_and_a_program_is_not() {
        let kind = |bytes: &[u8]| FilePreview::of_start(bytes, bytes.len() as u64);
        for (bytes, text) in [
            (&b"zwyk\xc5\x82y"[..], "zwykły"),
            (b"\xef\xbb\xbfa;b\n", "a;b\n"),
            (b"\xff\xfeA\0\x05\x01", "Aą"),
            (b"<svg onload=\"alert(1)\"/>", "<svg onload=\"alert(1)\"/>"),
            (b"", ""),
        ] {
            assert_eq!(kind(bytes).text.as_deref(), Some(text));
        }
        // Windows-1250.
        assert_eq!(kind("Zamówienie nr 12 z dnia 3 maja".to_string().replace('ó', "?").as_bytes()).kind, PreviewKind::Text);
        assert_eq!(kind(b"Zam\xf3wienie nr 12 z dnia 3 maja").kind, PreviewKind::Text);
        for bytes in [&b"MZ\x90\0\x03\0"[..], b"%PDF-1.7\n%abc", &[0x80; 40], b"\x01\x02\x03\x04"] {
            assert_eq!((kind(bytes).kind, kind(bytes).text), (PreviewKind::None, None));
        }
    }

    #[test]
    fn of_a_long_text_the_start_is_shown_and_no_half_letter() {
        let cut = FilePreview::of_start("aż".repeat(3).as_bytes().split_last().unwrap().1, 9_000);
        assert_eq!((cut.text.as_deref(), cut.is_cut, cut.size), (Some("ażaża"), true, 9_000));
    }
}
