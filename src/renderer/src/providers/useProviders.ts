// The rows of the Providers page: the backend's list, read again whenever something it depends on changed.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { withProviderChoices, type ProviderView } from '../../../shared/providers';
import { useStore } from '../store';

export interface ProvidersList {
  /** The last list with the on/off choices of the settings on top; empty until the first answer. */
  views: ProviderView[];
  /** True until the first list arrived or failed. */
  loading: boolean;
  /** The last read failed (the rows shown, if any, are older). */
  failed: boolean;
  refresh: () => Promise<void>;
}

export function useProviders(): ProvidersList {
  const prefs = useStore((st) => st.s.settings.providers);
  const customProviders = useStore((st) => st.s.settings.customProviders);
  const endpoints = useStore((st) => st.s.settings.endpoints);
  // Settings stays mounted while hidden: coming back shows the sessions that run now.
  const settingsShown = useStore((st) => st.ui.settingsActive);
  const [list, setList] = useState<ProviderView[] | null>(null);
  const [failed, setFailed] = useState(false);
  /** The number of the last read: an older answer that comes late is dropped. */
  const lastRead = useRef(0);
  /** The settings changed since the last `state:changed`: a list read before the app had saved them may be the old one. */
  const unsaved = useRef(false);

  const refresh = useCallback(async () => {
    const read = ++lastRead.current;
    try {
      const next = await window.mc.providers.list();
      if (read !== lastRead.current) return;
      setList(next);
      setFailed(false);
    } catch {
      if (read === lastRead.current) setFailed(true);
    }
  }, []);

  useEffect(() => {
    const again = () => { void refresh(); };
    const off = [
      window.mc.on('cli:changed', again),
      window.mc.on('providers:versions', again),
      window.mc.on('providers:signin', again),
      window.mc.on('state:changed', () => {
        if (!unsaved.current) return;
        unsaved.current = false;
        again();
      }),
    ];
    return () => {
      lastRead.current++;
      for (const stop of off) stop();
    };
  }, [refresh]);

  const mounted = useRef(false);
  useEffect(() => {
    unsaved.current = mounted.current;
    mounted.current = true;
  }, [prefs, customProviders, endpoints]);
  useEffect(() => { void refresh(); }, [refresh, prefs, customProviders, endpoints, settingsShown]);

  const views = useMemo(() => withProviderChoices(list ?? [], prefs), [list, prefs]);
  return { views, loading: list === null && !failed, failed, refresh };
}
