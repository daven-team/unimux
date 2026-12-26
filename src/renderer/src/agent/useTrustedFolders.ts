import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from '../store';

interface TrustedFolders { folders: readonly string[] | null; isFailed: boolean }

/** The folders the user trusts, read again when Settings comes back to the front: a chat may have added one meanwhile. */
export function useTrustedFolders(isAsked = true): TrustedFolders & { read: () => void } {
  const isInFront = useStore((st) => st.ui.settingsActive);
  const [state, setState] = useState<TrustedFolders>({ folders: null, isFailed: false });
  const newest = useRef(0);
  const read = useCallback(() => {
    const mine = ++newest.current;
    window.mc.chat.trustedFolders().then(
      (folders) => { if (mine === newest.current) setState({ folders, isFailed: false }); },
      () => { if (mine === newest.current) setState({ folders: null, isFailed: true }); },
    );
  }, []);
  useEffect(() => { if (isAsked && (isInFront || newest.current === 0)) read(); }, [isAsked, isInFront, read]);
  useEffect(() => () => { newest.current = -1; }, []);
  return { ...state, read };
}
