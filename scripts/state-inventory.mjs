// What a user would miss from a state.json: the ids of everything they made, and what is gone between two states (an update,
// a save, a restart, a downgrade). Node built-ins and no dependencies: the CI job `update-from-1-2-8` runs it without `npm ci`.

/**
 * @typedef {{ topLevelKeys: string[], settingsKeys: string[], projects: string[], tabs: string[], cells: string[],
 *   projectFolders: string[], profiles: string[], presets: string[], snippets: string[], snippetCount: number, notes: string[],
 *   sshHosts: string[], sshIdentities: string[], dbConnections: string[] }} Inventory
 */

const list = (value) => (Array.isArray(value) ? value.filter((item) => item !== null && typeof item === 'object') : []);
const ids = (value) => list(value).filter((item) => item.id !== undefined && item.id !== null).map((item) => String(item.id)).sort();
const keys = (value) => (value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).sort() : []);

/** The inventory of a state (sorted ids; a missing or broken list counts as empty). @returns {Inventory} */
export function inventory(state) {
  const s = state ?? {};
  const tabs = list(s.projects).flatMap((project) => list(project.tabs));
  return {
    topLevelKeys: keys(s),
    settingsKeys: keys(s.settings),
    projects: ids(s.projects),
    tabs: ids(tabs),
    cells: ids(tabs.flatMap((tab) => list(tab.cells))),
    projectFolders: ids(s.projectFolders),
    profiles: ids(s.profiles),
    presets: ids(s.presets),
    snippets: ids(s.snippets),
    snippetCount: list(s.snippets).length,
    notes: ids(s.notes),
    sshHosts: ids(s.sshHosts),
    sshIdentities: ids(s.sshIdentities),
    dbConnections: ids(s.dbConnections),
  };
}

/** The entries of `before` that `after` does not hold; an id held twice has to be there twice. */
function gone(before, after) {
  const left = new Map();
  for (const id of after) left.set(id, (left.get(id) ?? 0) + 1);
  return before.filter((id) => {
    const count = left.get(id) ?? 0;
    if (count) left.set(id, count - 1);
    return !count;
  });
}

/**
 * What disappeared: `"<list>: <id>"` per entry of `before` missing from `after`, in the order of the inventory's keys. What was
 * added is fine. `snippetIdsMayChange`: 1.3.0 gives a snippet a new id when a note or another snippet holds it, so snippets
 * are compared by their number (`"snippets: 1 of 2 left"`). `only`: compares just these lists.
 */
export function missingAfter(before, after, { snippetIdsMayChange = false, only } = {}) {
  const fewer = (key) => (after.snippetCount < before.snippetCount ? [`${key}: ${after.snippetCount} of ${before.snippetCount} left`] : []);
  return Object.keys(before).filter((key) => !only || only.includes(key)).flatMap((key) => {
    // The ids already tell a lost snippet: the number is compared on its own only when it is asked for.
    if (key === 'snippetCount') return only ? fewer(key) : [];
    if (key === 'snippets' && snippetIdsMayChange) return fewer(key);
    return gone(before[key], after[key]).map((id) => `${key}: ${id}`);
  });
}
