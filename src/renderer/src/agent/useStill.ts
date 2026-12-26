/** Whether the pointer or a key is in a list: its rows keep their places so long, so nothing moves away from under the user. */
import { useEffect, useMemo, useRef, useState, type FocusEvent, type HTMLAttributes, type KeyboardEvent } from 'react';

/** A pointer that was left lying on the list, or the last key, holds it no longer than this. */
export const REST_MS = 5000;

export type StillProps = Pick<HTMLAttributes<HTMLElement>, 'onPointerMove' | 'onPointerLeave' | 'onKeyDownCapture' | 'onBlur'>;

export function useStill(): { isStill: boolean; stillProps: StillProps } {
  const [isPointed, setPointed] = useState(false);
  const [isKeyed, setKeyed] = useState(false);
  const pointerTimer = useRef(0);
  const keyTimer = useRef(0);

  useEffect(() => {
    const release = (): void => {
      setPointed(false);
      setKeyed(false);
    };
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('blur', release);
      window.clearTimeout(pointerTimer.current);
      window.clearTimeout(keyTimer.current);
    };
  }, []);

  const stillProps = useMemo<StillProps>(() => ({
    onPointerMove: () => {
      setPointed(true);
      window.clearTimeout(pointerTimer.current);
      pointerTimer.current = window.setTimeout(() => setPointed(false), REST_MS);
    },
    onPointerLeave: () => {
      window.clearTimeout(pointerTimer.current);
      setPointed(false);
    },
    onKeyDownCapture: (e: KeyboardEvent) => {
      // Who types in the search is not at the rows.
      if ((e.target as HTMLElement).closest('[role="searchbox"]')) return;
      setKeyed(true);
      window.clearTimeout(keyTimer.current);
      keyTimer.current = window.setTimeout(() => setKeyed(false), REST_MS);
    },
    onBlur: (e: FocusEvent<HTMLElement>) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setKeyed(false); },
  }), []);

  return { isStill: isPointed || isKeyed, stillProps };
}
