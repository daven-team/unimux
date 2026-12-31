// The shortcuts of the app that work while the keyboard is in the page of the browser: the page has a window of its own, so its
// process keeps them from the page and tells this window, which takes them as pressed here. Windows only.
import type { BrowserKeys } from './browser';
import type { FeatureFlags } from './features';
import { SHORTCUT_DEFS, type ShortcutResolution } from './shortcuts';

/** The keys that are no letter, digit or F key: the token of shortcuts.ts, its number in Windows and its `KeyboardEvent.code`. */
const NAMED: readonly (readonly [string, number, string])[] = [
  ['Tab', 0x09, 'Tab'], ['Enter', 0x0d, 'Enter'], ['Space', 0x20, 'Space'], ['Backspace', 0x08, 'Backspace'], ['Delete', 0x2e, 'Delete'], ['Insert', 0x2d, 'Insert'],
  ['Home', 0x24, 'Home'], ['End', 0x23, 'End'], ['PageUp', 0x21, 'PageUp'], ['PageDown', 0x22, 'PageDown'],
  ['Left', 0x25, 'ArrowLeft'], ['Up', 0x26, 'ArrowUp'], ['Right', 0x27, 'ArrowRight'], ['Down', 0x28, 'ArrowDown'],
  [',', 0xbc, 'Comma'], ['.', 0xbe, 'Period'], ['/', 0xbf, 'Slash'], ['\\', 0xdc, 'Backslash'], [';', 0xba, 'Semicolon'], ["'", 0xde, 'Quote'],
  ['[', 0xdb, 'BracketLeft'], [']', 0xdd, 'BracketRight'], ['-', 0xbd, 'Minus'], ['=', 0xbb, 'Equal'], ['`', 0xc0, 'Backquote'],
];

const numberOf = (token: string): number | undefined => {
  const f = /^F(\d+)$/.exec(token);
  if (f) return 0x6f + Number(f[1]);
  return /^[A-Z0-9]$/.test(token) ? token.charCodeAt(0) : NAMED.find(([name]) => name === token)?.[1];
};

/** The shortcuts with the scope `global`, as the user has them. None without Ctrl or Alt but the F keys: those write in the page. */
export function pageShortcuts({ combos }: Pick<ShortcutResolution, 'combos'>, features: Partial<FeatureFlags>): BrowserKeys[] {
  return SHORTCUT_DEFS.filter((def) => def.scope === 'global' && (!def.feature || features[def.feature] === true)).flatMap((def) => {
    const combo = combos[def.id];
    const key = combo && numberOf(combo.key);
    if (!combo || !key || combo.meta || !(combo.ctrl || combo.alt || /^F\d/.test(combo.key))) return [];
    return [{ key, ctrl: combo.ctrl, alt: combo.alt, shift: combo.shift }];
  });
}

/** The same press for this window. */
export function pressOf({ key, ctrl, alt, shift }: BrowserKeys): KeyboardEventInit {
  const char = String.fromCharCode(key);
  const code = key >= 0x70 && key <= 0x87 ? `F${key - 0x6f}` : /[A-Z]/.test(char) ? `Key${char}` : /\d/.test(char) ? `Digit${char}` : NAMED.find(([, number]) => number === key)?.[2] ?? '';
  return { code, ctrlKey: ctrl, altKey: alt, shiftKey: shift, bubbles: true, cancelable: true };
}
