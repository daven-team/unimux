/** The microphone of a session. */
import type { Mic, MicEvents } from './io';

export function openMic(_session: number, _on: MicEvents): Promise<Mic> {
  return Promise.reject(new Error('no microphone yet'));
}
