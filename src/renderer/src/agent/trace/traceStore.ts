/** Which turn the dialog "Przebieg" shows. */
import { create } from 'zustand';

export interface TraceOf { threadId: string; turnId: string }

export const useTraceOf = create<{ shown: TraceOf | null }>(() => ({ shown: null }));

export const openTrace = (threadId: string, turnId: string): void => useTraceOf.setState({ shown: { threadId, turnId } });
export const closeTrace = (): void => useTraceOf.setState({ shown: null });
