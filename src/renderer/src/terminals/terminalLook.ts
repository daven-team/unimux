// How the app's own terminals look in each theme, on the ground of the cell they lie in. An SSH cell with a chosen theme has its own look
// (sshCellTheme.ts).
import type { ITheme } from '@xterm/xterm';
import type { ThemeName } from '../../../shared/appearance';
import { DEFAULT_SSH_THEME, sshThemeById, type SshThemeId } from '../../../shared/sshThemes';
import { themeColors } from '../theme/themeColors';

export interface TerminalLook {
  colors: ITheme;
  /** xterm's `minimumContrastRatio`: 1 = text keeps the colour a program gave it. */
  contrast: number;
  /** Whether the ground is light or dark: what a program hears that asks. */
  ground: ThemeName;
}

const ofApp = (theme: ThemeName, palette: SshThemeId): TerminalLook => {
  const { colors, minimumContrastRatio = 1 } = sshThemeById(palette);
  const { terminalBg, terminalText } = themeColors(theme);
  return { colors: { ...colors, foreground: terminalText, cursor: terminalText, background: terminalBg, cursorAccent: terminalBg }, contrast: minimumContrastRatio, ground: theme };
};

// Dark: Campbell, the colours every terminal of unimux always had. Light: those of Unimux Daylight with its contrast
// floor, as agents print near-white text of their own; plain text is the neutral ink of the app.
const LOOKS: Readonly<Record<ThemeName, TerminalLook>> = { dark: ofApp('dark', DEFAULT_SSH_THEME), light: ofApp('light', 'unimux-daylight') };

/** The look of the app's terminals; the same object for the same theme, always. */
export const terminalLook = (theme: ThemeName): TerminalLook => LOOKS[theme];

/** Whether a ground (`#rrggbb`) is light or dark. */
export function groundOf(background: string | undefined): ThemeName {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt((background ?? '').slice(at, at + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 127 ? 'light' : 'dark';
}

/** What a terminal says about its ground, asked (`CSI ? 996 n`) or on a change to a program that wants to know (`CSI ? 2031 h`). */
export const groundReport = (ground: ThemeName): string => `\x1b[?997;${ground === 'dark' ? 1 : 2}n`;
