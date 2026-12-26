import { useCallback, useState } from 'react';

/** The width under which a head has no room for a switch: what WorkHead.css calls narrow. */
const NARROW = 560;

/** Whether the element that gets the ref is narrow. It may come and go: it is measured from the moment it is there. */
export function useIsNarrow<T extends HTMLElement>(): readonly [(el: T | null) => (() => void) | undefined, boolean] {
  const [isNarrow, setNarrow] = useState(false);
  const ref = useCallback((el: T | null) => {
    if (!el) return undefined;
    const measure = () => setNarrow(el.clientWidth > 0 && el.clientWidth < NARROW);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, isNarrow];
}
