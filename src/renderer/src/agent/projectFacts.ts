/** What Git and the files say of a project, for the first steps of an empty chat. Only the main window may ask (`ChatHost.readFacts`). */
import type { ProjectFacts } from '../../../shared/firstSteps';
import { shortLine } from '../../../shared/agentNames';
import { visibleText } from '../dashboard/scriptText';
import { getGitProbe, refreshGitProbe } from '../git/gitProbe';

export type { ProjectFacts };

/** Opening one empty chat after another asks once. */
const KEPT_MS = 60_000;
const MAX_NAME = 40;
const MAX_COMMIT = 80;
const README = /^readme(\.(md|markdown|txt|rst|adoc))?$/i;

/** Names of files and titles of commits are texts of strangers. */
const shown = (text: string, max: number): string => visibleText(shortLine(text, max));
const nameOf = (path: string): string => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';

async function read(projectId: string): Promise<ProjectFacts | null> {
  if (!getGitProbe(projectId)) await refreshGitProbe(projectId);
  const probe = getGitProbe(projectId);
  if (!probe) return null;
  const isRepo = probe === 'repo';
  if (isRepo) {
    // The status runs the filters of the repository: opening a chat must not start a program.
    const trust = await window.mc.git.trust(projectId, { cached: true });
    if (!trust.ok || trust.data.state === 'untrusted') return null;
  }
  const [status, log, root] = await Promise.all([
    isRepo ? window.mc.git.status(projectId, {}) : null,
    isRepo ? window.mc.git.log(projectId, { skip: 0, count: 1 }) : null,
    window.mc.listProjectDirectory(projectId),
  ]);
  const commit = log?.ok ? log.data.commits[0]?.subject.trim() : undefined;
  const readme = root.ok ? root.entries.find(({ name, kind }) => kind === 'file' && README.test(name)) : undefined;
  return {
    changed: status?.ok ? status.data.files.map(({ path }) => shown(nameOf(path), MAX_NAME)).filter(Boolean) : [],
    lastCommit: commit ? shown(commit, MAX_COMMIT) : null,
    readme: readme ? shown(readme.name, MAX_NAME) : null,
  };
}

const kept = new Map<string, { at: number; facts: Promise<ProjectFacts | null> }>();

/** Null: nothing is known, or the folder is not trusted. */
export function readFacts(projectId: string): Promise<ProjectFacts | null> {
  const last = kept.get(projectId);
  if (last && Date.now() - last.at < KEPT_MS) return last.facts;
  const facts = read(projectId).catch(() => null);
  kept.set(projectId, { at: Date.now(), facts });
  return facts;
}
