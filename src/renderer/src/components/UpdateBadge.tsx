import { useEffect, useState } from 'react';
import type { UpdateState } from '../../../shared/types';

/** Ends with the look for updates. A failed call shows as the state of the update too. */
export function requestUpdateCheck(): Promise<void> {
  return window.mc.checkUpdates().catch((error) => {
    window.dispatchEvent(new CustomEvent('update:renderer-error', { detail: String(error) }));
  });
}

/** Live updater state plus the running version; shared by every place that shows update status. */
export function useUpdateState(): { update: UpdateState; currentVersion: string } {
  const [update, setUpdate] = useState<UpdateState>({ status: 'idle' });
  const [currentVersion, setCurrentVersion] = useState('');
  useEffect(() => {
    let mounted = true;
    let receivedEvent = false;
    const unsubscribe = window.mc.on('update:state', (next) => { receivedEvent = true; if (mounted) setUpdate(next); });
    const failed = (event: Event) => { receivedEvent = true; setUpdate({ status: 'error', message: (event as CustomEvent<string>).detail }); };
    window.addEventListener('update:renderer-error', failed);
    void window.mc.getUpdate().then((next) => {
      if (!mounted) return;
      setCurrentVersion(next.currentVersion);
      if (!receivedEvent) setUpdate(next);
    }).catch((error) => { if (mounted && !receivedEvent) setUpdate({ status: 'error', message: String(error) }); });
    return () => { mounted = false; unsubscribe(); window.removeEventListener('update:renderer-error', failed); };
  }, []);
  return { update, currentVersion };
}
