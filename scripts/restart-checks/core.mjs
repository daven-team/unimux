// Restart check of the core state (scripts/verify-restart-existing-data.mjs): the whole 1.2.8 seed reaches the renderer,
// both projects and the grids of the active project are on screen, and three edits (a grid name, a new snippet, the font
// size) survive a quit and a restart together with everything the seed held. The seed's notes, snippets and panel flags are
// left to library.mjs: the Library repairs repeated ids and rewrites the flags on load.
import { missingPaths } from '../restart-lib.mjs';
import { waitFor } from '../tauri-app.mjs';
import { tid } from '../testids.mjs';

const js = JSON.stringify;
export const RENAMED_GRID = 'Renamed after restart';
export const ADDED_SNIPPET = 'Added after restart';
export const FONT_SIZE = 15;

const state = (page) => page.evaluate('window.__mc.useStore.getState().s');
const fail = (message) => { throw new Error(message); };
const listed = (problems) => `${problems.slice(0, 8).join(', ')}${problems.length > 8 ? ` and ${problems.length - 8} more` : ''}`;

/** The part of the seed this check owns (library.mjs checks the rest). */
function coreSeed(seed) {
  const { notes, snippets, snippetsOpen, notesOpen, ...rest } = seed;
  return rest;
}

/** The seed with the three edits of `edit` in place (the new snippet is checked on its own). */
function editedSeed(seed) {
  const want = structuredClone(coreSeed(seed));
  want.projects[0].tabs[1].name = RENAMED_GRID;
  want.settings.fontSize = FONT_SIZE;
  return want;
}

/** Both projects in the Projects panel (opened when another panel is shown). */
async function projectsShown(page) {
  const item = (p) => tid(`project-item-${p.id}`);
  const tile = tid('rail-tile-projects');
  if (!(await page.evaluate(`!!document.querySelector(${js(item(page.seed.projects[0]))})`))) {
    const opened = await page.evaluate(`document.querySelector(${js(tile)})?.getAttribute('aria-selected') === 'true'`);
    if (!opened) await page.evaluate(`document.querySelector(${js(tile)})?.click()`);
  }
  for (const p of page.seed.projects) await waitFor(page, `!!document.querySelector(${js(item(p))})`, 15000, `project-item-${p.id}`);
}

export async function check(page, phase) {
  const s = await state(page);
  const want = phase === 'first' ? coreSeed(page.seed) : editedSeed(page.seed);
  const problems = missingPaths(want, s);
  if (problems.length) fail(`the state lost or changed: ${listed(problems)}`);
  if (phase === 'afterEdit') {
    const grid = s.projects.find((p) => p.id === page.seed.projects[0].id)?.tabs.find((t) => t.id === page.seed.projects[0].tabs[1].id);
    if (grid?.name !== RENAMED_GRID) fail(`grid 2 of project A is named ${js(grid?.name)}`);
    if (!s.snippets.some((x) => x.name === ADDED_SNIPPET)) fail(`no snippet ${js(ADDED_SNIPPET)}`);
    if (s.settings.fontSize !== FONT_SIZE) fail(`fontSize is ${s.settings.fontSize}`);
  }
  await projectsShown(page);
  const active = s.projects.find((p) => p.id === s.activeProjectId) ?? fail(`no active project (${s.activeProjectId})`);
  for (const t of active.tabs) await waitFor(page, `!!document.querySelector(${js(tid(`workspace-tab-${t.id}`))})`, 15000, `workspace-tab-${t.id}`);
}

export async function edit(page) {
  const tabId = page.seed.projects[0].tabs[1].id;
  await page.evaluate(`window.__mc.useStore.getState().update((s) => ({
    ...s,
    projects: s.projects.map((p) => (p.id === ${js(page.seed.projects[0].id)} ? { ...p, tabs: p.tabs.map((t) => (t.id === ${js(tabId)} ? { ...t, name: ${js(RENAMED_GRID)} } : t)) } : p)),
    snippets: [...s.snippets, { id: crypto.randomUUID(), name: ${js(ADDED_SNIPPET)}, text: 'echo restart', autoSend: false }],
    settings: { ...s.settings, fontSize: ${FONT_SIZE} },
  }))`);
  await waitFor(page, `(() => { const s = window.__mc.useStore.getState().s; return s.settings.fontSize === ${FONT_SIZE} && s.snippets.some((x) => x.name === ${js(ADDED_SNIPPET)}); })()`, 10000, 'the edits in the store');
}
