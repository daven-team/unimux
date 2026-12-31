import { describe, expect, it } from 'vitest';
import { decideShortcut, type DispatchContext } from '../src/shared/shortcutDispatch';
import { defaultCombo, resolveShortcuts, shortcutDef, SHORTCUT_DEFS, sameCombo, scopesOverlap } from '../src/shared/shortcuts';

describe('mode switch shortcut', () => {
  it('is Ctrl+Shift+A on Windows and Cmd+Shift+A on macOS, before dictation and the quick question at the end of the table', () => {
    const def = shortcutDef('mode.toggle')!;
    expect(def).toMatchObject({ group: 'general', scope: 'global', rebindable: true, feature: 'agentMode' });
    expect(defaultCombo(def, 'win32')).toEqual({ key: 'A', ctrl: true, alt: false, shift: true, meta: false });
    expect(defaultCombo(def, 'darwin')).toEqual({ key: 'A', ctrl: false, alt: false, shift: true, meta: true });
    expect(SHORTCUT_DEFS.slice(-3).map((d) => d.id)).toEqual(['mode.toggle', 'voice.dictate', 'quick.ask']);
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
  it('leaves the key to the terminal and text fields while Agent mode is switched off', () => {
    const press = { code: 'KeyA', ctrlKey: true, shiftKey: true, altKey: false, metaKey: false };
    for (const target of ['terminal', 'input', 'other'] as const) {
      const ctx: DispatchContext = {
        resolution: resolveShortcuts({}, 'win32'), languageChosen: true, recording: false, overlayOpen: false, paletteOpen: false,
        settingsActive: false, hasProject: true, hasTab: true, target,
      };
      expect(decideShortcut(press, ctx), `${target} without switches`).toBeNull();
      expect(decideShortcut(press, { ...ctx, features: { agentMode: false } }), `${target} off`).toBeNull();
      expect(decideShortcut(press, { ...ctx, features: { agentMode: true } }), `${target} on`).toBe('mode.toggle');
    }
  });
});
