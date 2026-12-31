/** The dialog "Przebieg" of the chat in front; loaded when it is asked for. */
import { lazy, Suspense } from 'react';
import { useTraceOf } from './traceStore';

const TraceDialog = lazy(() => import('./TraceDialog'));

export function TraceHost() {
  const shown = useTraceOf((st) => st.shown);
  return shown && <Suspense fallback={null}><TraceDialog key={shown.turnId} {...shown} /></Suspense>;
}
