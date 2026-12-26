/** Starts the tool server of unimux again when it does not run: without it agents get no tasks, and some cannot ask the user. */
import { getUi, setUi } from './store';

/** One try at a time. */
let trying: Promise<void> | null = null;
export const reconnect = (): Promise<void> => (trying ??= Promise.resolve()
  .then(() => window.mc.retryMcp())
  .then((mcpInfo) => setUi({ mcpInfo }), () => undefined)
  .finally(() => { trying = null; }));

/** No message waits longer for it. */
const WAIT_MS = 3000;

/** Neither runs nor is being started. The app tries a few times when it starts, and then stops. */
export const isCutOff = (): boolean => { const { running, starting } = getUi().mcpInfo; return !running && !starting; };

/** Before an agent starts for the user: a session begun without the server refuses everything it would have to ask about. */
export async function reachFirst(): Promise<void> {
  await Promise.race([reconnect(), new Promise((resolve) => { setTimeout(resolve, WAIT_MS); })]);
}
