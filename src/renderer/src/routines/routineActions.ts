/** What the page of the automations does with the tasks that have a clock, and the list of them. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { freeTitle } from '../../../shared/freeTitle';
import type { MessageKey } from '../../../shared/i18n';
import type { Routine, RoutineView } from '../../../shared/routines';
import { updateSettings } from '../../../shared/state';
import { openThread } from '../agent/agentUi';
import { getThread, initThreadIndex } from '../agent/threadIndex';
import { errorText, tr } from '../i18n';
import { setAppMode } from '../shell/appModeActions';
import { getS, toast, update, useStore } from '../store';
import { pageWords } from './pageWords';

const NOT_SAVED: MessageKey = 'Nie udało się zapisać automatyzacji.';

/** `settings.routinesEnabled`: the user agreed that agents start by themselves. It is no pause; absent is no. */
export const useRoutinesOn = (): boolean => useStore((st) => st.s.settings.routinesEnabled) === true;
export const setRoutinesOn = (on: boolean): void => update((st) => updateSettings(st, { routinesEnabled: on ? true : undefined }));

/** The error of an answer, or of a call that got none: a message key or what the system said. */
export async function errorOf(call: () => Promise<{ ok: boolean; error?: string }>, fallback: MessageKey): Promise<string | null> {
  try {
    const answer = await call();
    return answer.ok ? null : answer.error ?? fallback;
  } catch {
    return fallback;
  }
}

/** Shows the error, if there is one; whether there was none. */
export async function told(failure: Promise<string | null>): Promise<boolean> {
  const error = await failure;
  if (error !== null) toast(errorText(pageWords(error)), 'error');
  return error === null;
}

/** Saves a routine and answers why it could not. */
export const saveRoutine = (routine: Routine): Promise<string | null> => errorOf(() => window.mc.routines.save(routine), NOT_SAVED);

/** The same, with the routine as the app keeps it now, for a form that stays open. */
export async function saveRoutineHere(routine: Routine): Promise<{ error: string } | { routine: Routine | undefined }> {
  let saved: Routine | undefined;
  const error = await errorOf(async () => {
    const answer = await window.mc.routines.save(routine);
    saved = answer.routine;
    return answer;
  }, NOT_SAVED);
  return error === null ? { routine: saved } : { error };
}

/** The routine of a row, without what the list adds to it. */
export function routineOf({ nextRuns: _nextRuns, lastRun: _lastRun, ...routine }: RoutineView): Routine {
  return routine;
}

export const setRoutineEnabled = (view: RoutineView, enabled: boolean): Promise<boolean> => told(saveRoutine({ ...routineOf(view), enabled }));

/** `name` with the next free number; `all`: those of its kind. */
export const nameOfCopy = async (name: string, all: Promise<readonly { name: string }[]>): Promise<string> =>
  freeTitle(name, [name, ...(await all.catch(() => [])).map((other) => other.name)]);

/** A copy that is off, so that the same work is not done twice. */
export const duplicateRoutine = async (view: RoutineView): Promise<boolean> =>
  told(saveRoutine({ ...routineOf(view), id: '', name: await nameOfCopy(view.name, window.mc.routines.list()), enabled: false }));

export const removeRoutine = (id: string): Promise<boolean> => told(errorOf(() => window.mc.routines.remove(id), 'Nie udało się usunąć automatyzacji.'));

export const runRoutine = (id: string): Promise<boolean> => told(errorOf(() => window.mc.routines.runNow(id), 'Nie udało się uruchomić automatyzacji.'));

/** Shows the thread of a run. */
export async function showRunThread(threadId: string): Promise<void> {
  await initThreadIndex().catch(() => undefined);
  const thread = getThread(threadId);
  if (!thread || !getS().projects.some((p) => p.id === thread.projectId)) {
    toast(tr('Tego czatu już nie ma.'), 'error');
    return;
  }
  setAppMode('agent');
  openThread(threadId);
}

/** Reads something of the routines now, after every event of `channel` and when `key` changes; `null` until the first answer. */
export function useRoutineData<T>(read: () => Promise<T>, key: string, channel: 'routines:changed' | 'workflows:run' = 'routines:changed'): { data: T | null; failed: boolean; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  const reader = useRef(read);
  reader.current = read;
  /** An older answer that comes late is dropped. */
  const lastRead = useRef(0);
  const reload = useCallback(() => {
    const id = ++lastRead.current;
    reader.current().then(
      (answer) => { if (id === lastRead.current) { setData(answer); setFailed(false); } },
      () => { if (id === lastRead.current) setFailed(true); },
    );
  }, []);
  useEffect(() => {
    reload();
    const off = channel === 'workflows:run' ? window.mc.on(channel, reload) : window.mc.on(channel, reload);
    return () => { lastRead.current++; off(); };
  }, [reload, key, channel]);
  return { data, failed, reload };
}
