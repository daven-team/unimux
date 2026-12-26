import { useEffect, useState } from 'react';
import type { ScriptInfo } from '../../../shared/dashboard';

/** The scripts of the cards, read again after every change of the dashboard and every question; null until the first answer. */
export function useScripts(isAsked = true): { scripts: readonly ScriptInfo[] | null; failed: boolean } {
  const [state, setState] = useState<{ scripts: readonly ScriptInfo[] | null; failed: boolean }>({ scripts: null, failed: false });
  useEffect(() => {
    if (!isAsked) return;
    let newest = 0;
    const read = () => {
      const mine = ++newest;
      window.mc.dashboard.scripts().then(
        (scripts) => { if (mine === newest) setState({ scripts, failed: false }); },
        () => { if (mine === newest) setState((st) => ({ ...st, failed: true })); },
      );
    };
    const offs = [window.mc.on('dashboard:changed', read), window.mc.on('dashboard:consent', read)];
    read();
    return () => { newest = -1; for (const off of offs) off(); };
  }, [isAsked]);
  return state;
}
