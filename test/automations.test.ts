// @vitest-environment jsdom
// What the page of the automations decides without a screen (1.3.0): what wakes them, the order of its rows and the values a new task gets.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Routine } from '../src/shared/routines';
import type { Workflow } from '../src/shared/workflows';
import { loadInOrder } from './helpers/load';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/routines/';
let automations: any; let form: any;
beforeAll(async () => {
  vi.stubGlobal('mc', { platform: 'win32', on: () => () => undefined });
  const load = (path: string) => import(/* @vite-ignore */ base + path);
  [automations, form] = await loadInOrder(load, ['automations', 'routineForm']);
}, 60_000);

describe('whether a save lets the automations run', () => {
  const all = (enabled: string[], paused: string[] = [], waits: string[] = [], manual: string[] = []) => ({
    routines: [...enabled.map((id) => ({ id, enabled: true })), ...paused.map((id) => ({ id, enabled: false }))],
    workflows: [...waits.map((id) => ({ id, trigger: 'wait:x' })), ...manual.map((id) => ({ id, trigger: 'manual' }))],
  });
  const wakes = (isOn: boolean, now: object, id: string, startsItself = true) => automations.wakesWith(isOn, now, { id, startsItself });

  it('only the first one that starts by itself, and only while they are off', () => {
    expect(wakes(false, all([]), '')).toBe(true);
    expect(wakes(true, all([]), '')).toBe(false);
    expect(wakes(false, all([]), '', false)).toBe(false);
    // Those that start nothing are not in the way.
    expect(wakes(false, all([], ['a'], [], ['m']), '')).toBe(true);
    expect(wakes(false, all([], ['a']), 'a')).toBe(true);
    expect(wakes(false, all([], [], [], ['m']), 'm')).toBe(true);
  });
  it('never when another one would wake with it, nor by a change of one that was paused with all', () => {
    expect(wakes(false, all(['a']), '')).toBe(false);
    expect(wakes(false, all([], [], ['w']), '')).toBe(false);
    expect(wakes(false, all(['a']), 'a')).toBe(false);
    expect(wakes(false, all([], [], ['w']), 'w')).toBe(false);
  });
});

it('puts what waits first, then this project, then the others in their order and a removed one last', () => {
  const items = [['a', 'q'], ['b', 'gone'], ['c', 'p'], ['d', 'r'], ['e', 'q']].map(([id, projectId]) => ({ id, projectId }));
  const groups = (first: string[], active: string | null) =>
    automations.groupAutomations(items, new Set(first), active, ['q', 'p', 'r']).map(({ projectId, items: inside }: any) => [projectId, inside.map((item: any) => item.id).join('')]);
  expect(groups(['e'], 'p')).toEqual([[null, 'ec'], ['q', 'a'], ['r', 'd'], ['gone', 'b']]);
  expect(groups([], 'x')).toEqual([['q', 'ae'], ['p', 'c'], ['r', 'd'], ['gone', 'b']]);
});

describe('a new task', () => {
  const NOW = new Date(2027, 0, 4, 12).getTime();
  const start = { projectId: 'p', profileId: 'c1', now: NOW };
  const made = (typed: object): Routine => form.routineFromForm({ ...form.formFromRoutine(null, start), agentRef: 'builtin:claude', prompt: 'x', ...typed }, null, NOW).routine;

  it('makes up for a missed time when it comes once a day or less often, and may be silent every hour', () => {
    for (const kind of ['daily', 'weekdays', 'weekly', 'monthly']) expect(made({ kind })).toMatchObject({ missedPolicy: 'runOnce', quiet: false });
    for (const kind of ['interval', 'once', 'cron']) expect(made({ kind })).toMatchObject({ missedPolicy: 'skip', quiet: false });
    expect(made({ kind: 'hourly' })).toMatchObject({ missedPolicy: 'skip', quiet: true });
    // What the user chose stays over another kind.
    expect(made({ kind: 'daily', missedPolicy: 'skip' }).missedPolicy).toBe('skip');
    expect(made({ kind: 'hourly', quiet: false }).quiet).toBe(false);
    expect(made({ kind: 'hourly', target: 'cell' }).quiet).toBe(false);
  });
  it('a saved one keeps its own choice, also with another time', () => {
    const old = { ...made({}), id: 'r', missedPolicy: 'skip' as const };
    const { routine } = form.routineFromForm({ ...form.formFromRoutine(old, start), time: '10:00' }, old, NOW);
    expect(routine).toEqual({ ...old, schedule: { kind: 'daily', time: '10:00' } });
    // What it does about a missed time is what every task did before: nothing to open "Więcej" for.
    expect(form.isMoreUnusual(form.formFromRoutine(old, start))).toBe(false);
    expect(form.isMoreUnusual(form.formFromRoutine({ ...old, timezone: 'UTC' }, start))).toBe(true);
    expect(form.isMoreUnusual(form.formFromRoutine({ ...old, maxRunsPerDay: 3 }, start))).toBe(true);
  });
  it('is called by the first words of the request', () => {
    expect(form.nameFromPrompt('\n  sprawdź build, a potem powiedz mi co się zepsuło')).toBe('Sprawdź build, a potem powiedz mi');
    expect(form.nameFromPrompt(' - \n')).toBe('');
    expect(form.nameFromPrompt('x'.repeat(200))).toHaveLength(60);
    expect(made({ prompt: '...' }).name).toBe('...');
    expect(made({ name: ' Raport ' }).name).toBe('Raport');
  });
  it('knows a time at night on the clock of this computer', () => {
    const at = (typed: object) => form.isAtNight({ ...form.formFromRoutine(null, start), ...typed }, NOW);
    expect(['21:59', '22:00', '03:00', '06:59', '07:00'].map((time) => at({ time }))).toEqual([false, true, true, true, false]);
    expect(at({ kind: 'once', at: '2027-01-05T02:00' })).toBe(true);
    expect(at({ kind: 'hourly' })).toBe(false);
    // Three in the morning somewhere is not three in the morning here.
    const here = -new Date(NOW).getTimezoneOffset() / 60;
    const zone = `Etc/GMT${here - 9 <= 0 ? '+' : '-'}${Math.abs(here - 9)}`;
    expect(at({ time: '03:00', timezone: zone })).toBe(false);
  });
});

it('the question about an agent says the words of the page', async () => {
  const { readFileSync } = await import('node:fs');
  expect(readFileSync('src-tauri/crates/unimux-app/src/mcp_app/routines.rs', 'utf8')).toContain(`"${automations.WAKES}"`);
  const flows: Pick<Workflow, 'trigger'>[] = [{ trigger: 'manual' }];
  expect(automations.someStart({ routines: [], workflows: flows })).toBe(false);
});

describe('the words of the page', () => {
  it('has one name for the thing, in every language', async () => {
    const { PAGE_WORDS, pageWords } = await import(/* @vite-ignore */ `${base}pageWords`);
    const { translate } = await import('../src/shared/i18n');
    const other = /harmonogram|przepływ|zadani|wątk|\btur[aęy]\b|routine|workflow|schedule|thread|\bturn\b|Routine|Ablauf|rutina|flujo|hilo|flux|tâche|rotina|fluxo|tópico/i;
    for (const [said, words] of Object.entries(PAGE_WORDS)) {
      expect(pageWords(said)).toBe(words);
      for (const language of ['pl', 'en', 'de', 'es', 'fr', 'pt'] as const) expect(translate(language, words as never)).not.toMatch(other);
    }
    expect(pageWords('spawn EIO')).toBe('spawn EIO');
    // Each of them is said by the engine or by a saved run; these only by runs of an earlier build.
    const OLD = ['Skrypty są wstrzymane w ustawieniach.', 'Skrypty są wstrzymane. Wznów je na stronie Pulpit.', 'Tura agenta nie powiodła się.'];
    expect(translate('en', pageWords(OLD[0]) as never)).toBe('Automations were paused.');
    const { readFileSync, readdirSync } = await import('node:fs');
    const sources = ['unimux-routines/src', 'unimux-app/src'].flatMap((dir) => {
      const path = `src-tauri/crates/${dir}`;
      return readdirSync(path, { recursive: true }).filter((file) => String(file).endsWith('.rs')).map((file) => readFileSync(`${path}/${file}`, 'utf8'));
    }).join('\n');
    expect(Object.keys(PAGE_WORDS).filter((said) => !sources.includes(said))).toEqual(OLD);
  });
});
