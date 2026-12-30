/** What both halves of the page remember of a visit: what was added, and where the focus goes after something was deleted. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Action } from '../../ui/types';
import type { PageState } from '../../ui/PageFrame';

/** One half of the page. */
export interface TabView {
  primary: Action;
  state: PageState | null;
  body: ReactNode;
  /** Its dialogs and what a screen reader hears; there also while the other half is shown. */
  beside: ReactNode;
}

interface Added { ref: string; isListed: boolean }

/**
 * The ready things that were added on this visit, by their id, with the ref of what was made of them: their cards stay where
 * they were pressed, and they join the user's own ones on top the next time. One that was deleted again is forgotten. `refs`: what the user has, `null` while it is read.
 */
export function useAdded(refs: readonly string[] | null): [added: Readonly<Record<string, string>>, note: (id: string, ref: string) => void] {
  const [added, setAdded] = useState<Readonly<Record<string, Added>>>({});
  const latest = useRef(refs);
  latest.current = refs;
  useEffect(() => {
    if (refs === null) return;
    // The list may hear of a new one later than the page.
    setAdded((now) => Object.fromEntries(Object.entries(now).flatMap(([id, { ref, isListed }]) => {
      const isThere = refs.includes(ref);
      return isThere || !isListed ? [[id, { ref, isListed: isThere }]] : [];
    })));
  }, [refs?.join('\n')]);
  const note = (id: string, ref: string) => setAdded((now) => ({ ...now, [id]: { ref, isListed: latest.current?.includes(ref) === true } }));
  return [Object.fromEntries(Object.entries(added).map(([id, { ref }]) => [id, ref])), note];
}

/** The card of a deleted thing is gone with its menu: `focus` gets the one in its place, or nothing when none is left. */
export function useRemoval(own: readonly string[], shown: readonly string[], focus: (ref: string | undefined) => void): (ref: string, at: number) => void {
  const [removed, setRemoved] = useState<{ ref: string; at: number } | null>(null);
  useEffect(() => {
    if (!removed || own.includes(removed.ref)) return;
    setRemoved(null);
    if (document.activeElement === document.body) focus(shown[Math.min(removed.at, shown.length - 1)]);
  }, [removed, own.join('\n')]);
  return (ref, at) => setRemoved({ ref, at });
}

/** Gives the focus to a card; to the button of one that cannot be opened. */
export function focusCard(testId: string): void {
  const card = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  (card?.tabIndex === 0 ? card : card?.querySelector<HTMLElement>('button'))?.focus();
}
export const focusOn = (testId: string): void => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.focus();
