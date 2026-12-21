import type { HTMLAttributes, Ref } from 'react';
import type { AppPlatform } from '../../../shared/platform';
import type { CommonProps } from './types';
import { cx } from './cx';
import './Kbd.css';

type NativeSpanProps = Omit<HTMLAttributes<HTMLSpanElement>, 'className' | 'style' | 'children'>;

export type KbdProps = CommonProps & NativeSpanProps & {
  /**
   * A shortcut such as "Mod+Shift+A" or the text of shortcutText() ("Ctrl+K", "Cmd+K"). Only Mod (Cmd on macOS, Ctrl elsewhere)
   * and Alt (Option on macOS) are translated; a literal Ctrl stays Ctrl, because shortcutText() already names the platform's keys.
   */
  combo: string;
  ref?: Ref<HTMLSpanElement>;
};

/** The platform the bridge reports; without it (a test, the gallery outside the app) Windows names are used. */
const bridgePlatform = (): AppPlatform | undefined => (window as { mc?: { platform?: AppPlatform } }).mc?.platform;

/** The keys of a combo as shown on this platform, split on "+" ("Ctrl++" ends with the "+" key). */
export function kbdParts(combo: string, platform: AppPlatform | undefined = bridgePlatform()): string[] {
  const mac = platform === 'darwin';
  const modded = combo.replace(/\bMod\b/g, mac ? 'Cmd' : 'Ctrl');
  const label = mac ? modded.replace(/\bAlt\b/g, 'Option') : modded;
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
