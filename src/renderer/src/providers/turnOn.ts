import type { ProviderView } from '../../../shared/providers';
import { setProviderEnabled } from '../../../shared/state';
import { getS, update } from '../store';

/** An answer that never comes must not hold the user up. */
const SAVED_MS = 1000;

/**
 * Turns a provider on and waits until the app has saved it: it installs and signs in only those that are on. Claude Code and
 * Codex are on as soon as they are there, unless the user turned them off.
 */
export function turnOn({ id, enabled }: Pick<ProviderView, 'id' | 'enabled'>): Promise<void> {
  const isOff = getS().settings.providers?.[id]?.enabled === false;
  if (enabled || (!isOff && (id === 'claude' || id === 'codex'))) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      stop();
      clearTimeout(timer);
      resolve();
    };
    const stop = window.mc.on('state:changed', done);
    const timer = setTimeout(done, SAVED_MS);
    update((s) => setProviderEnabled(s, id, true));
  });
}
