/** Plays what an agent says. */
import type { Player } from './io';

export const openPlayer = (): Player => ({ add: async () => {}, pause() {}, resume() {}, stop() {}, close() {} });
