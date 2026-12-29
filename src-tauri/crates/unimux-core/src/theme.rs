//! The background of the native windows, one per theme: the `--surface-chrome` token of the renderer, so a window never flashes
//! another colour before its page paints or while it is resized.

/// RGBA.
pub type Rgba = (u8, u8, u8, u8);

/// A window in the dark theme.
pub const WINDOW_BG_DARK: Rgba = (0x0e, 0x0e, 0x0e, 0xff);
/// A window in the light theme.
pub const WINDOW_BG_LIGHT: Rgba = (0xf5, 0xf5, 0xf5, 0xff);

#[cfg(test)]
mod tests {
    use super::*;

    /// tokens.css has the dark colours in its `:root` and the light ones in the block for `prefers-color-scheme: light`.
    #[test]
    fn the_windows_have_the_chrome_colour_of_their_theme() {
        let css =
            std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../src/renderer/src/theme/tokens.css")).unwrap();
        let (dark, light) = css.split_once("(prefers-color-scheme: light)").expect("the light block");
        for (block, (r, g, b, a)) in [(dark, WINDOW_BG_DARK), (light, WINDOW_BG_LIGHT)] {
            let (_, rest) = block.split_once("--surface-chrome:").expect("--surface-chrome");
            assert_eq!(rest.split(';').next().unwrap().trim(), format!("#{r:02x}{g:02x}{b:02x}"));
            assert_eq!(a, 0xff);
        }
    }
}
