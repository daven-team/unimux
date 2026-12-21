// Restart check of the appearance setting (scripts/verify-restart-existing-data.mjs, plan 02 CL-2.1): a 1.2.8 seed has no
// `settings.appearance` and loads without one (absent = gap 10, comfortable density); an edit through the store saves a gap of
// 14 and the compact density, and after a quit and a restart both survive. Until CL-2.2 applies the setting to the page this
// checks the stored value only; CL-2.2 adds the computed `--cell-gap` (`10px` first, `14px` after the edit) and
// `html[data-density="compact"]`.
import { waitFor } from '../tauri-app.mjs';

const js = JSON.stringify;
export const CELL_GAP = 14;
export const DENSITY = 'compact';

const stored = (page) => page.evaluate('window.__mc.useStore.getState().s.settings.appearance');
const fail = (message) => { throw new Error(message); };

export async function check(page, phase) {
  const a = await stored(page);
  if (phase === 'first') {
    if (a !== undefined) fail(`settings.appearance is ${js(a)} after the 1.2.8 seed loaded`);
    return;
  }
  if (a?.cellGap !== CELL_GAP) fail(`appearance.cellGap is ${js(a?.cellGap)}`);
  if (a?.density !== DENSITY) fail(`appearance.density is ${js(a?.density)}`);
}

export async function edit(page) {
  await page.evaluate(`window.__mc.useStore.getState().update((s) => ({
    ...s,
    settings: { ...s.settings, appearance: { cellGap: ${CELL_GAP}, density: ${js(DENSITY)} } },
  }))`);
  await waitFor(
    page,
    `(() => { const a = window.__mc.useStore.getState().s.settings.appearance; return a?.cellGap === ${CELL_GAP} && a?.density === ${js(DENSITY)}; })()`,
    10000,
    'the appearance edit in the store',
  );
}
