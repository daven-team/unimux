//! A picture of one window, also of a covered one, small enough to be cheap: never of the whole screen. Password fields are
//! painted over before anything leaves this process.

use base64::Engine;
use sha2::{Digest, Sha256};
use windows::Win32::Graphics::Dwm::{DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute};
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, CreateCompatibleDC, CreateDIBSection, DIB_RGB_COLORS, DeleteDC, DeleteObject, GdiFlush,
    GetDC, MONITOR_DEFAULTTONEAREST, MonitorFromWindow, ReleaseDC, SelectObject,
};
use windows::Win32::Graphics::Imaging::{
    CLSID_WICImagingFactory, GUID_ContainerFormatJpeg, GUID_WICPixelFormat24bppBGR, GUID_WICPixelFormat32bppBGR,
    IWICBitmapFrameEncode, IWICImagingFactory, WICBitmapDitherTypeNone, WICBitmapEncoderNoCache, WICBitmapInterpolationModeFant,
    WICBitmapPaletteTypeCustom,
};
use windows::Win32::Storage::Xps::{PRINT_WINDOW_FLAGS, PrintWindow};
use windows::Win32::System::Com::StructuredStorage::{IPropertyBag2, PROPBAG2};
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, STREAM_SEEK_SET};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, GetDpiForWindow, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::Shell::SHCreateMemStream;
use windows::core::{Interface, PWSTR, Result as ComResult};

use super::asked::hex;
use super::{Hwnd, Rect, program, wide};
use crate::model::{ControlError, MAX_PICTURE, Picture, PictureProblem};

const QUALITY: f32 = 0.8;
/// What stands in place of a password field.
const COVER: [u8; 4] = [0x80, 0x80, 0x80, 0xff];
/// The least of a window around an element the user judges, and the line drawn around the element.
const SHOWN: (i32, i32) = (640, 400);
const LINE: i32 = 3;
/// Pixels painted around it too: the line of a field may lie outside of what it says.
const AROUND: i32 = 4;

/// The pixels of a window (BGRA, top first) and where they are on the screen.
pub struct Shot {
    pixels: Vec<u8>,
    width: i32,
    height: i32,
    /// The place of the pixels on the screen.
    pub place: Rect,
    /// The program draws in another scale than the screen: its own and the one of the screen, as Windows counts them. A place on
    /// the screen is another one in the pixels then.
    scale: Option<(u32, u32)>,
    /// The places on the screen that are painted over.
    covered: Vec<Rect>,
}

fn no(why: PictureProblem) -> ControlError {
    ControlError::NoPicture { why }
}

/// Takes the window as its program draws it.
pub fn take(window: Hwnd) -> Result<Shot, ControlError> {
    let place = program::rect_of(window).filter(|rect| !rect.is_empty()).ok_or(ControlError::NoWindow)?;
    // 2: what the graphics card draws too. Some windows answer that with nothing and the plain way with everything.
    let shot = [2, 0].into_iter().filter_map(|flags| print(window, place, flags)).find(|shot| !shot.is_blank());
    let shot = shot.ok_or(no(PictureProblem::Blank))?;
    // The frame Windows draws around a window is empty in the picture.
    Ok(match frame_of(window) {
        Some(inner) => shot.part(inner),
        None => shot,
    })
}

/// Where the window seems to be: without its invisible edges.
pub fn frame_of(window: Hwnd) -> Option<Rect> {
    let mut rect = windows::Win32::Foundation::RECT::default();
    let size = size_of_val(&rect) as u32;
    // SAFETY: the attribute is a RECT.
    unsafe { DwmGetWindowAttribute(window.raw(), DWMWA_EXTENDED_FRAME_BOUNDS, (&raw mut rect).cast(), size) }.ok()?;
    Some(Rect::from(rect)).filter(|rect| !rect.is_empty())
}

fn print(window: Hwnd, place: Rect, flags: u32) -> Option<Shot> {
    // SAFETY: GDI calls on a memory DC and a bitmap of our own, released on every way out.
    unsafe {
        let (own, mut x, mut y) = (GetDpiForWindow(window.raw()), 0, 0);
        let monitor = MonitorFromWindow(window.raw(), MONITOR_DEFAULTTONEAREST);
        let is_scaled = GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut x, &mut y).is_ok() && own != 0 && x != 0 && own != x;
        let scale = is_scaled.then_some((own, x));
        let (width, height) = (scaled(place.width(), scale, false).max(1), scaled(place.height(), scale, false).max(1));
        let screen = GetDC(None);
        let dc = CreateCompatibleDC(Some(screen));
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits = std::ptr::null_mut();
        let bitmap = CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut bits, None, 0);
        let shot = bitmap.ok().and_then(|bitmap| {
            let old = SelectObject(dc, bitmap.into());
            let is_done = PrintWindow(window.raw(), dc, PRINT_WINDOW_FLAGS(flags)).as_bool();
            let _ = GdiFlush();
            let pixels =
                is_done.then(|| std::slice::from_raw_parts(bits.cast::<u8>(), width as usize * height as usize * 4).to_vec());
            SelectObject(dc, old);
            let _ = DeleteObject(bitmap.into());
            pixels.map(|pixels| Shot { pixels, width, height, place, scale, covered: Vec::new() })
        });
        let _ = DeleteDC(dc);
        ReleaseDC(None, screen);
        shot
    }
}

/// A length on the screen in the pixels of a program of another scale, down or up to a whole one.
fn scaled(length: i32, scale: Option<(u32, u32)>, is_up: bool) -> i32 {
    let Some((own, screen)) = scale else { return length };
    let (length, screen) = (i64::from(length) * i64::from(own), i64::from(screen));
    (length.div_euclid(screen) + i64::from(is_up && length.rem_euclid(screen) != 0)) as i32
}

impl Shot {
    /// Whether something in it is painted over.
    pub fn is_covered(&self) -> bool {
        self.covered.iter().any(|place| !place.grown(AROUND).within(self.place).is_empty())
    }

    /// The program draws in another scale than the screen.
    pub fn is_scaled(&self) -> bool {
        self.scale.is_some()
    }

    /// The pixels of a place on the screen: every one it touches, as far as there are some.
    fn pixels_of(&self, place: Rect) -> Rect {
        let place = place.moved(-self.place.left, -self.place.top);
        let (down, up) = (|at| scaled(at, self.scale, false), |at| scaled(at, self.scale, true));
        Rect { left: down(place.left), top: down(place.top), right: up(place.right), bottom: up(place.bottom) }.within(self.all())
    }

    fn all(&self) -> Rect {
        Rect { left: 0, top: 0, right: self.width, bottom: self.height }
    }

    /// One colour all over: the program gave nothing.
    fn is_blank(&self) -> bool {
        let mut pixels = self.pixels.as_chunks::<4>().0.iter().map(|p| [p[0], p[1], p[2]]);
        let Some(first) = pixels.next() else { return true };
        pixels.all(|pixel| pixel == first)
    }

    /// The part at `place` on the screen.
    fn part(self, place: Rect) -> Self {
        let place = place.within(self.place);
        let part = self.pixels_of(place);
        if place.is_empty() || part.is_empty() {
            return self;
        }
        let row = self.width as usize * 4;
        let (left, top, wide) = (part.left as usize * 4, part.top as usize, part.width() as usize * 4);
        let mut pixels = Vec::with_capacity(wide * part.height() as usize);
        for y in 0..part.height() as usize {
            let start = (top + y) * row + left;
            pixels.extend_from_slice(&self.pixels[start..start + wide]);
        }
        Self { pixels, width: part.width(), height: part.height(), place, ..self }
    }

    /// The part at `place`, which has to touch the window.
    pub fn cut(self, place: Rect) -> Result<Self, ControlError> {
        if place.within(self.place).is_empty() { Err(no(PictureProblem::Outside)) } else { Ok(self.part(place)) }
    }

    /// The part with the element at `place` in it, as the user is shown it: a small window whole.
    pub fn around(self, place: Rect) -> Result<Self, ControlError> {
        let whole = self.place;
        let place = place.within(whole);
        if place.is_empty() {
            return Err(no(PictureProblem::Outside));
        }
        // As wide as it has to be, in the middle where there is room.
        let span = |from: i32, to: i32, least: i32, first: i32, last: i32| {
            let size = (to - from + 2 * LINE + 48).max(least).min(last - first);
            let start = (from + (to - from - size) / 2).clamp(first, last - size);
            (start, start + size)
        };
        let (left, right) = span(place.left, place.right, SHOWN.0, whole.left, whole.right);
        let (top, bottom) = span(place.top, place.bottom, SHOWN.1, whole.top, whole.bottom);
        Ok(self.part(Rect { left, top, right, bottom }))
    }

    /// The pixels as one number.
    pub fn hash(&self) -> String {
        let mut hash = Sha256::new();
        hash.update(self.width.to_le_bytes());
        // The fourth byte of a pixel is nothing anybody sees.
        self.pixels.as_chunks::<4>().0.iter().for_each(|pixel| hash.update(&pixel[..3]));
        hex(hash)
    }

    /// Draws a line around the element at `place`, in the colour of the agent (0xRRGGBB) with a light edge. It is whole also
    /// around an element that fills the picture: the words beside the picture speak of it.
    pub fn mark(&mut self, place: Rect, color: u32) -> Result<(), ControlError> {
        let place = self.pixels_of(place).within(self.all().grown(-(LINE + 1)));
        if place.is_empty() {
            return Err(no(PictureProblem::Outside));
        }
        let [_, red, green, blue] = color.to_be_bytes();
        for (by, color) in [(LINE + 1, [0xff, 0xff, 0xff, 0xff]), (LINE, [blue, green, red, 0xff])] {
            let outer = place.grown(by);
            let inner = place.grown(by - if by == LINE { LINE - 1 } else { 1 });
            for y in outer.top..outer.bottom {
                for x in outer.left..outer.right {
                    let is_in = (inner.left..inner.right).contains(&x) && (inner.top..inner.bottom).contains(&y);
                    if !is_in {
                        let at = (y as usize * self.width as usize + x as usize) * 4;
                        self.pixels[at..at + 4].copy_from_slice(&color);
                    }
                }
            }
        }
        Ok(())
    }

    /// Paints over the places nobody may see.
    pub fn cover(&mut self, places: &[Rect]) -> Result<(), ControlError> {
        // Nobody has to trust the sums of Windows with a password.
        if self.is_scaled() && !places.is_empty() {
            return Err(no(PictureProblem::Passwords));
        }
        self.covered.extend(places);
        for place in places {
            let place = self.pixels_of(place.grown(AROUND));
            for y in place.top..place.bottom {
                for x in place.left..place.right {
                    let at = (y as usize * self.width as usize + x as usize) * 4;
                    self.pixels[at..at + 4].copy_from_slice(&COVER);
                }
            }
        }
        Ok(())
    }

    /// The size of the picture the agent gets.
    pub fn small(&self) -> (u32, u32) {
        smaller(self.width as u32, self.height as u32)
    }

    pub fn jpeg(&self) -> Result<Picture, ControlError> {
        let (width, height) = self.small();
        let bytes = self.encode(width, height).map_err(|_| no(PictureProblem::Blank))?;
        let data = base64::engine::general_purpose::STANDARD.encode(bytes);
        Ok(Picture { data, mime_type: "image/jpeg".into(), width, height })
    }

    fn encode(&self, width: u32, height: u32) -> ComResult<Vec<u8>> {
        // SAFETY: COM runs on this thread; the pixels live until the encoder is done with them.
        unsafe {
            let wic: IWICImagingFactory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
            let stride = self.width as u32 * 4;
            let bitmap = wic.CreateBitmapFromMemory(
                self.width as u32,
                self.height as u32,
                &GUID_WICPixelFormat32bppBGR,
                stride,
                &self.pixels,
            )?;
            let small = wic.CreateBitmapScaler()?;
            small.Initialize(&bitmap, width, height, WICBitmapInterpolationModeFant)?;
            let plain = wic.CreateFormatConverter()?;
            let to = &GUID_WICPixelFormat24bppBGR;
            plain.Initialize(&small, to, WICBitmapDitherTypeNone, None, 0.0, WICBitmapPaletteTypeCustom)?;

            let stream = SHCreateMemStream(None).ok_or_else(windows::core::Error::from_thread)?;
            let encoder = wic.CreateEncoder(&GUID_ContainerFormatJpeg, std::ptr::null())?;
            encoder.Initialize(&stream, WICBitmapEncoderNoCache)?;
            let (mut frame, mut options): (Option<IWICBitmapFrameEncode>, Option<IPropertyBag2>) = (None, None);
            encoder.CreateNewFrame(&mut frame, &mut options)?;
            let frame = frame.ok_or_else(windows::core::Error::from_thread)?;
            if let Some(options) = &options {
                let mut name = wide("ImageQuality");
                let option = PROPBAG2 { pstrName: PWSTR(name.as_mut_ptr()), ..Default::default() };
                options.Write(1, &option, &VARIANT::from(QUALITY))?;
            }
            frame.Initialize(options.as_ref())?;
            frame.SetSize(width, height)?;
            frame.SetPixelFormat(&mut GUID_WICPixelFormat24bppBGR.clone())?;
            frame.WriteSource(&plain, std::ptr::null())?;
            frame.Commit()?;
            encoder.Commit()?;

            let mut size = 0u64;
            stream.Seek(0, windows::Win32::System::Com::STREAM_SEEK_END, Some(&mut size))?;
            stream.Seek(0, STREAM_SEEK_SET, None)?;
            let mut bytes = vec![0u8; size as usize];
            let mut read = 0;
            stream
                .cast::<windows::Win32::System::Com::ISequentialStream>()?
                .Read(bytes.as_mut_ptr().cast(), bytes.len() as u32, Some(&mut read))
                .ok()?;
            bytes.truncate(read as usize);
            Ok(bytes)
        }
    }
}

/// `width` x `height` with a longer side of at most [`MAX_PICTURE`].
pub fn smaller(width: u32, height: u32) -> (u32, u32) {
    let long = width.max(height).max(1);
    if long <= MAX_PICTURE {
        return (width.max(1), height.max(1));
    }
    let small = |side: u32| ((u64::from(side) * u64::from(MAX_PICTURE) + u64::from(long) / 2) / u64::from(long)).max(1) as u32;
    (small(width), small(height))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shot(width: i32, height: i32) -> Shot {
        let pixels = (0..width * height).flat_map(|i| [i as u8, 0, 0, 255]).collect();
        let place = Rect { left: 100, top: 50, right: 100 + width, bottom: 50 + height };
        Shot { pixels, width, height, place, scale: None, covered: Vec::new() }
    }

    #[test]
    fn pictures_are_at_most_1024_wide_or_high() {
        assert_eq!(smaller(1920, 1080), (1024, 576));
        assert_eq!(smaller(500, 3000), (171, 1024));
        assert_eq!(smaller(800, 600), (800, 600));
        assert_eq!(smaller(0, 0), (1, 1));
    }

    #[test]
    fn a_password_field_is_painted_over_with_its_edge() {
        let mut shot = shot(40, 30);
        shot.cover(&[Rect { left: 110, top: 60, right: 120, bottom: 65 }]).unwrap();
        let at = |x: usize, y: usize| &shot.pixels[(y * 40 + x) * 4..][..4];
        assert_eq!(at(6, 6), COVER);
        assert_eq!(at(23, 18), COVER);
        assert_ne!(at(5, 6), COVER);
        assert_ne!(at(24, 18), COVER);
        assert!(shot.is_covered());
        // One that reaches out of the window is painted as far as it is inside.
        shot.cover(&[Rect { left: 0, top: 0, right: 500, bottom: 51 }]).unwrap();
        assert_eq!(&shot.pixels[..4], COVER);
    }

    #[test]
    fn a_window_in_another_scale_gives_no_picture_of_a_password() {
        let mut shot = Shot { scale: Some((96, 144)), ..shot(40, 30) };
        assert_eq!(shot.cover(&[]), Ok(()));
        assert!(!shot.is_covered());
        let places = [Rect { left: 110, top: 60, right: 120, bottom: 65 }];
        assert_eq!(shot.cover(&places), Err(no(PictureProblem::Passwords)));
    }

    #[test]
    fn a_part_keeps_its_place() {
        let part = shot(40, 30).cut(Rect { left: 110, top: 60, right: 115, bottom: 62 }).ok().unwrap();
        assert_eq!((part.width, part.height, part.pixels[0]), (5, 2, (10 * 40 + 10) as u8));
        assert!(shot(40, 30).cut(Rect { left: 0, top: 0, right: 10, bottom: 10 }).is_err());
    }

    #[test]
    fn the_user_sees_the_element_and_what_stands_around_it() {
        // In the middle, at the edge, larger than the least, and in a window that is small itself.
        let at = |left, top, right, bottom| Rect { left: 100 + left, top: 50 + top, right: 100 + right, bottom: 50 + bottom };
        for (size, element, seen) in [
            ((1000, 800), at(490, 390, 510, 410), at(180, 200, 820, 600)),
            ((1000, 800), at(0, 0, 20, 20), at(0, 0, 640, 400)),
            ((1000, 800), at(980, 780, 1000, 800), at(360, 400, 1000, 800)),
            ((1000, 800), at(100, 300, 900, 310), at(73, 105, 927, 505)),
            ((300, 200), at(10, 10, 20, 20), at(0, 0, 300, 200)),
            // It reaches out of the window.
            ((300, 200), at(-50, 10, 900, 20), at(0, 0, 300, 200)),
        ] {
            assert_eq!(shot(size.0, size.1).around(element).ok().unwrap().place, seen, "{element:?}");
        }
        assert!(shot(300, 200).around(at(400, 10, 420, 20)).is_err());
    }

    #[test]
    fn another_picture_has_another_number_and_the_line_leaves_the_element_alone() {
        let element = Rect { left: 110, top: 60, right: 120, bottom: 65 };
        let (one, mut other) = (shot(40, 30), shot(40, 30));
        assert_eq!(one.hash(), other.hash());
        other.pixels[3] = 0;
        assert_eq!(one.hash(), other.hash());
        other.mark(element, 0x6d8dfa).unwrap();
        assert_ne!(one.hash(), other.hash());
        let at = |x: usize, y: usize| (y * 40 + x) * 4;
        assert_eq!(other.pixels[at(8, 12)..][..3], [0xfa, 0x8d, 0x6d]);
        for (x, y) in [(10, 10), (19, 14), (5, 12), (30, 12)] {
            assert_eq!(other.pixels[at(x, y)..][..3], one.pixels[at(x, y)..][..3], "{x} {y}");
        }
    }

    #[test]
    fn a_window_in_another_scale_has_its_mark_at_the_right_place() {
        // 1500 x 900 on the screen, drawn as 1000 x 600.
        let place = Rect { left: 100, top: 50, right: 1600, bottom: 950 };
        let whole = Shot { place, scale: Some((96, 144)), ..shot(1000, 600) };
        let element = Rect { left: 700, top: 350, right: 850, bottom: 395 };
        assert_eq!(whole.pixels_of(element), Rect { left: 400, top: 200, right: 500, bottom: 230 });
        let at = |shot: &Shot, x: i32, y: i32| shot.pixels[((y * shot.width + x) * 4) as usize..][..3].to_vec();
        let mut shown = whole.around(element).ok().unwrap();
        // 640 x 400 of the screen.
        assert!((426..=428).contains(&shown.width) && (266..=268).contains(&shown.height));
        let before = shown.pixels.clone();
        shown.mark(element, 0x6d8dfa).unwrap();
        let inside = shown.pixels_of(element);
        assert!((inside.width() - 100).abs() <= 1 && (inside.height() - 30).abs() <= 1);
        let (x, y) = ((inside.left + inside.right) / 2, (inside.top + inside.bottom) / 2);
        for (x, y) in [(inside.left - 2, y), (inside.right + 1, y), (x, inside.top - 2), (x, inside.bottom + 1)] {
            assert_eq!(at(&shown, x, y), [0xfa, 0x8d, 0x6d], "{x} {y}");
        }
        let was = &before[((y * shown.width + x) * 4) as usize..][..3];
        assert_eq!(at(&shown, x, y), was, "the element itself is left alone");
    }

    #[test]
    fn what_fills_the_picture_has_a_mark_too_or_there_is_no_picture() {
        let mut shot = shot(40, 30);
        shot.mark(Rect { left: 0, top: 0, right: 900, bottom: 900 }, 0x6d8dfa).unwrap();
        let blue = |x: usize, y: usize| shot.pixels[(y * 40 + x) * 4..][..3] == [0xfa, 0x8d, 0x6d];
        assert!(blue(2, 15) && blue(37, 15) && blue(20, 2) && blue(20, 27) && !blue(20, 15));
        let outside = Rect { left: 400, top: 60, right: 420, bottom: 65 };
        assert_eq!(shot.mark(outside, 0), Err(no(PictureProblem::Outside)));
    }

    #[test]
    fn one_colour_is_no_picture() {
        assert!(!shot(4, 4).is_blank());
        assert!(Shot { pixels: vec![7; 64], ..shot(4, 4) }.is_blank());
    }
}
