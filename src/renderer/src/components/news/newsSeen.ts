// What of "Co nowego" the user has seen: the version that ran when the view was open last, kept in this computer's window storage.
// After an update the button at the bottom has a dot until then, and a version that changes a lot opens the view once by itself.
import { create } from 'zustand';
import { compareVersions } from '../../../../shared/changelog';
import { getS, getUi, setUi } from '../../store';

const KEY = 'unimux.news.seen';

export const useNewsMark = create<{ isUnread: boolean }>(() => ({ isUnread: false }));

/** `null`: never, as on data of 1.2.8 and older. */
export function seenVersion(): string | null {
  try { return localStorage.getItem(KEY); } catch { return null; }
}

export function markNewsSeen(version: string): void {
  useNewsMark.setState({ isUnread: false });
  if (!version) return;
  try { localStorage.setItem(KEY, version); } catch { /* The next start asks again. */ }
}

/** The first or the second number went up: such a version moves things around, a third number does not. */
function isBig(version: string, seen: string | null): boolean {
  const [major, minor] = version.split('.').map(Number);
  const [seenMajor, seenMinor] = (seen ?? '0.0').split('.').map(Number);
  return major > seenMajor || (major === seenMajor && minor > seenMinor);
}

const isSomethingOpen = (): boolean => {
  const { modal, dialog, install } = getUi();
  return !!(modal || dialog || install) || document.querySelector('[aria-modal="true"]') !== null;
};

/** Once per start of the main window, when the start screen is gone. */
export async function showNewsOnce(): Promise<void> {
  const version = await window.mc.getUpdate().then((state) => state.currentVersion, () => '');
  if (!version) return;
  const seen = seenVersion();
  // A new installation has no "before": nothing is news.
  if (seen === null && getS().projects.length === 0) { markNewsSeen(version); return; }
  if (seen !== null && compareVersions(version, seen) <= 0) return;
  useNewsMark.setState({ isUnread: true });
  // By itself only for a person: a script that drives the app (`navigator.webdriver`, scripts/cli-guard.mjs) finds its window free.
  if (isBig(version, seen) && !navigator.webdriver && !isSomethingOpen()) setUi({ modal: { kind: 'changelog' } });
}
