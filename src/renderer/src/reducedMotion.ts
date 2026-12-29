import { useSyncExternalStore } from 'react';

const REDUCED = '(prefers-reduced-motion: reduce)';
const isReduced = (): boolean => window.matchMedia?.(REDUCED).matches === true;
function onReduced(listener: () => void): () => void {
  const query = window.matchMedia?.(REDUCED);
  query?.addEventListener('change', listener);
  return () => query?.removeEventListener('change', listener);
}

/** Whether the system asks for less motion. */
export const useReducedMotion = (): boolean => useSyncExternalStore(onReduced, isReduced);
