/** Whether the agents reach unimux: without it they get no tasks and no messages. */
import { useEffect, useState } from 'react';
import { CUT_OFF_QUIET_MS } from '../../../shared/teamPanel';
import { getUi, setUi, useStore } from '../store';
import { HEALTH_BASELINE } from '../teamHealth';

/** `trying`: it is down and being started again. `failed`: only the user can start it. */
export type Reach = 'ok' | 'trying' | 'failed';

const RETRY_MS = 60_000;

/** One try at a time. Whether it answered. */
let trying: Promise<void> | null = null;
export const reconnect = (): Promise<void> => (trying ??= window.mc.retryMcp()
  .then((mcpInfo) => setUi({ mcpInfo }), () => undefined)
  .finally(() => { trying = null; }));

/** Says nothing for the first seconds of a failure. While it says that it tries again, it does. */
export function useReach(isShown: boolean): Reach {
  const isDown = useStore((st) => !st.ui.mcpInfo.running && !st.ui.mcpInfo.starting);
  const isRunning = useStore((st) => st.ui.mcpInfo.running);
  const isForGood = useStore((st) => st.ui.mcpInfo.failedForGood === true);
  const [hasFailed, setFailed] = useState(isDown);
  // The tab was not there when it began: a server that is down mostly never started with the app.
  const [isLate, setLate] = useState(() => !getUi().mcpInfo.running && Date.now() - HEALTH_BASELINE > CUT_OFF_QUIET_MS);
  // A try may say "starting" for a moment: only a server that runs ends the failure.
  if (isDown && !hasFailed) setFailed(true);
  if (isRunning && (hasFailed || isLate)) { setFailed(false); setLate(false); }
  useEffect(() => {
    if (!hasFailed) return;
    const timer = window.setTimeout(() => setLate(true), CUT_OFF_QUIET_MS);
    return () => clearTimeout(timer);
  }, [hasFailed]);
  const isTrying = hasFailed && isLate && !isForGood;
  useEffect(() => {
    if (!isTrying || !isShown) return;
    void reconnect();
    const timer = window.setInterval(() => void reconnect(), RETRY_MS);
    return () => clearInterval(timer);
  }, [isTrying, isShown]);
  if (!hasFailed) return 'ok';
  if (isForGood) return 'failed';
  return isLate ? 'trying' : 'ok';
}
