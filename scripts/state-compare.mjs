// What changed in the user's own data between two states of the app (scripts/verify-real-data-upgrade.mjs): every value of the
// state from before must still be there, except the few that a start of 1.3.0 rewrites on purpose. scripts/state-inventory.mjs
// says what is gone from the main lists; this says what is still there and different. No dependencies.

const list = (value) => (Array.isArray(value) ? value.filter((item) => item !== null && typeof item === 'object') : []);
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const without = (item, ...keys) => Object.fromEntries(Object.entries(item).filter(([key]) => !keys.includes(key)));
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** `got` holds everything of `want`: extra fields are fine (a newer version adds them), extra or moved list items are not. */
export function holds(want, got) {
  if (Array.isArray(want)) return Array.isArray(got) && got.length === want.length && want.every((item, i) => holds(item, got[i]));
  if (isRecord(want)) return isRecord(got) && Object.entries(want).every(([key, value]) => Object.hasOwn(got, key) && holds(value, got[key]));
  return Object.is(want, got) || want === got;
}

/** A cell as a start leaves it: the shell of its old terminal and the notices to an old agent are gone. */
function startedCell(cell, cliOf) {
  const out = without(cell, 'shell');
  // A conversation of another CLI than the one of the cell's profile is not resumed.
  if (cell.session && cell.session.cli !== cliOf(cell.profileId)) delete out.session;
  if (cell.promptQueue) {
    const items = list(cell.promptQueue.items).filter((item) => item.auto !== true);
    if (items.length) out.promptQueue = { ...cell.promptQueue, items };
    else delete out.promptQueue;
  }
  return out;
}

/**
 * The entries of `before` that are different in `after`: `"<list>: <id>"`, `"settings: <key>"`, `"state: <key>"`, and
 * `"<list>: order"` when the ones still there changed places. `now`: when `after` was read.
 */
export function changedAfter(before, after, now = Date.now()) {
  const out = [];
  const b = before ?? {};
  const a = after ?? {};
  // A cell whose profile is gone starts as a plain shell (getProfile in src/shared/state.ts).
  const profiles = new Map(list(b.profiles).map((p) => [p.id, p.cli]));
  const cliOf = (id) => profiles.get(id) ?? 'shell';

  /** Items with the same id, in turn when an id is there twice. `lost`: an item that is gone counts (its list has no inventory). */
  const compare = (name, want, got, { clean = (item) => item, lost = () => false } = {}) => {
    const left = new Map();
    list(got).forEach((item, at) => left.set(String(item.id), [...(left.get(String(item.id)) ?? []), [item, at]]));
    let last = -1;
    let moved = false;
    for (const item of list(want)) {
      const [found, at] = left.get(String(item.id))?.shift() ?? [];
      if (!found) { if (lost(item)) out.push(`${name}: ${item.id}`); continue; }
      if (at < last) moved = true;
      last = Math.max(last, at);
      if (!holds(clean(item), clean(found))) out.push(`${name}: ${item.id}`);
    }
    if (moved) out.push(`${name}: order`);
  };

  compare('projects', b.projects, a.projects, { clean: (p) => without(p, 'tabs', 'archive') });
  const projectNow = new Map(list(a.projects).map((p) => [p.id, p]));
  for (const project of list(b.projects)) {
    const got = projectNow.get(project.id);
    if (!got) continue;
    compare('tabs', project.tabs, got.tabs, { clean: (t) => without(t, 'cells') });
    const tabNow = new Map(list(got.tabs).map((t) => [t.id, t]));
    for (const tab of list(project.tabs)) compare('cells', tab.cells, tabNow.get(tab.id)?.cells, { clean: (c) => startedCell(c, cliOf) });
    compare('archive', project.archive, got.archive, { clean: (t) => ({ ...t, cells: list(t.cells).map((c) => startedCell(c, cliOf)) }), lost: () => true });
  }
  for (const name of ['projectFolders', 'profiles', 'presets', 'notes', 'sshHosts', 'sshIdentities', 'dbConnections']) compare(name, b[name], a[name]);
  // Where a detached window opens depends on the screens of this run.
  compare('detachedWindows', b.detachedWindows, a.detachedWindows, { clean: (w) => without(w, 'bounds', 'displayId', 'maximized'), lost: () => true });

  // 1.3.0 gives a snippet a new id when a note or another snippet has it: the place in the list says which one it was.
  const snippets = list(a.snippets);
  if (snippets.length === list(b.snippets).length) list(b.snippets).forEach((s, i) => { if (!holds(without(s, 'id'), snippets[i])) out.push(`snippets: ${s.id}`); });

  // Finished tasks and read messages go after 7 days, activity beyond the newest 200 entries. An open task whose agent is in
  // no grid of its project is cancelled at the start.
  const old = (at) => now - at > RETENTION_MS;
  const team = b.automation ?? {};
  const agents = new Set(list(b.projects).flatMap((p) => list(p.tabs).flatMap((t) => list(t.cells).map((c) => `${p.id}/${c.id}`))));
  const orphan = (t) => !['completed', 'cancelled'].includes(t.status) && !agents.has(`${t.projectId}/${t.cellId}`);
  const orphans = new Set(list(team.tasks).filter(orphan).map((t) => t.id));
  compare('tasks', team.tasks, a.automation?.tasks, {
    clean: (t) => (orphans.has(t.id) ? without(t, 'status', 'updatedAt', 'cancelReason') : t),
    lost: (t) => !(['completed', 'cancelled'].includes(t.status) && old(t.updatedAt)),
  });
  compare('messages', team.messages, a.automation?.messages, { lost: (m) => !(m.readAt !== undefined && old(m.readAt)) });
  compare('events', team.events, a.automation?.events);
  if (team.paused !== undefined && team.paused !== a.automation?.paused) out.push('state: automation.paused');

  for (const [key, value] of Object.entries(b.settings ?? {})) if (!holds(value, a.settings?.[key])) out.push(`settings: ${key}`);

  // Closed file tabs leave the strip; what stays keeps its order.
  if (b.workspaceOrder) {
    const strip = new Set(a.workspaceOrder ?? []);
    const grids = (order) => (order ?? []).filter((key) => String(key).startsWith('grid:'));
    const kept = grids(b.workspaceOrder).filter((key) => strip.has(key));
    if (!holds(kept, grids(a.workspaceOrder).filter((key) => kept.includes(key)))) out.push('state: workspaceOrder');
  }
  // 1.3.0 has one Library in the place of the Snippets and Notes panels, open when one of them was.
  const libraryOpen = typeof b.libraryOpen === 'boolean' ? b.libraryOpen : b.snippetsOpen !== false || b.notesOpen === true;
  if (a.libraryOpen !== libraryOpen) out.push('state: libraryOpen');
  // `newer` is only in the file: the copy of what older versions leave out (`unimux-state/src/older.rs`).
  const compared = ['newer', 'automation', 'projects', 'projectFolders', 'profiles', 'presets', 'notes', 'snippets', 'sshHosts', 'sshIdentities', 'dbConnections',
    'detachedWindows', 'settings', 'workspaceOrder', 'libraryOpen', 'snippetsOpen', 'notesOpen'];
  for (const [key, value] of Object.entries(b)) if (!compared.includes(key) && !holds(value, a[key])) out.push(`state: ${key}`);
  return out;
}
