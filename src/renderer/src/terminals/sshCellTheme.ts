import { DEFAULT_SSH_THEME, resolveSshTheme, type SshTheme } from '../../../shared/sshThemes';

/**
 * The theme an SSH cell paints itself with, or undefined for the app's own terminal look on the cell surface (terminalLook.ts), so
 * the cell matches the cells next to it and follows the theme of the app: what "Like the app" says, chosen on the host or in
 * Settings > SSH. Every other theme keeps its own background.
 */
export function sshCellTheme(hostTheme: unknown, globalTheme: unknown): SshTheme | undefined {
  const theme = resolveSshTheme(hostTheme, globalTheme);
  return theme.id === DEFAULT_SSH_THEME ? undefined : theme;
}
