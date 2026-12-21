import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** The width a chart draws at before its box has been measured (or when it measures 0, e.g. in a hidden tab). */
export const CHART_FALLBACK_WIDTH = 320;

/** The element's width from a ResizeObserver, in whole pixels; 320 until it measures more than 0. */
export function useChartWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(Math.floor(el.getBoundingClientRect().width));
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const w = entries[entries.length - 1]?.contentRect.width ?? 0;
      setWidth(Math.floor(w));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width > 0 ? width : CHART_FALLBACK_WIDTH];
}
