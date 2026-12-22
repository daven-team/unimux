import { DEFAULT_SSH_THEME, isSshThemeId, normalizeSshThemeId, resolveSshTheme, type SshTheme } from '../../../shared/sshThemes';

/**
 * The theme an SSH cell paints itself with, or undefined for the app's own terminal look (THEME, on the cell surface).
 * While neither the host nor Settings > SSH picks another theme, an SSH cell matches the cells next to it; a theme chosen
 * on the host, the default one included, keeps its own background.
 */
export function sshCellTheme(hostTheme: unknown, globalTheme: unknown): SshTheme | undefined {
  if (!isSshThemeId(hostTheme) && normalizeSshThemeId(globalTheme) === DEFAULT_SSH_THEME) return undefined;
  return resolveSshTheme(hostTheme, globalTheme);
}
