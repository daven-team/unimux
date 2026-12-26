/** Keep surviving cards in their saved order and append newly opened cards. */
export function workspaceOrder(saved: string[], available: string[]): string[] {
  const present = new Set(available);
  return [...new Set([...saved.filter((id) => present.has(id)), ...available])];
}

export function reorderWorkspace(order: string[], source: string, target: string, after: boolean): string[] {
  if (source === target || !order.includes(source) || !order.includes(target)) return order;
  const next = order.filter((id) => id !== source);
  next.splice(next.indexOf(target) + Number(after), 0, source);
  return next;
}

/** The strip key of the form of a new thing. Such a tab is at the end of the strip and never in the stored order. */
export const formTabKey = (kind: string): string => `form:${kind}`;

/** The strip key of the SFTP tab: at the end of the strip like the forms, and never stored. */
export const SFTP_TAB = 'sftp';

/**
 * Which workspace tab is shown: Settings above the form of a new thing above SFTP above a file above the grid. A page of the rail is no tab of the strip:
 * while one is in front no strip tab is, so the shortcuts never close the grid or file behind it.
 */
export function activeWorkspaceKey(s: { settingsActive: boolean; pageActive: boolean; form?: string | null; sftpActive?: boolean; fileId: string | null; gridId: string | null }): string | null {
  if (s.settingsActive) return 'settings';
  if (s.pageActive) return null;
  if (s.form) return formTabKey(s.form);
  if (s.sftpActive) return SFTP_TAB;
  if (s.fileId) return `file:${s.fileId}`;
  return s.gridId ? `grid:${s.gridId}` : null;
}

// ── 1.0.0: one strip for all projects ───────────────────────────────────────
// The strip holds the open grids of every project, the file tabs and Settings in one global order that lives in state.json
// (`AppState.workspaceOrder`). Keys: 'settings', `grid:<tabId>` (tab ids are UUIDs, unique across projects) and
// `file:<documentId>`. File tabs are not in AppState, so the state keeps their keys and the renderer drops closed ones.
// Up to 1.0.3 the SSH view had a tab too ('ssh'); a saved 'ssh' key is dropped when the order is read.

export const WORKSPACE_ORDER_LIMIT = 1000;
const KEY_MAX = 4096;

const isFixedKey = (key: string): boolean => key === 'settings';
export const isGridKey = (key: string): boolean => key.startsWith('grid:');

/** The stored order, repaired: strings of a known kind, grids that still exist, no duplicates. Absent stays absent (migration). */
export function normalizeWorkspaceOrder(raw: unknown, gridIds: ReadonlySet<string>): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const key of raw) {
    if (typeof key !== 'string' || key.length > KEY_MAX || seen.has(key)) continue;
    const ok = isFixedKey(key) || (isGridKey(key) && gridIds.has(key.slice(5))) || (key.startsWith('file:') && key.length > 5);
    if (!ok) continue;
    seen.add(key);
    out.push(key);
    if (out.length >= WORKSPACE_ORDER_LIMIT) break;
  }
  return out;
}

/**
 * One global order from the per-project orders of 0.9.x (localStorage `mc-workspace-order-v1`, keyed by project id): the
 * projects in their sidebar order, each with its saved order and then its grids the saved order did not know.
 */
export function migrateWorkspaceOrders(legacy: unknown, projects: ReadonlyArray<{ id: string; tabs: ReadonlyArray<{ id: string }> }>): string[] {
  const saved = legacy && typeof legacy === 'object' && !Array.isArray(legacy) ? legacy as Record<string, unknown> : {};
  const out: string[] = [];
  for (const p of projects) {
    const own = Array.isArray(saved[p.id]) ? (saved[p.id] as unknown[]).filter((key): key is string => typeof key === 'string') : [];
    out.push(...own, ...p.tabs.map((t) => `grid:${t.id}`));
  }
  return normalizeWorkspaceOrder(out, new Set(projects.flatMap((p) => p.tabs.map((t) => t.id)))) ?? [];
}

/**
 * The order with what is open now: surviving keys keep their place, closed ones are dropped. New grids and file tabs go right
 * after `anchor` (the tab that was in front when they were opened, like VS Code), Settings at the end.
 */
export function mergeWorkspaceOrder(saved: readonly string[], available: readonly string[], anchor: string | null): string[] {
  const present = new Set(available);
  const kept = [...new Set(saved.filter((key) => present.has(key)))];
  const known = new Set(kept);
  const fresh = [...new Set(available.filter((key) => !known.has(key)))];
  const opened = fresh.filter((key) => !isFixedKey(key));
  const others = fresh.filter(isFixedKey);
  const at = anchor ? kept.indexOf(anchor) : -1;
  const out = at < 0 ? [...kept, ...opened] : [...kept.slice(0, at + 1), ...opened, ...kept.slice(at + 1)];
  return [...out, ...others];
}

/** The tab after (or before) the one in front, wrapping around; null when there is nothing to move to. */
export function stepWorkspace(shown: readonly string[], active: string | null, dir: 1 | -1): string | null {
  if (!shown.length) return null;
  const at = active ? shown.indexOf(active) : -1;
  if (at < 0) return dir === 1 ? shown[0] : shown[shown.length - 1];
  if (shown.length < 2) return null;
  return shown[(at + dir + shown.length) % shown.length];
}

export const sameOrder = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean =>
  !!a && !!b && a.length === b.length && a.every((key, i) => key === b[i]);

/** Grid tab texts: a grid whose name is also used by a grid of another project gets its project name as a prefix. */
export function gridTabLabels(projects: ReadonlyArray<{ id: string; name: string; tabs: ReadonlyArray<{ id: string; name: string }> }>): Map<string, string> {
  const owners = new Map<string, Set<string>>();
  for (const p of projects) for (const t of p.tabs) owners.set(t.name, (owners.get(t.name) ?? new Set<string>()).add(p.id));
  const labels = new Map<string, string>();
  for (const p of projects) for (const t of p.tabs) labels.set(t.id, (owners.get(t.name)?.size ?? 0) > 1 ? `${p.name} · ${t.name}` : t.name);
  return labels;
}

/** Entries of the "all tabs" menu: tabs outside the projects first, then one group per project (in the sidebar order). */
export function groupWorkspaceKeys(shown: readonly string[], projectOf: (key: string) => string | null, projectIds: readonly string[]): Array<{ projectId: string | null; keys: string[] }> {
  const groups = new Map<string | null, string[]>();
  for (const key of shown) {
    const id = projectOf(key);
    groups.set(id, [...(groups.get(id) ?? []), key]);
  }
  return [null, ...projectIds].filter((id) => groups.has(id)).map((id) => ({ projectId: id, keys: groups.get(id)! }));
}

export type WorkspaceTarget = { kind: 'settings' } | { kind: 'sftp' } | { kind: 'file'; id: string } | { kind: 'grid'; id: string } | { kind: 'form'; id: string };

/** What a strip key stands for (what Mod+Shift+W, a click or Mod+Tab acts on); null for an unknown key (also the old 'ssh'). */
export function parseWorkspaceKey(key: string): WorkspaceTarget | null {
  if (key === 'settings' || key === SFTP_TAB) return { kind: key };
  if (key.startsWith('file:') && key.length > 5) return { kind: 'file', id: key.slice(5) };
  if (isGridKey(key) && key.length > 5) return { kind: 'grid', id: key.slice(5) };
  if (key.startsWith('form:') && key.length > 5) return { kind: 'form', id: key.slice(5) };
  return null;
}

export interface StripInput {
  settingsOpen: boolean;
  projects: ReadonlyArray<{ id: string; tabs: ReadonlyArray<{ id: string }> }>;
  files: ReadonlyArray<{ id: string; projectId: string }>;
}

/**
 * The keys of everything the strip holds (in no particular order): Settings, the grids of every project and the file tabs of
 * every project and outside the projects (A1: one strip for all projects).
 */
export function stripKeys(input: StripInput): string[] {
  return [
    ...(input.settingsOpen ? ['settings'] : []),
    ...input.projects.flatMap((p) => p.tabs.map((t) => `grid:${t.id}`)),
    ...input.files.map((f) => `file:${f.id}`),
  ];
}

// ── 1.0.4: the strip of all projects or of the active one ──────────────────
/** 'all': the strip shows the tabs of every project (1.0.0); 'project': only those of the active project (Settings > App). */
export type StripScope = 'all' | 'project';
export const STRIP_SCOPES: readonly StripScope[] = ['all', 'project'];
export const DEFAULT_STRIP_SCOPE: StripScope = 'all';
export const normalizeStripScope = (raw: unknown): StripScope => (STRIP_SCOPES as readonly unknown[]).includes(raw) ? raw as StripScope : DEFAULT_STRIP_SCOPE;

/** The project a strip key belongs to: a grid's project, a file's project; null for Settings and tabs outside the projects. */
export function stripKeyOwner(input: Omit<StripInput, 'settingsOpen'>): (key: string) => string | null {
  const owners = new Map<string, string>();
  for (const p of input.projects) for (const t of p.tabs) owners.set(`grid:${t.id}`, p.id);
  for (const f of input.files) if (f.projectId) owners.set(`file:${f.id}`, f.projectId);
  return (key) => owners.get(key) ?? null;
}

/**
 * The tabs the strip shows, in the order: all of them, or (scope 'project') the grids and files of the active project and what
 * belongs to no project (Settings, files outside the projects, database and Redis tabs). Only a view: the saved order keeps
 * every tab, so switching back to 'all' (or to another project) finds the tabs where they were.
 */
export function scopeWorkspaceKeys(order: readonly string[], scope: StripScope, activeProjectId: string | null, ownerOf: (key: string) => string | null): string[] {
  if (scope !== 'project') return [...order];
  return order.filter((key) => { const owner = ownerOf(key); return owner === null || owner === activeProjectId; });
}

/** The tab that comes to the front when `key` (the tab in front) closes: its right neighbour, else its left one. */
export function neighbourAfterClose(shown: readonly string[], key: string): string | null {
  const at = shown.indexOf(key);
  if (at < 0) return null;
  return shown[at + 1] ?? shown[at - 1] ?? null;
}

/** Project tabs sorted by the strip order (the sidebar lists a project's grids, its "last 3" follow the strip). */
export function sortTabsByOrder<T extends { id: string }>(tabs: readonly T[], order: readonly string[]): T[] {
  const at = (t: T) => { const i = order.indexOf(`grid:${t.id}`); return i < 0 ? Number.MAX_SAFE_INTEGER : i; };
  return [...tabs].sort((a, b) => at(a) - at(b));
}

/** Every project's `tabs` in the strip order; the same array (and the same projects) when nothing moves. */
export function syncTabsToOrder<P extends { tabs: ReadonlyArray<{ id: string }> }>(projects: P[], order: readonly string[]): P[] {
  let changed = false;
  const next = projects.map((p) => {
    const tabs = sortTabsByOrder(p.tabs, order);
    if (tabs.every((t, i) => t === p.tabs[i])) return p;
    changed = true;
    return { ...p, tabs };
  });
  return changed ? next : projects;
}
