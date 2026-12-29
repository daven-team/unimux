// The colours of a theme for what no style reaches: xterm, the caption canvas, the marks of the find in a terminal. The one place
// where code asks for them; the values are those of the tokens (--surface-card, --surface-chrome, --find-match, --find-current,
// --text-on-find, --text-primary in light).
import type { ThemeName } from '../../../shared/appearance';

export interface CaptionLook {
  background: string;
  /** The glyphs at rest, `#rrggbb`. */
  symbol: string;
  /** What a button under the pointer is shaded with, laid over the background: white on dark, black on light. */
  shade: readonly [number, number, number];
}

export interface ThemeColors {
  /** The ground of a cell: a terminal draws on the card itself. */
  cardBg: string;
  windowBg: string;
  /** Plain text and the cursor in a terminal of the app. */
  terminalText: string;
  caption: CaptionLook;
  /** Opaque: xterm takes no alpha. */
  find: { match: string; current: string; currentText: string };
}

const COLORS: Readonly<Record<ThemeName, ThemeColors>> = {
  dark: {
    cardBg: '#1c1c1c',
    windowBg: '#121212',
    // That of Campbell, as terminals always had it.
    terminalText: '#cccccc',
    // The glyph grey of 1.1.4.
    caption: { background: '#121212', symbol: '#8a8a8a', shade: [255, 255, 255] },
    find: { match: '#4d4733', current: '#f5d36b', currentText: '#171717' },
  },
  light: {
    cardBg: '#ffffff',
    windowBg: '#f7f7f7',
    terminalText: '#1a1a1a',
    caption: { background: '#f7f7f7', symbol: '#5c5c5c', shade: [0, 0, 0] },
    find: { match: '#fbe7a1', current: '#f0a92e', currentText: '#171717' },
  },
};

/** The same object for the same theme, always. */
export function themeColors(theme: ThemeName): ThemeColors {
  return COLORS[theme];
}
