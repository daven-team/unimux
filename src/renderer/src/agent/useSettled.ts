/** Words that change with every short step, held long enough to be read. */
import { useEffect, useMemo, useRef, useState } from 'react';

/** What lasts shorter is not worth a line, */
const STAND_MS = 700;
/** but with one short step after another the line still goes on. */
const LONGEST_STAND_MS = 2100;

/** `now`, as JSON, once it stood for a moment; what was shown stays until then. `first` stands from the start. */
export function useSettled<T>(now: string, first: string): T {
  const [shown, show] = useState(first);
  /** Since when something else goes on; 0: nothing else does. */
  const since = useRef(0);
  useEffect(() => {
    const isShown = now === shown;
    if (isShown && since.current === 0) return undefined;
    since.current ||= Date.now();
    const timer = setTimeout(() => {
      since.current = 0;
      show(now);
      // Back between two short steps for an instant is not back.
    }, isShown ? STAND_MS : Math.min(STAND_MS, Math.max(0, since.current + LONGEST_STAND_MS - Date.now())));
    return () => clearTimeout(timer);
  }, [now, shown]);
  return useMemo(() => JSON.parse(shown) as T, [shown]);
}
