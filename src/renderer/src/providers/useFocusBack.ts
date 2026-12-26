import { useEffect, useRef } from 'react';
import { useStore } from '../store';

/** How long after a window closed the list may still take away the button that opened it. */
const LATE_MS = 3000;

/**
 * After a sign-in or an install the button that started it is often gone, and with it the place of the keyboard: `home` says
 * where it goes then.
 */
export function useFocusBack(home: () => HTMLElement | null | undefined): void {
  const isOpen = useStore((st) => st.ui.modal?.kind === 'auth' || st.ui.modal?.kind === 'providerSignIn' || !!st.ui.install);
  const wasOpen = useRef(false);
  const until = useRef(0);
  // After every render: the answer that takes the button away comes later than the window goes.
  useEffect(() => {
    if (wasOpen.current && !isOpen) until.current = Date.now() + LATE_MS;
    wasOpen.current = isOpen;
    if (!isOpen && Date.now() < until.current && document.activeElement === document.body) home()?.focus({ preventScroll: true });
  });
}
