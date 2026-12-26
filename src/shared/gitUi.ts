// Small pieces of the Git panel that its components share (labels and classes of the status letters, path pieces, refs).
import type { MessageKey, MessageParams } from './i18n';
import { polishPlural } from './teamPanel';
import type { DiffLine, GitFileChange, GitRef, GitStatus } from './git';

export const newRequestId = (): string => crypto.randomUUID();

export const baseName = (path: string): string => path.replace(/\/+$/, '').split('/').pop() || path;
export const dirName = (path: string): string => {
  const parts = path.replace(/\/+$/, '').split('/');
  parts.pop();
  return parts.length ? `${parts.join('/')}/` : '';
};

export interface Letter { letter: string; cls: string; title: MessageKey }

/** The letter shown for one side (index or work tree) of a change. */
export function letterOf(code: string): Letter {
  switch (code) {
    case 'A': return { letter: 'A', cls: 'add', title: 'Dodany' };
    case 'D': return { letter: 'D', cls: 'del', title: 'Usunięty' };
    case 'R': return { letter: 'R', cls: 'ren', title: 'Przeniesiony lub przemianowany' };
    case 'C': return { letter: 'C', cls: 'ren', title: 'Skopiowany' };
    case 'T': return { letter: 'T', cls: 'mod', title: 'Zmieniony typ pliku' };
    case '?': return { letter: 'U', cls: 'add', title: 'Nieśledzony' };
    default: return { letter: 'M', cls: 'mod', title: 'Zmodyfikowany' };
  }
}

export const CONFLICT_LETTER: Letter = { letter: '!', cls: 'del', title: 'Konflikt scalania' };

export type ChangeGroup = 'conflict' | 'staged' | 'changed';

/** The rows of the Changes section: what the commit takes, and what it does not (a new file too: its letter says so). A file with both shows up in both. */
export function groupChanges(files: readonly GitFileChange[]): Record<ChangeGroup, GitFileChange[]> {
  const groups: Record<ChangeGroup, GitFileChange[]> = { conflict: [], staged: [], changed: [] };
  for (const file of files) {
    if (file.conflict) groups.conflict.push(file);
    else {
      if (file.staged) groups.staged.push(file);
      if (file.unstaged || file.untracked) groups.changed.push(file);
    }
  }
  return groups;
}

/** Refs worth a chip next to a commit: the checked out branch first, then other branches, tags, remote branches. */
export function chipRefs(refs: readonly GitRef[], max = 3): { shown: GitRef[]; more: number } {
  const rank = (ref: GitRef): number => (ref.kind === 'head' ? 0 : ref.current ? 1 : ref.kind === 'branch' ? 2 : ref.kind === 'tag' ? 3 : 4);
  const sorted = [...refs].sort((a, b) => rank(a) - rank(b));
  return { shown: sorted.slice(0, max), more: Math.max(0, sorted.length - max) };
}

/** Whether the Commit button has anything to work with: staged files, or changes it can stage (conflicts alone cannot be committed). */
export const hasCommittable = (groups: Record<ChangeGroup, readonly GitFileChange[]>): boolean =>
  groups.staged.length + groups.changed.length > 0;

/**
 * What the Commit button (and its shortcut) does now: `conflicts` to resolve first (git refuses a commit with unmerged files, and
 * adding everything would mark them resolved with their conflict markers inside), `nothing` to commit, `ask` for a message first,
 * `stage-all` (nothing is staged yet: offer to add every change and commit them together, as Cursor does) or `commit` what is staged.
 */
export type CommitPlan = 'conflicts' | 'nothing' | 'ask' | 'stage-all' | 'commit';
export function commitPlan(message: string, groups: Record<ChangeGroup, readonly GitFileChange[]>): CommitPlan {
  if (groups.conflict.length) return 'conflicts';
  if (!hasCommittable(groups)) return 'nothing';
  if (!message.trim()) return 'ask';
  return groups.staged.length ? 'commit' : 'stage-all';
}

export type ChangesView = 'list' | 'tree';
export type ChangesSort = 'name' | 'path' | 'status';

const STATUS_ORDER = '!MARDTCU';
const byText = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/** The files of one group in the chosen order; `letterOf` says which status letter a file shows in that group. */
export function sortChanges(files: readonly GitFileChange[], sort: ChangesSort, letterOf: (file: GitFileChange) => string): GitFileChange[] {
  const rank = (file: GitFileChange): number => { const i = STATUS_ORDER.indexOf(letterOf(file)); return i < 0 ? STATUS_ORDER.length : i; };
  return [...files].sort((a, b) => {
    if (sort === 'name') return byText(baseName(a.path), baseName(b.path)) || byText(a.path, b.path);
    if (sort === 'status') return rank(a) - rank(b) || byText(a.path, b.path);
    return byText(a.path, b.path);
  });
}

export interface ChangeNode { name: string; path: string; file?: GitFileChange; children: ChangeNode[] }

/** The files of one group as folders and files: folders first, everything by name (a folder entry like "build/" stays a leaf). */
export function buildChangeTree(files: readonly GitFileChange[]): ChangeNode[] {
  const root: ChangeNode = { name: '', path: '', children: [] };
  for (const file of files) {
    const parts = file.path.replace(/\/+$/, '').split('/');
    let node = root;
    parts.forEach((part, index) => {
      const path = parts.slice(0, index + 1).join('/');
      const leaf = index === parts.length - 1;
      let next = leaf ? undefined : node.children.find((child) => !child.file && child.name === part);
      if (!next) { next = { name: part, path, children: [], ...(leaf ? { file } : {}) }; node.children.push(next); }
      node = next;
    });
  }
  const order = (nodes: ChangeNode[]): void => {
    nodes.sort((a, b) => Number(!!a.file) - Number(!!b.file) || byText(a.name, b.name));
    nodes.forEach((node) => order(node.children));
  };
  order(root.children);
  return root.children;
}

type Tr = (key: MessageKey, params?: MessageParams) => string;
type SyncStatus = Pick<GitStatus, 'upstream' | 'ahead' | 'behind' | 'push'>;

export type SyncStep = 'look' | 'pull' | 'push';
/**
 * What the one button "Synchronizuj" does: takes what is new there, then sends what is new here (always after its question; a
 * branch that is not there yet too). With nothing known to be new it only looks.
 */
export function syncPlan({ upstream, ahead, behind, push }: SyncStatus): SyncStep[] {
  const steps: SyncStep[] = [];
  if (upstream && behind > 0) steps.push('pull');
  if (push && (ahead > 0 || push.setUpstream)) steps.push('push');
  return steps.length ? steps : ['look'];
}

/** What there is to do, in words; null when nothing new is known. */
export function syncText(tr: Tr, status: SyncStatus): string | null {
  const { ahead, behind } = status;
  const steps = syncPlan(status);
  const isPull = steps.includes('pull');
  if (isPull && ahead > 0 && steps.includes('push')) return tr('Pobierz {behind}, wyślij {ahead}', { behind, ahead });
  if (isPull) return tr('Pobierz {behind}', { behind });
  if (!steps.includes('push')) return null;
  return ahead > 0 ? tr('Wyślij {ahead}', { ahead }) : tr('Wyślij gałąź');
}

/**
 * The question before every push: how many commits, from which branch and where to. `merged`: unimux has just made one of them to
 * join both sides; the title counts the ones of the user, as the button did, and the body names that one.
 */
export function pushQuestion(tr: Tr, status: Pick<GitStatus, 'branch' | 'ahead'>, target: { remote: string; branch: string; url: string }, merged = false): { title: string; body: string } {
  const count: Record<ReturnType<typeof polishPlural>, MessageKey> = { one: 'Wysłać 1 commit?', few: 'Wysłać {n} commity?', many: 'Wysłać {n} commitów?' };
  const own = merged && status.ahead > 1 ? status.ahead - 1 : status.ahead;
  return {
    title: own ? tr(count[polishPlural(own)], { n: own }) : tr('Wysłać gałąź?'),
    body: (own < status.ahead ? `${tr('Razem z nimi idzie nowy commit, który łączy obie strony.')}\n` : '') + tr('Gałąź {branch} trafi do {target} ({url}).', { branch: status.branch ?? '', target: `${target.remote}/${target.branch}`, url: target.url }),
  };
}

/** The first line of every change of a diff (added and removed lines that follow each other are one change). */
export function changeStarts(lines: readonly Pick<DiffLine, 'kind'>[]): number[] {
  const isChange = (line?: Pick<DiffLine, 'kind'>): boolean => line?.kind === 'add' || line?.kind === 'del';
  return lines.flatMap((line, i) => (isChange(line) && !isChange(lines[i - 1]) ? [i] : []));
}
