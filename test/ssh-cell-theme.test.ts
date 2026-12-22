import { describe, expect, it } from 'vitest';
import { sshCellTheme } from '../src/renderer/src/terminals/sshCellTheme';
import { sshThemeById } from '../src/shared/sshThemes';

describe('the terminal look of an SSH cell', () => {
  it('matches the other cells while no other theme is chosen', () => {
    expect(sshCellTheme(undefined, undefined)).toBeUndefined();
    expect(sshCellTheme(undefined, 'unimux-dark')).toBeUndefined();
    expect(sshCellTheme('gone', 'gone')).toBeUndefined();
  });

  it('keeps a chosen theme with its own background', () => {
    expect(sshCellTheme(undefined, 'unimux-midnight')).toBe(sshThemeById('unimux-midnight'));
    expect(sshCellTheme('unimux-fjord', undefined)).toBe(sshThemeById('unimux-fjord'));
    expect(sshCellTheme('unimux-dark', undefined)).toBe(sshThemeById('unimux-dark'));
    expect(sshCellTheme('unimux-dark', 'unimux-midnight')).toBe(sshThemeById('unimux-dark'));
  });
});
