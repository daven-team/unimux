/** The lists that the chat service keeps for the user, for the pages of Settings. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from '../store';

interface ServiceList<T> { list: readonly T[] | null; isFailed: boolean }

/** A list read with `ask`, again when Settings comes back to the front: a chat may have added to it meanwhile. */
function useServiceList<T>(ask: () => Promise<readonly T[]>, isAsked = true): ServiceList<T> & { read: () => void } {
  const isInFront = useStore((st) => st.ui.settingsActive);
  const [state, setState] = useState<ServiceList<T>>({ list: null, isFailed: false });
  const newest = useRef(0);
  const read = useCallback(() => {
    const mine = ++newest.current;
    ask().then(
      (list) => { if (mine === newest.current) setState({ list, isFailed: false }); },
      () => { if (mine === newest.current) setState({ list: null, isFailed: true }); },
    );
  }, [ask]);
  useEffect(() => { if (isAsked && (isInFront || newest.current === 0)) read(); }, [isAsked, isInFront, read]);
  useEffect(() => () => { newest.current = -1; }, []);
  return { ...state, read };
}

const askFolders = () => window.mc.chat.trustedFolders();
const askConsents = () => window.mc.chat.consents();

/** The folders the user trusts. */
export const useTrustedFolders = (isAsked = true) => useServiceList(askFolders, isAsked);

/** What the user allowed agents for good. */
export const useConsents = () => useServiceList(askConsents);
