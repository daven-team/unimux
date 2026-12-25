//! A picture of one window, also of a covered one, small enough to be cheap: never of the whole screen. Password fields are
//! painted over before anything leaves this process.

use base64::Engine;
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

use super::{Hwnd, Rect, program, wide};
use crate::model::{ControlError, MAX_PICTURE, Picture, PictureProblem};

const QUALITY: f32 = 0.8;
/// What stands in place of a password field.
const COVER: [u8; 4] = [0x80, 0x80, 0x80, 0xff];
/// Pixels painted around it too: the line of a field may lie outside of what it says.
const AROUND: i32 = 4;

/// The pixels of a window (BGRA, top first) and where they are on the screen.
pub struct Shot {
    pixels: Vec<u8>,
    width: i32,
    height: i32,
    /// The place of the pixels on the screen.
    pub place: Rect,
    /// The program draws in another scale than the screen: places on the screen do not fit the pixels.
    pub is_scaled: bool,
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
        Some(inner) if !shot.is_scaled => shot.part(inner),
        _ => shot,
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
        let is_scaled = GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut x, &mut y).is_ok() && own != 0 && own != x;
        let (mut width, mut height) = (place.width(), place.height());
        if is_scaled {
            let scaled = |size: i32| (i64::from(size) * i64::from(own) / i64::from(x)).max(1) as i32;
            (width, height) = (scaled(width), scaled(height));
        }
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
            pixels.map(|pixels| Shot { pixels, width, height, place, is_scaled })
        });
        let _ = DeleteDC(dc);
        ReleaseDC(None, screen);
        shot
    }
}

impl Shot {
    /// One colour all over: the program gave nothing.
    fn is_blank(&self) -> bool {
        let mut pixels = self.pixels.as_chunks::<4>().0.iter().map(|p| [p[0], p[1], p[2]]);
        let Some(first) = pixels.next() else { return true };
        pixels.all(|pixel| pixel == first)
    }

    /// The part at `place` on the screen.
    fn part(self, place: Rect) -> Self {
        let place = place.within(self.place);
        if place.is_empty() || self.is_scaled {
            return self;
        }
        let row = self.width as usize * 4;
        let (left, top) = ((place.left - self.place.left) as usize * 4, (place.top - self.place.top) as usize);
        let wide = place.width() as usize * 4;
        let mut pixels = Vec::with_capacity(wide * place.height() as usize);
        for y in 0..place.height() as usize {
            let start = (top + y) * row + left;
            pixels.extend_from_slice(&self.pixels[start..start + wide]);
        }
        Self { pixels, width: place.width(), height: place.height(), place, is_scaled: false }
    }

    /// The part at `place`, which has to touch the window.
    pub fn cut(self, place: Rect) -> Result<Self, ControlError> {
        if self.is_scaled || place.within(self.place).is_empty() {
            Err(no(PictureProblem::Outside))
        } else {
            Ok(self.part(place))
        }
    }

    /// Paints over the places nobody may see.
    pub fn cover(&mut self, places: &[Rect]) -> Result<(), ControlError> {
        if self.is_scaled && !places.is_empty() {
            return Err(no(PictureProblem::Passwords));
        }
        for place in places {
            let place = place.grown(AROUND).within(self.place).moved(-self.place.left, -self.place.top);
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
        Shot { pixels, width, height, place, is_scaled: false }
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
        // One that reaches out of the window is painted as far as it is inside.
        shot.cover(&[Rect { left: 0, top: 0, right: 500, bottom: 51 }]).unwrap();
        assert_eq!(&shot.pixels[..4], COVER);
    }

    #[test]
    fn a_window_in_another_scale_gives_no_picture_of_a_password() {
        let mut shot = Shot { is_scaled: true, ..shot(40, 30) };
        assert_eq!(shot.cover(&[]), Ok(()));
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
    fn one_colour_is_no_picture() {
        assert!(!shot(4, 4).is_blank());
        assert!(Shot { pixels: vec![7; 64], ..shot(4, 4) }.is_blank());
    }
}
