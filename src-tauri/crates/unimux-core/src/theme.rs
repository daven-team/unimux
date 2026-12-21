//! The window background shared by the native window, the update window and the `--surface-chrome` token of the renderer,
//! so the window never flashes another colour before the WebView paints.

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

    #[test]
    fn window_bg_matches_tokens_css() {
        let css =
            std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../src/renderer/src/theme/tokens.css")).unwrap();
        let value = css.split(';').find_map(|d| d.trim().strip_prefix("--surface-chrome:")).expect("--surface-chrome").trim();
        assert_eq!(value, WINDOW_BG);
        let hex = u32::from_str_radix(&WINDOW_BG[1..], 16).unwrap();
        assert_eq!(WINDOW_BG_RGBA, ((hex >> 16) as u8, (hex >> 8) as u8, hex as u8, 0xff));
    }
}
