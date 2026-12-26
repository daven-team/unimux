// The row of the SSH panel that is picked: "host:<id>", "identity:<id>", "key:<id>" or "group:<name>". Apart from the panel, so
// a form that saved a new thing can point at it.
import { create } from 'zustand';

export const useSshPanel = create<{ picked: string | null }>(() => ({ picked: null }));

const LIST = '[data-testid="ssh-tree"]';
/** How long the panel, which may still be loading, is waited for. */
const FOCUS_MS = 5000;

/** Picks a row and gives the list the focus once it is drawn, unless the user went on to something else by then. */
export function revealInSshPanel(row: string): void {
  useSshPanel.setState({ picked: row });
  const until = Date.now() + FOCUS_MS;
  const look = (): void => {
    const active = document.activeElement;
    if (active && active !== document.body && !active.closest('.new-form')) return;
    const list = document.querySelector<HTMLElement>(LIST);
    if (list) list.focus({ preventScroll: true }); else if (Date.now() < until) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}
