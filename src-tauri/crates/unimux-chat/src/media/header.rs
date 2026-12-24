//! What the first bytes of a file say: whether it is a picture the chat can draw, and how large it is. PNG, JPEG, GIF and WebP
//! only. The name of a file never counts, and nothing here decodes a picture.
//!
//! Every byte may be hostile: each read goes through [`at`], and a header that makes no sense is no picture.

use super::FRAMES_COUNTED;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Picture {
    pub format: Format,
    /// As it is seen: a photo that its EXIF turns has its sides swapped.
    pub width: u32,
    pub height: u32,
    /// At least 1; counting stops at [`FRAMES_COUNTED`].
    pub frames: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Png,
    Jpeg,
    Gif,
    Webp,
}

/// How many bytes [`Format::of`] needs.
pub const MAGIC_BYTES: usize = 12;

impl Format {
    /// The format the first bytes name.
    pub fn of(head: &[u8]) -> Option<Format> {
        if head.starts_with(b"\x89PNG\r\n\x1a\n") {
            Some(Format::Png)
        } else if head.starts_with(&[0xff, 0xd8, 0xff]) {
            Some(Format::Jpeg)
        } else if head.starts_with(b"GIF87a") || head.starts_with(b"GIF89a") {
            Some(Format::Gif)
        } else if head.starts_with(b"RIFF") && head.get(8..12) == Some(b"WEBP") {
            Some(Format::Webp)
        } else {
            None
        }
    }

    pub fn mime(self) -> &'static str {
        match self {
            Format::Png => "image/png",
            Format::Jpeg => "image/jpeg",
            Format::Gif => "image/gif",
            Format::Webp => "image/webp",
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Format::Png => "png",
            Format::Jpeg => "jpg",
            Format::Gif => "gif",
            Format::Webp => "webp",
        }
    }
}

/// Reads the header of `bytes`, a whole file. `None` for anything that is no picture, or one without a size.
pub fn read(bytes: &[u8]) -> Option<Picture> {
    let format = Format::of(bytes)?;
    let (width, height, frames) = match format {
        Format::Png => png(bytes),
        Format::Jpeg => jpeg(bytes).map(|(w, h)| (w, h, 1)),
        Format::Gif => gif(bytes),
        Format::Webp => webp(bytes),
    }?;
    (width > 0 && height > 0).then_some(Picture { format, width, height, frames: frames.clamp(1, FRAMES_COUNTED) })
}

/// Whether a PNG or WebP ends before its own structure says so, as one that is still being written. The page would draw what
/// there is of it, or nothing, and tell nobody. A JPEG or GIF says nowhere how long it is, and many without an end are whole.
pub fn is_cut_off(bytes: &[u8]) -> bool {
    match Format::of(bytes) {
        Some(Format::Png) => {
            let mut chunk = 8usize;
            while let (Some(len), Some(kind)) = (u32_be(bytes, chunk), at::<4>(bytes, chunk + 4)) {
                if kind == *b"IEND" {
                    return false;
                }
                let Some(next) = chunk.checked_add(len as usize).and_then(|end| end.checked_add(12)) else { break };
                chunk = next;
            }
            true
        }
        Some(Format::Webp) => u32_le(bytes, 4).is_none_or(|len| (bytes.len() as u64) < 8 + u64::from(len)),
        _ => false,
    }
}

/// Gives a JPEG that does not end with its end marker one, as it may be cut off: of a large one the WebView draws nothing at all
/// without it, and tells nobody. With it the page draws the part that is there. One that ended before stays as it is seen.
pub fn end_jpeg(bytes: &mut Vec<u8>) {
    const END: [u8; 2] = [0xff, 0xd9];
    if Format::of(bytes) == Some(Format::Jpeg) && !bytes.ends_with(&END) {
        bytes.extend(END);
    }
}

fn at<const N: usize>(bytes: &[u8], from: usize) -> Option<[u8; N]> {
    bytes.get(from..from.checked_add(N)?)?.try_into().ok()
}

fn u16_be(bytes: &[u8], from: usize) -> Option<u32> {
    at(bytes, from).map(|b| u32::from(u16::from_be_bytes(b)))
}

fn u16_le(bytes: &[u8], from: usize) -> Option<u32> {
    at(bytes, from).map(|b| u32::from(u16::from_le_bytes(b)))
}

fn u24_le(bytes: &[u8], from: usize) -> Option<u32> {
    at::<3>(bytes, from).map(|[a, b, c]| u32::from_le_bytes([a, b, c, 0]))
}

fn u32_be(bytes: &[u8], from: usize) -> Option<u32> {
    at(bytes, from).map(u32::from_be_bytes)
}

fn u32_le(bytes: &[u8], from: usize) -> Option<u32> {
    at(bytes, from).map(u32::from_le_bytes)
}

fn png(bytes: &[u8]) -> Option<(u32, u32, u32)> {
    if at(bytes, 12)? != *b"IHDR" {
        return None;
    }
    let (width, height) = (u32_be(bytes, 16)?, u32_be(bytes, 20)?);
    // An animated one tells its count, and has a control chunk for every frame.
    let (mut told, mut found) = (0, 0u32);
    let mut chunk = 8usize;
    while let (Some(len), Some(kind)) = (u32_be(bytes, chunk), at::<4>(bytes, chunk + 4)) {
        match &kind {
            b"acTL" => told = u32_be(bytes, chunk + 8).unwrap_or(0),
            b"fcTL" => found += 1,
            b"IEND" => break,
            _ => {}
        }
        if found >= FRAMES_COUNTED {
            break;
        }
        // Length, kind and checksum around the data.
        let Some(next) = chunk.checked_add(len as usize).and_then(|end| end.checked_add(12)) else { break };
        chunk = next;
    }
    Some((width, height, if told == 0 { 1 } else { told.max(found) }))
}

fn jpeg(bytes: &[u8]) -> Option<(u32, u32)> {
    let mut size = None;
    let mut turned = None;
    let mut pos = 2usize;
    while let Some(&[0xff, marker]) = bytes.get(pos..pos + 2).and_then(|b| b.first_chunk::<2>()) {
        pos += 1;
        // Any number of 0xff may stand before a marker, and some markers stand alone.
        if marker == 0xff {
            continue;
        }
        pos += 1;
        if matches!(marker, 0x01 | 0xd0..=0xd8) {
            continue;
        }
        // The picture itself begins, or the file ends.
        if matches!(marker, 0xd9 | 0xda) {
            break;
        }
        let Some(len) = u16_be(bytes, pos).map(|l| l as usize).filter(|l| *l >= 2) else { break };
        match marker {
            0xc0..=0xcf if !matches!(marker, 0xc4 | 0xc8 | 0xcc) && size.is_none() => {
                size = Some((u16_be(bytes, pos + 5)?, u16_be(bytes, pos + 3)?));
            }
            0xe1 => {
                let data = bytes.get(pos + 2..pos + len).unwrap_or_default();
                // The first one counts, and nobody searches the thousands a hostile file can have.
                if let (None, Some(tiff)) = (turned, data.strip_prefix(b"Exif\0\0")) {
                    turned = Some(orientation(tiff).is_some_and(|o| (5..=8).contains(&o)));
                }
            }
            _ => {}
        }
        pos += len;
    }
    size.map(|(width, height)| if turned == Some(true) { (height, width) } else { (width, height) })
}

/// The orientation tag of an EXIF block.
fn orientation(tiff: &[u8]) -> Option<u32> {
    let is_little = match tiff.get(..4)? {
        b"II*\0" => true,
        b"MM\0*" => false,
        _ => return None,
    };
    let short = |from| if is_little { u16_le(tiff, from) } else { u16_be(tiff, from) };
    let first = if is_little { u32_le(tiff, 4) } else { u32_be(tiff, 4) }? as usize;
    let entries = short(first)? as usize;
    // It may say it has more than there are.
    let tags = (0..entries).map(|i| first + 2 + i * 12).map_while(|entry| Some((entry, short(entry)?)));
    tags.into_iter().find(|(_, tag)| *tag == 0x0112).and_then(|(entry, _)| short(entry + 8))
}

fn gif(bytes: &[u8]) -> Option<(u32, u32, u32)> {
    let table = |flags: u8| if flags & 0x80 != 0 { 3usize << ((flags & 7) + 1) } else { 0 };
    let (mut width, mut height) = (u16_le(bytes, 6)?, u16_le(bytes, 8)?);
    let mut pos = 13 + table(*bytes.get(10)?);
    let mut frames = 0;
    while let Some(block) = bytes.get(pos) {
        match block {
            0x2c => {
                let Some(flags) = bytes.get(pos + 9) else { break };
                if frames == 0 {
                    // A first frame larger than the screen makes the picture larger.
                    width = width.max(u16_le(bytes, pos + 1)? + u16_le(bytes, pos + 5)?);
                    height = height.max(u16_le(bytes, pos + 3)? + u16_le(bytes, pos + 7)?);
                }
                frames += 1;
                if frames >= FRAMES_COUNTED {
                    break;
                }
                // The descriptor, its colours and the code size.
                pos += 10 + table(*flags) + 1;
            }
            0x21 => pos += 2,
            _ => break,
        }
        while let Some(&len) = bytes.get(pos) {
            pos += 1 + len as usize;
            if len == 0 {
                break;
            }
        }
    }
    (frames > 0).then_some((width, height, frames))
}

fn webp(bytes: &[u8]) -> Option<(u32, u32, u32)> {
    const DATA: usize = 20;
    match &at::<4>(bytes, 12)? {
        b"VP8 " => {
            (at(bytes, DATA + 3)? == [0x9d, 0x01, 0x2a]).then_some(())?;
            Some((u16_le(bytes, DATA + 6)? & 0x3fff, u16_le(bytes, DATA + 8)? & 0x3fff, 1))
        }
        b"VP8L" => {
            (*bytes.get(DATA)? == 0x2f).then_some(())?;
            let bits = u32_le(bytes, DATA + 1)?;
            Some(((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1, 1))
        }
        b"VP8X" => {
            let (width, height) = (u24_le(bytes, DATA + 4)? + 1, u24_le(bytes, DATA + 7)? + 1);
            let is_animated = *bytes.get(DATA)? & 0x02 != 0;
            Some((width, height, if is_animated { webp_frames(bytes) } else { 1 }))
        }
        _ => None,
    }
}

fn webp_frames(bytes: &[u8]) -> u32 {
    let (mut frames, mut chunk) = (0, 12usize);
    while let (Some(kind), Some(len)) = (at::<4>(bytes, chunk), u32_le(bytes, chunk + 4)) {
        frames += u32::from(&kind == b"ANMF");
        if frames >= FRAMES_COUNTED {
            break;
        }
        // Data of an odd length is padded.
        let Some(next) = chunk.checked_add(8 + len as usize + (len as usize & 1)) else { break };
        chunk = next;
    }
    frames
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// The header of a PNG with `depth` bits and `extra` chunks before its (empty) data.
    pub(crate) fn png_of(width: u32, height: u32, depth: u8, extra: &[(&[u8; 4], Vec<u8>)]) -> Vec<u8> {
        let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
        let mut chunk = |kind: &[u8; 4], data: &[u8]| {
            out.extend(u32::try_from(data.len()).unwrap().to_be_bytes());
            out.extend(kind);
            out.extend(data);
            out.extend([0; 4]);
        };
        let mut header = Vec::new();
        header.extend(width.to_be_bytes());
        header.extend(height.to_be_bytes());
        header.extend([depth, 0, 0, 0, 0]);
        chunk(b"IHDR", &header);
        for (kind, data) in extra {
            chunk(kind, data);
        }
        chunk(b"IDAT", &[]);
        chunk(b"IEND", &[]);
        out
    }

    pub(crate) fn gif_of(width: u16, height: u16, frames: usize) -> Vec<u8> {
        let mut out = b"GIF89a".to_vec();
        out.extend(width.to_le_bytes());
        out.extend(height.to_le_bytes());
        // Two colours for all.
        out.extend([0x80, 0, 0]);
        out.extend([0; 6]);
        for _ in 0..frames {
            out.extend([0x21, 0xf9, 4, 0, 0, 0, 0, 0]);
            out.extend([0x2c, 0, 0, 0, 0]);
            out.extend(width.to_le_bytes());
            out.extend(height.to_le_bytes());
            out.extend([0, 2, 2, 0x4c, 0x01, 0]);
        }
        out.push(0x3b);
        out
    }

    pub(crate) fn jpeg_of(width: u16, height: u16, orientation: Option<(u8, bool)>) -> Vec<u8> {
        let mut out = vec![0xff, 0xd8];
        if let Some((orientation, is_little)) = orientation {
            let mut exif = b"Exif\0\0".to_vec();
            if is_little {
                exif.extend(b"II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0");
                exif.extend([orientation, 0, 0, 0]);
            } else {
                exif.extend(b"MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01");
                exif.extend([0, orientation, 0, 0]);
            }
            out.extend([0xff, 0xe1]);
            out.extend(u16::try_from(exif.len() + 2).unwrap().to_be_bytes());
            out.extend(exif);
        }
        // A table before the frame, with a fill byte.
        out.extend([0xff, 0xff, 0xc4, 0, 3, 0]);
        out.extend([0xff, 0xc2, 0, 11, 8]);
        out.extend(height.to_be_bytes());
        out.extend(width.to_be_bytes());
        out.extend([1, 1, 0x11, 0]);
        out.extend([0xff, 0xda, 0, 2, 0xff, 0xd9]);
        out
    }

    fn webp_of(chunks: &[(&[u8; 4], Vec<u8>)]) -> Vec<u8> {
        let mut out = b"RIFF\0\0\0\0WEBP".to_vec();
        for (kind, data) in chunks {
            out.extend(*kind);
            out.extend(u32::try_from(data.len()).unwrap().to_le_bytes());
            out.extend(data);
            out.extend(vec![0; data.len() & 1]);
        }
        out
    }

    fn size(bytes: &[u8]) -> Option<(u32, u32, u32)> {
        read(bytes).map(|p| (p.width, p.height, p.frames))
    }

    #[test]
    fn the_four_formats_tell_their_size() {
        assert_eq!(size(&png_of(640, 480, 8, &[])), Some((640, 480, 1)));
        assert_eq!(size(&png_of(7000, 7000, 1, &[])), Some((7000, 7000, 1)));
        assert_eq!(size(&gif_of(30, 20, 1)), Some((30, 20, 1)));
        assert_eq!(size(&jpeg_of(800, 600, None)), Some((800, 600, 1)));
        let lossy = [&[0, 0, 0, 0x9d, 0x01, 0x2a][..], &[0x40, 0x01, 0xf0, 0x40]].concat();
        assert_eq!(size(&webp_of(&[(b"VP8 ", lossy)])), Some((320, 240, 1)));
        let lossless = [&[0x2f][..], &(319u32 | 239 << 14).to_le_bytes()].concat();
        assert_eq!(size(&webp_of(&[(b"VP8L", lossless)])), Some((320, 240, 1)));
        let extended = vec![0, 0, 0, 0, 0x3f, 0x01, 0, 0xef, 0, 0];
        assert_eq!(size(&webp_of(&[(b"VP8X", extended)])), Some((320, 240, 1)));
    }

    #[test]
    fn a_turned_photo_has_its_sides_swapped() {
        for (orientation, is_little) in [(6, true), (6, false), (8, true)] {
            assert_eq!(size(&jpeg_of(800, 600, Some((orientation, is_little)))), Some((600, 800, 1)), "{orientation}");
        }
        assert_eq!(size(&jpeg_of(800, 600, Some((3, true)))), Some((800, 600, 1)));
    }

    /// Each claims 65535 entries, and searching them for every one would take minutes.
    #[test]
    fn a_photo_with_thousands_of_exif_blocks_is_read_at_once() {
        let mut segment = vec![0xff, 0xe1, 0, 18];
        segment.extend(b"Exif\0\0II*\0\x08\0\0\0\xff\xff");
        assert_eq!(segment.len(), 20);
        let photo = |turned| [&[0xff, 0xd8], &segment.repeat(50_000)[..], &jpeg_of(800, 600, turned)[2..]].concat();
        let start = std::time::Instant::now();
        assert_eq!(size(&photo(None)), Some((800, 600, 1)));
        // Only the first block counts.
        assert_eq!(size(&photo(Some((6, true)))), Some((800, 600, 1)));
        assert!(start.elapsed().as_secs() < 5, "{:?}", start.elapsed());
    }

    #[test]
    fn frames_are_counted_up_to_a_limit() {
        assert_eq!(size(&gif_of(30, 20, 12)), Some((30, 20, 12)));
        assert_eq!(size(&gif_of(30, 20, 5000)), Some((30, 20, FRAMES_COUNTED)));
        let told = |n: u32| (b"acTL", [n.to_be_bytes(), [0; 4]].concat());
        assert_eq!(size(&png_of(30, 20, 8, &[told(7)])), Some((30, 20, 7)));
        // One that tells fewer than it has.
        assert_eq!(size(&png_of(30, 20, 8, &[told(1), (b"fcTL", vec![0; 26]), (b"fcTL", vec![0; 26])])), Some((30, 20, 2)));
        let canvas = vec![2, 0, 0, 0, 29, 0, 0, 19, 0, 0];
        let frame = || (b"ANMF", vec![0; 17]);
        assert_eq!(size(&webp_of(&[(b"VP8X", canvas), frame(), frame(), frame()])), Some((30, 20, 3)));
    }

    #[test]
    fn a_picture_that_is_still_being_written_is_cut_off() {
        let png = png_of(640, 480, 8, &[(b"tEXt", vec![0; 40])]);
        let mut webp = webp_of(&[(b"VP8L", vec![0x2f, 0, 0, 0, 0])]);
        let len = u32::try_from(webp.len() - 8).unwrap();
        webp[4..8].copy_from_slice(&len.to_le_bytes());
        for whole in [&png, &webp] {
            assert!(!is_cut_off(whole));
            assert!(!is_cut_off(&[whole, &b"more"[..]].concat()));
            // From where its format is known; the checksum of the last chunk of a PNG is empty anyway.
            for end in MAGIC_BYTES..whole.len() - 4 {
                assert!(is_cut_off(&whole[..end]), "{end} of {}", whole.len());
            }
        }
        // A length that leads nowhere.
        let mut endless = png.clone();
        endless[8..12].copy_from_slice(&[0xff; 4]);
        assert!(is_cut_off(&endless));
        assert!(!is_cut_off(&jpeg_of(8, 6, None)[..20]) && !is_cut_off(&gif_of(8, 6, 1)[..20]));
    }

    #[test]
    fn what_has_no_size_is_no_picture() {
        assert_eq!(size(b"MZ\x90\0"), None);
        assert_eq!(size(b"<svg xmlns='http://www.w3.org/2000/svg'/>"), None);
        assert_eq!(size(&png_of(0, 20, 8, &[])), None);
        assert_eq!(size(&gif_of(30, 20, 0)), None);
        assert_eq!(size(&jpeg_of(800, 0, None)), None);
        // Cut anywhere, and with every byte changed: never a panic.
        for whole in [png_of(30, 20, 8, &[(b"acTL", vec![0; 8])]), gif_of(30, 20, 2), jpeg_of(30, 20, Some((6, true)))] {
            for end in 0..whole.len() {
                let _ = read(&whole[..end]);
                let mut changed = whole.clone();
                changed[end] = 0xff;
                let _ = read(&changed);
            }
        }
    }
}
