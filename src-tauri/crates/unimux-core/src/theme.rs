//! The window background shared by the native window, the update window and the `--color-bg` token of the renderer, so the
//! window never flashes another colour before the WebView paints.

/// The window background as CSS hex.
pub const WINDOW_BG: &str = "#131416";

/// `WINDOW_BG` as RGBA for the native window.
pub const WINDOW_BG_RGBA: (u8, u8, u8, u8) = (0x13, 0x14, 0x16, 0xff);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rgba_matches_hex() {
        let (r, g, b, a) = WINDOW_BG_RGBA;
        assert_eq!(format!("#{r:02x}{g:02x}{b:02x}"), WINDOW_BG);
        assert_eq!(a, 0xff);
    }
}
