import { describe, expect, it } from 'vitest';
import { defaultCombo, resolveShortcuts, shortcutDef, SHORTCUT_DEFS, sameCombo, scopesOverlap } from '../src/shared/shortcuts';

describe('mode switch shortcut', () => {
  it('is Ctrl+Shift+A on Windows and Cmd+Shift+A on macOS, last in the table', () => {
    const def = shortcutDef('mode.toggle')!;
    expect(def).toMatchObject({ group: 'general', scope: 'global', rebindable: true });
    expect(defaultCombo(def, 'win32')).toEqual({ key: 'A', ctrl: true, alt: false, shift: true, meta: false });
    expect(defaultCombo(def, 'darwin')).toEqual({ key: 'A', ctrl: false, alt: false, shift: true, meta: true });
    expect(SHORTCUT_DEFS.at(-1)!.id).toBe('mode.toggle');
  });
  it('collides with no other default in an overlapping scope', () => {
    for (const platform of ['win32', 'darwin'] as const) {
      const mine = defaultCombo(shortcutDef('mode.toggle')!, platform);
      for (const other of SHORTCUT_DEFS.filter((d) => d.id !== 'mode.toggle' && scopesOverlap(d.scope, 'global'))) {
        expect(sameCombo(defaultCombo(other, platform), mine), other.id).toBe(false);
      }
    }
  });
  it('survives in the saved overrides', () => {
    // Ctrl+Alt+letter is AltGr on Windows (reservedReason), so a free Ctrl+Shift combo stands in for a user's key.
    expect(resolveShortcuts({ 'mode.toggle': 'Ctrl+Shift+J' }, 'win32').overrides).toEqual({ 'mode.toggle': 'Ctrl+Shift+J' });
  });
});
