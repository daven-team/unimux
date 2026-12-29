import { describe, expect, it } from 'vitest';
import { sshCellTheme } from '../src/renderer/src/terminals/sshCellTheme';
import { sshThemeById } from '../src/shared/sshThemes';

describe('the terminal look of an SSH cell', () => {
  it('is that of the app while no other theme is chosen', () => {
    expect(sshCellTheme(undefined, undefined)).toBeUndefined();
    expect(sshCellTheme(undefined, 'unimux-dark')).toBeUndefined();
    expect(sshCellTheme('gone', 'gone')).toBeUndefined();
  });

  it('stays dark on a host where the dark theme was chosen before there was a light one', () => {
    expect(sshCellTheme('unimux-dark', undefined)).toBe(sshThemeById('unimux-classic'));
    expect(sshCellTheme('unimux-dark', 'unimux-midnight')).toBe(sshThemeById('unimux-classic'));
  });

  it('keeps a chosen theme with its own background, the dark one too', () => {
    expect(sshCellTheme(undefined, 'unimux-midnight')).toBe(sshThemeById('unimux-midnight'));
    expect(sshCellTheme('unimux-fjord', undefined)).toBe(sshThemeById('unimux-fjord'));
    expect(sshCellTheme('unimux-classic', undefined)).toBe(sshThemeById('unimux-classic'));
    expect(sshCellTheme(undefined, 'unimux-classic')).toBe(sshThemeById('unimux-classic'));
  });
});
