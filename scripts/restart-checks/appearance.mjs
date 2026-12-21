// Restart check of the appearance setting (scripts/verify-restart-existing-data.mjs, plan 02 CL-2.1 and CL-2.2): a 1.2.8 seed
// has no `settings.appearance` and loads without one (absent = gap 10, comfortable density); an edit through the store saves a
// gap of 14 and the compact density, and after a quit and a restart both survive. The page follows the setting
// (renderer/appearance.ts): the computed `--cell-gap` is `10px` first and `14px` after the edit, and `html[data-density]` is
// `comfortable` first and `compact` after it.
import { waitFor } from '../tauri-app.mjs';

const js = JSON.stringify;
export const CELL_GAP = 14;
export const DENSITY = 'compact';

const stored = (page) => page.evaluate('window.__mc.useStore.getState().s.settings.appearance');
/** What the page shows: the computed --cell-gap of the document element and its data-density. */
const applied = (page) => page.evaluate(`({
  gap: getComputedStyle(document.documentElement).getPropertyValue('--cell-gap').trim(),
  density: document.documentElement.dataset.density ?? null,
})`);
const fail = (message) => { throw new Error(message); };

/** Waits until the page shows `gap` and `density`, else fails with what it shows. */
async function expectApplied(page, gap, density) {
  try {
    await waitFor(
      page,
      `getComputedStyle(document.documentElement).getPropertyValue('--cell-gap').trim() === ${js(gap)} && document.documentElement.dataset.density === ${js(density)}`,
      10000,
      `--cell-gap ${gap} and data-density ${density}`,
    );
  } catch {
    fail(`the page shows ${js(await applied(page))}, expected --cell-gap ${gap} and data-density ${density}`);
  }
}

export async function check(page, phase) {
  const a = await stored(page);
  if (phase === 'first') {
    if (a !== undefined) fail(`settings.appearance is ${js(a)} after the 1.2.8 seed loaded`);
    await expectApplied(page, '10px', 'comfortable');
    return;
  }
  if (a?.cellGap !== CELL_GAP) fail(`appearance.cellGap is ${js(a?.cellGap)}`);
  if (a?.density !== DENSITY) fail(`appearance.density is ${js(a?.density)}`);
  await expectApplied(page, `${CELL_GAP}px`, DENSITY);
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
