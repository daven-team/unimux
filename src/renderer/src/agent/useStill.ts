/** Whether the pointer or a key is in a list: its rows keep their places so long, so nothing moves away from under the user. */
import { useEffect, useMemo, useRef, useState, type FocusEvent, type HTMLAttributes } from 'react';

/** A pointer that was left lying on the list holds it no longer than this. */
export const REST_MS = 5000;

export type StillProps = Pick<HTMLAttributes<HTMLElement>, 'onPointerMove' | 'onPointerLeave' | 'onKeyDownCapture' | 'onBlur'>;

export function useStill(): { isStill: boolean; stillProps: StillProps } {
  const [isPointed, setPointed] = useState(false);
  const [isKeyed, setKeyed] = useState(false);
  const timer = useRef(0);

  useEffect(() => {
    const release = (): void => {
      setPointed(false);
      setKeyed(false);
    };
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('blur', release);
      window.clearTimeout(timer.current);
    };
  }, []);

  const stillProps = useMemo<StillProps>(() => ({
    onPointerMove: () => {
      setPointed(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setPointed(false), REST_MS);
    },
    onPointerLeave: () => {
      window.clearTimeout(timer.current);
      setPointed(false);
    },
    onKeyDownCapture: () => setKeyed(true),
    onBlur: (e: FocusEvent<HTMLElement>) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setKeyed(false); },
  }), []);

  return { isStill: isPointed || isKeyed, stillProps };
}
