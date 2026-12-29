/** The pages of the panel: one row opens one of them, and the focus comes back to that row. */
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

export interface Pages<T extends string> {
  page: T | null;
  /** `opener`: what was pressed. */
  open: (page: T, opener?: Element) => void;
  back: () => void;
  /** The page has nothing to show any more. The focus moves only when it went with it. */
  drop: () => void;
  /** The user opened this page; else it was there from the start and takes no focus. */
  isOpened: boolean;
  /** The element with the rows; they are not there while a page is. */
  panel: RefObject<HTMLDivElement | null>;
}

const idOf = (el?: Element | null): string | null => el?.closest('[data-testid]')?.getAttribute('data-testid') ?? null;

export function usePages<T extends string>(first: T | null = null): Pages<T> {
  const [page, setPage] = useState<T | null>(first);
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<string | null>(null);
  const isGoingBack = useRef(false);
  useLayoutEffect(() => {
    if (page !== null || !isGoingBack.current) return;
    isGoingBack.current = false;
    const row = opener.current && panel.current?.querySelector<HTMLElement>(`[data-testid="${opener.current}"]`);
    (row || panel.current?.querySelector<HTMLElement>('button:not(:disabled)'))?.focus();
  }, [page]);
  return {
    page,
    panel,
    open: (next, by) => {
      opener.current = idOf(by) ?? `agent-panel-${next}`;
      setPage(next);
    },
    back: () => {
      opener.current ??= page && `agent-panel-${page}`;
      isGoingBack.current = true;
      setPage(null);
    },
    drop: () => {
      isGoingBack.current = document.activeElement === document.body;
      setPage(null);
    },
    isOpened: opener.current !== null,
  };
}
