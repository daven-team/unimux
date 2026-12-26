// Whether a form of the SSH tool is on the screen. It can stay mounted without being seen (a new thing in a tab at the back, a
// detail under a page), and what must not lie around typed must not wait there: secrets go at once (D4).
import { useEffect, useRef } from 'react';
import { ANY_WORK, type NewFormKind } from '../../../../shared/rightPanel';
import { useFrame } from '../../shell/rightPanelStore';
import { changeSshDetail, type SshThingKind } from '../../sshDetails';

/** Whether the detail that was opened from the left panel is on the screen. */
export const useDetailShown = (): boolean => useFrame((frame) => frame.right > 0 && frame.view.detail?.owner === ANY_WORK);

/** Whether the form of a new thing is the work on the screen. */
export const useFormShown = (kind: NewFormKind): boolean => useFrame(({ surface, workKey }) => surface === 'form' && workKey === `form:${kind}`);

/** D4: when the form goes out of sight, `clear` drops typed secrets (passwords, passphrases, a pasted private key); other fields stay. */
export function useClearWhenHidden(isShown: boolean, clear: () => void): void {
  const latest = useRef(clear);
  latest.current = clear;
  useEffect(() => { if (!isShown) latest.current(); }, [isShown]);
}

/** Tells the detail that a secret stands in its form: it is asked about before the form goes, and goes with the form. */
export function useSecretReport(kind: SshThingKind, id: string | undefined, hasSecret: boolean): void {
  useEffect(() => {
    if (id === undefined) return;
    changeSshDetail({ kind, id }, { hasSecret });
    return () => changeSshDetail({ kind, id }, { hasSecret: false });
  }, [kind, id, hasSecret]);
}
