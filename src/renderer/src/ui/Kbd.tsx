import type { HTMLAttributes, Ref } from 'react';
import { keyLabel } from '../platform';
import type { CommonProps } from './types';
import { cx } from './cx';
import './Kbd.css';

type NativeSpanProps = Omit<HTMLAttributes<HTMLSpanElement>, 'className' | 'style' | 'children'>;

export type KbdProps = CommonProps & NativeSpanProps & {
  /** A shortcut such as "Mod+Shift+A" or "Ctrl+K": Mod is Ctrl (Cmd on macOS), then the platform's key names apply. */
  combo: string;
  ref?: Ref<HTMLSpanElement>;
};

/** The keys of a combo as shown on this platform, split on "+" ("Ctrl++" ends with the "+" key). */
export function kbdParts(combo: string): string[] {
  const text = combo.replace(/\bMod\b/g, 'Ctrl');
  // Without the bridge (a test, the gallery outside the app) the keys stay as written.
  const label = (window as { mc?: unknown }).mc ? keyLabel(text) : text;
  const parts: string[] = [];
  let rest = label;
  while (rest.length > 0) {
    const at = rest.indexOf('+', 1);
    if (at < 0) { parts.push(rest); break; }
    parts.push(rest.slice(0, at));
    rest = rest.slice(at + 1);
  }
  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

/** A keyboard shortcut, one key cap per key. */
export function Kbd({ combo, testId, className, ref, ...rest }: KbdProps) {
  return (
    <span {...rest} ref={ref} className={cx('ui-kbd', className)} data-testid={testId}>
      {kbdParts(combo).map((part, i) => <kbd key={i} className="ui-kbd__key">{part}</kbd>)}
    </span>
  );
}
