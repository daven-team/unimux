/** What Git and the files say of a project, for the first steps of an empty chat. Only the main window may ask (`ChatHost.readFacts`). */
import { useEffect } from 'react';
import { firstStepsOf } from '../../../shared/chat';
import type { ProjectFacts } from '../../../shared/firstSteps';
import { shortLine } from '../../../shared/agentNames';
import { visibleText } from '../dashboard/scriptText';
import { useAppMode } from '../shell/appModeActions';
import { useStore } from '../store';
import { onTurnRefresh, refreshMatches } from '../turnRefresh';
import { isWindowShown, onWindowShown } from '../windowShown';

export type { ProjectFacts };

/** Opening one empty chat after another asks once. */
const KEPT_MS = 60_000;
/** The window has the focus again: what else wakes up with it goes first. */
const FOCUS_MS = 400;
const MAX_NAME = 40;
const MAX_COMMIT = 80;
const README = /^readme(\.(md|markdown|txt|rst|adoc))?$/i;

/** Names of files and titles of commits are texts of strangers. */
const shown = (text: string, max: number): string => visibleText(shortLine(text, max));
const nameOf = (path: string): string => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';

/** What the list of files alone says, within milliseconds, while Git takes its time. Its words may only be shown once `readFacts` says so too. */
export async function readFiles(projectId: string): Promise<ProjectFacts> {
  const root = await window.mc.listProjectDirectory(projectId);
  const readme = root.ok ? root.entries.find(({ name, kind }) => kind === 'file' && README.test(name)) : undefined;
  return {
    changed: null,
    lastCommit: null,
    readme: readme ? shown(readme.name, MAX_NAME) : null,
    // The folder of Git and the like are no work of the user.
    isEmpty: root.ok && root.entries.every(({ name }) => name.startsWith('.')),
  };
}

async function read(projectId: string): Promise<ProjectFacts | null> {
  // The status runs the filters of the repository, so the backend refuses it in one the user did not trust; then nothing else is asked there.
  const [status, files] = await Promise.all([window.mc.git.status(projectId, {}), readFiles(projectId)]);
  if (!status.ok && status.code !== 'not-repo' && status.code !== 'no-git') return null;
  const log = status.ok ? await window.mc.git.log(projectId, { skip: 0, count: 1 }) : null;
  const commit = log?.ok ? log.data.commits[0]?.subject.trim() : undefined;
  return {
    ...files,
    changed: status.ok ? status.data.files.map(({ path }) => shown(nameOf(path), MAX_NAME)).filter(Boolean) : [],
    lastCommit: commit ? shown(commit, MAX_COMMIT) : null,
  };
}

const kept = new Map<string, { at: number; facts: Promise<ProjectFacts | null> }>();
const last = new Map<string, ProjectFacts>();

/** What was read last, however long ago: the rows of an empty chat have their order from it at once. */
export const lastFacts = (projectId: string): ProjectFacts | null => last.get(projectId) ?? null;

const keptFor = (projectId: string): number => Math.max(0, (kept.get(projectId)?.at ?? -KEPT_MS) + KEPT_MS - Date.now());

/** Null: nothing is known, or the repository is not trusted. That is not kept: the user may trust it the next moment. */
export function readFacts(projectId: string): Promise<ProjectFacts | null> {
  if (keptFor(projectId) > 0) return kept.get(projectId)!.facts;
  const facts: Promise<ProjectFacts | null> = read(projectId).catch(() => null).then((now) => {
    if (kept.get(projectId)?.facts !== facts) return now;
    if (now) last.set(projectId, now);
    else {
      kept.delete(projectId);
      last.delete(projectId);
    }
    return now;
  });
  kept.set(projectId, { at: Date.now(), facts });
  return facts;
}

/**
 * Reads the facts of the active project before an empty chat needs them, which takes longer than its rows may wait: when Agent mode
 * or the project comes up, when the window has the focus again and when an agent ended a turn there. No more than once a minute.
 */
export function useFactsAhead(): void {
  const projectId = useStore((st) => st.s.activeProjectId);
  const isWanted = useStore((st) => firstStepsOf(st.s.settings));
  const isAgentMode = useAppMode() === 'agent';
  useEffect(() => {
    if (projectId === null || !isWanted || !isAgentMode) return undefined;
    let timer: number | undefined;
    const ask = (): void => {
      window.clearTimeout(timer);
      if (!isWindowShown()) return;
      // What changed within the minute is read when it is over.
      const wait = keptFor(projectId);
      if (wait > 0) timer = window.setTimeout(ask, wait);
      else void readFacts(projectId);
    };
    if (keptFor(projectId) === 0) ask();
    const onFocus = (): void => {
      window.clearTimeout(timer);
      timer = window.setTimeout(ask, FOCUS_MS);
    };
    window.addEventListener('focus', onFocus);
    const offs = [onWindowShown((isShown) => { if (isShown) onFocus(); }), onTurnRefresh((target) => { if (refreshMatches(target, projectId)) ask(); })];
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', onFocus);
      for (const off of offs) off();
    };
  }, [projectId, isWanted, isAgentMode]);
}
