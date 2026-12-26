// Restart check of the providers (scripts/verify-restart-existing-data.mjs, plan 04 PR-4d): a 1.2.8 seed keeps its Claude and
// Codex profiles and cells, gets no provider settings or profiles of its own accord, and Settings > Dostawcy lists every
// provider with Claude as the default. Stand-ins of both are installed, so either can be the default. The edit turns Gemini on
// ("Użyj": its stand-in is on the disk), gives Claude a plain variable and makes Codex the default provider; it also saves settings and a profile of a
// provider this build does not know, as a newer version would. After a quit and a restart all of it holds, and state.json still
// has version 1 and every key of the seed.
import { copyFileSync, readFileSync } from 'node:fs';
import { extname, dirname, join } from 'node:path';
import { standInClis } from '../app-env.mjs';
import { missingPaths } from '../restart-lib.mjs';
import { ROOT } from '../real-app.mjs';
import { readText, waitFor } from '../tauri-app.mjs';
import { tid } from '../testids.mjs';

const js = JSON.stringify;
const CLAUDE_ENV = { name: 'RESTART_CHECK', value: '1' };
/** A provider of a later version. */
const UNKNOWN = 'future-cli';
const UNKNOWN_PROFILE = { id: UNKNOWN, name: 'Future CLI', cli: UNKNOWN, args: '', color: '#7a7a7a' };
const REGISTRY = join(ROOT, 'src-tauri', 'crates', 'unimux-providers', 'registry.json');

const fail = (message) => { throw new Error(message); };
const state = (page) => page.evaluate('window.__mc.useStore.getState().s');
const present = (page, id) => waitFor(page, `!!document.querySelector(${js(tid(id))})`, 15000, id);
const press = (page, id) => page.evaluate(`(document.querySelector(${js(tid(id))}).click(), true)`);
/** In use: a row of "Twoi dostawcy", not a tile below them. */
const isInUse = (id) => `!!document.querySelector(${js(`[data-settings-row="providers.connected"] ${tid(`provider-row-${id}`)}`)})`;

/** Runs `fn` on the Providers page and leaves the settings again: the other checks need the main window. */
async function onProvidersPage(page, fn) {
  await present(page, 'titlebar-settings');
  await press(page, 'titlebar-settings');
  await present(page, 'settings-section-providers');
  await press(page, 'settings-section-providers');
  await present(page, 'provider-row-gemini');
  try {
    await fn();
  } finally {
    await page.evaluate('(window.__mc.useStore.getState().setUi({ settingsActive: false, settingsTabOpen: false }), true)');
  }
}

/** The Claude and Codex profiles of the seed, exactly, and the cells that use them (a started cell may know more). */
function claudeAndCodexKept(seed, s) {
  const profiles = seed.profiles.filter((p) => p.cli === 'claude' || p.cli === 'codex');
  for (const want of profiles) {
    const got = s.profiles.find((p) => p.id === want.id) ?? fail(`the profile ${want.id} is gone`);
    const changed = [...missingPaths(want, got), ...missingPaths(got, want)];
    if (changed.length) fail(`the profile ${want.id} changed: ${changed.join(', ')}`);
  }
  const ids = new Set(profiles.map((p) => p.id));
  const cellsOf = (from) => from.projects.flatMap((p) => p.tabs.flatMap((t) => t.cells));
  const now = cellsOf(s);
  for (const want of cellsOf(seed).filter((c) => ids.has(c.profileId))) {
    const changed = missingPaths(want, now.find((c) => c.id === want.id) ?? {});
    if (changed.length) fail(`the cell ${want.id} lost or changed ${changed.join(', ')}`);
  }
}

/** Rows of every built-in provider, with the names of Claude and Codex, and the default provider. */
async function pageLists(page, defaultProvider) {
  const { providers } = JSON.parse(readFileSync(REGISTRY, 'utf8'));
  for (const { id, displayName } of providers) {
    const text = await page.evaluate(`document.querySelector(${js(tid(`provider-row-${id}`))})?.textContent ?? null`);
    if (!text?.includes(displayName)) fail(`provider-row-${id} shows ${js(text)}, expected ${displayName}`);
  }
  const chosen = await page.evaluate(`document.querySelector('[data-settings-row="providers.default"]')?.textContent.trim() ?? null`);
  const expected = providers.find((p) => p.id === defaultProvider).displayName;
  if (!chosen?.includes(expected)) fail(`the default provider is ${js(chosen)}, expected ${expected}`);
}

/** Claude and Codex are installed, and a Gemini nobody asked for. */
export const prepare = ({ home }) => {
  const env = standInClis(home);
  const gemini = join(dirname(env.UNIMUX_CODEX_PATH), `gemini${extname(env.UNIMUX_CODEX_PATH)}`);
  copyFileSync(env.UNIMUX_CODEX_PATH, gemini);
  return { ...env, UNIMUX_GEMINI_PATH: gemini };
};

export async function check(page, phase) {
  const s = await state(page);
  claudeAndCodexKept(page.seed, s);
  const { providers, defaultProvider, customProviders, endpoints } = s.settings;
  if (phase === 'first') {
    const own = Object.entries({ providers, defaultProvider, customProviders, endpoints }).filter(([, value]) => value !== undefined);
    if (own.length) fail(`provider settings after the 1.2.8 seed loaded: ${js(Object.fromEntries(own))}`);
    if (s.profiles.length !== page.seed.profiles.length) fail(`profiles: ${s.profiles.map((p) => p.id).join(', ')}`);
    await onProvidersPage(page, async () => {
      await pageLists(page, 'claude');
      if (await page.evaluate(isInUse('gemini'))) fail('Gemini is on without being asked for');
      await present(page, 'provider-use-gemini');
    });
    return;
  }

  if (providers?.gemini?.enabled !== true) fail(`settings.providers.gemini is ${js(providers?.gemini)}`);
  if (!s.profiles.some((p) => p.cli === 'gemini')) fail('the Gemini profile is gone');
  if (!providers.claude?.env?.some((e) => e.name === CLAUDE_ENV.name && e.value === CLAUDE_ENV.value)) fail(`settings.providers.claude is ${js(providers.claude)}`);
  if (defaultProvider !== 'codex') fail(`settings.defaultProvider is ${js(defaultProvider)}`);
  if (providers[UNKNOWN]?.enabled !== true) fail(`settings.providers.${UNKNOWN} is ${js(providers[UNKNOWN])}`);
  const profile = s.profiles.find((p) => p.id === UNKNOWN);
  if (profile?.cli !== UNKNOWN) fail(`the profile of ${UNKNOWN} is ${js(profile)}`);

  const saved = JSON.parse(readText(join(page.dataDir, 'state.json')));
  if (saved.version !== 1) fail(`state.json has version ${js(saved.version)}`);
  const lost = [...Object.keys(page.seed).filter((k) => !(k in saved)), ...Object.keys(page.seed.settings).filter((k) => !(k in saved.settings)).map((k) => `settings.${k}`)];
  if (lost.length) fail(`state.json lost ${lost.join(', ')}`);

  await onProvidersPage(page, async () => {
    await pageLists(page, 'codex');
    if (!(await page.evaluate(isInUse('gemini')))) fail('Gemini is not in use after the restart');
  });
}

export async function edit(page) {
  await onProvidersPage(page, async () => {
    await present(page, 'provider-use-gemini');
    await press(page, 'provider-use-gemini');
    await waitFor(page, isInUse('gemini'), 10000, 'Gemini turned on');
  });
  await page.evaluate(`(window.__mc.useStore.getState().update((s) => ({
    ...s,
    profiles: [...s.profiles, ${js(UNKNOWN_PROFILE)}],
    settings: {
      ...s.settings,
      defaultProvider: 'codex',
      providers: { ...s.settings.providers, claude: { ...s.settings.providers?.claude, env: [${js(CLAUDE_ENV)}] }, ${js(UNKNOWN)}: { enabled: true } },
    },
  })), true)`);
  await waitFor(page, `window.mc.loadState().then((s) => s.settings.defaultProvider === 'codex'
    && s.settings.providers?.gemini?.enabled === true
    && s.settings.providers?.claude?.env?.length === 1
    && s.settings.providers?.[${js(UNKNOWN)}]?.enabled === true)`, 10000, 'the provider edits saved');
}
