/** The chat whose agent is stopping, from the click on stop to the end of its turn: the composer knows, and the live line says it too. */
import { create } from 'zustand';

export const useStopping = create<{ threadId: string | null }>(() => ({ threadId: null }));
