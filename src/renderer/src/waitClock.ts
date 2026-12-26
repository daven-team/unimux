import { useEffect, useState } from 'react';
import { isWindowShown, onWindowShown } from './windowShown';

/** "Now" for the "3 min" texts: refreshed every 30 s while mounted and the window is shown, never otherwise. */
export function useWaitClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer || !isWindowShown()) return;
      setNow(Date.now());
      timer = setInterval(() => setNow(Date.now()), 30_000);
    };
    const stop = () => { if (timer) clearInterval(timer); timer = null; };
    const off = onWindowShown((shown) => (shown ? start() : stop()));
    start();
    return () => { stop(); off(); };
  }, [active]);
  return now;
}
