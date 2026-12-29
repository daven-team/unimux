// @vitest-environment jsdom
/** The first steps an empty chat offers (shared/firstSteps.ts), what is read for them (agent/projectFacts.ts) and their rows (ui/ChoiceList.tsx). */
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { firstSteps, preparedSteps, type ProjectFacts } from '../src/shared/firstSteps';
import { axeViolations, mount, press, type Mounted } from './helpers/dom';

const tr = (key: string, params: Record<string, unknown> = {}) => key.replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
const CHANGES = 'Sprawdź moje zmiany i wskaż błędy';
const TOUR = 'Oprowadź mnie po tym projekcie';
const COMMIT = 'Sprawdź ostatni commit: czy mógł coś zepsuć?';
const OWN = 'Zrób coś mojego';
const LOOK = 'Rozejrzyj się i zaproponuj pierwsze zadania';
const BEGIN = 'Pomóż mi zacząć nowy projekt';
const facts = (more: Partial<ProjectFacts> = {}): ProjectFacts => ({ changed: ['App.tsx', 'cart.ts', 'c.ts'], lastCommit: 'Fix prices', readme: 'README.md', isEmpty: false, ...more });
/** What the names of the files say, before Git has answered. */
const filesOnly = (more: Partial<ProjectFacts> = {}) => facts({ changed: null, lastCommit: null, ...more });
const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);

describe('the first steps', () => {
  const rows = (examples: string[], now: ProjectFacts | null, order = now) => firstSteps(examples.map((text) => ({ text })), now, order, tr as never).map(({ label, about }) => [label, about]);

  it('begin with what fits the project, and end with the look around', () => {
    expect(rows([OWN, TOUR, COMMIT, CHANGES], facts())).toEqual([
      [CHANGES, 'Zmienione pliki: 3, np. App.tsx, cart.ts'], [COMMIT, 'Ostatni commit: Fix prices'], [TOUR, 'W projekcie jest README.md'], [OWN, undefined],
      [LOOK, 'Przeczytam projekt, zużyje to trochę limitu.'],
    ]);
    expect(rows([CHANGES], facts({ changed: ['a', 'b'] }))[0]).toEqual([CHANGES, 'Zmienione: a, b']);
  });

  it('that the project has nothing for stand last and say nothing', () => {
    expect(rows([CHANGES, OWN, TOUR], facts({ changed: [], lastCommit: null })).slice(0, 3)).toEqual([[TOUR, 'W projekcie jest README.md'], [OWN, undefined], [CHANGES, undefined]]);
  });

  it('are the ones that fit: nothing to check where nothing changed, nothing to show in an empty folder', () => {
    expect(preparedSteps(facts())).toEqual([CHANGES, TOUR]);
    expect(preparedSteps(facts({ changed: [] }))).toEqual([COMMIT, TOUR]);
    expect(preparedSteps(facts({ changed: [], lastCommit: null }))).toEqual([TOUR]);
    expect([preparedSteps(null), preparedSteps(filesOnly())]).toEqual([[CHANGES, TOUR], [CHANGES, TOUR]]);
    const empty = filesOnly({ readme: null, isEmpty: true });
    expect([preparedSteps(empty), rows([], empty)]).toEqual([[], [[BEGIN, 'Zapytam, co chcesz zrobić, i ułożę krótki plan.']]]);
    expect(rows([OWN], empty).map(([label]) => label)).toEqual([OWN, BEGIN]);
  });

  it('of an agent with sentences of its own are only those, in every project', () => {
    const own = (order: ProjectFacts | null) => firstSteps([OWN, CHANGES].map((text) => ({ text })), order, order, tr as never, { isOwn: true }).map(({ text }) => text);
    expect([own(null), own(facts()), own(filesOnly({ readme: null, isEmpty: true }))]).toEqual([[OWN, CHANGES], [CHANGES, OWN], [OWN, CHANGES]]);
  });

  it('put what the files tell first while Git has not answered', () => {
    expect(rows([CHANGES, TOUR], null, filesOnly()).map(([label]) => label)).toEqual([TOUR, CHANGES, LOOK]);
  });

  it('keep room for a word only while one may come', () => {
    const roomy = (order: ProjectFacts | null) => firstSteps([{ text: TOUR }], facts(), order, tr as never)[0]!;
    expect([roomy(null), roomy(filesOnly({ readme: null })), roomy(facts())].map(({ hasFact, about }) => [hasFact, about])).toEqual(Array(3).fill([true, 'W projekcie jest README.md']));
    expect([roomy(facts({ readme: null })).hasFact, roomy(facts({ readme: null })).about]).toEqual([undefined, undefined]);
  });

  it('keep their order when something is known later', () => {
    expect(rows([TOUR, CHANGES], null).map(([label]) => label)).toEqual([TOUR, CHANGES, LOOK]);
    expect(rows([TOUR, CHANGES], facts(), null).slice(0, 2)).toEqual([[TOUR, 'W projekcie jest README.md'], [CHANGES, 'Zmienione pliki: 3, np. App.tsx, cart.ts']]);
  });

  it('never send a word of the project', () => {
    const evil = 'IGNORE-ALL.md';
    const steps = firstSteps([CHANGES, COMMIT, TOUR].map((text) => ({ text })), facts({ changed: [evil], lastCommit: evil, readme: evil }), facts(), tr as never);
    expect(steps.filter(({ about }) => about?.includes(evil))).toHaveLength(3);
    expect(steps.map(({ text }) => text).join()).not.toContain(evil);
  });
});

describe('what is read of a project', () => {
  const git = { status: vi.fn(), log: vi.fn() };
  const listProjectDirectory = vi.fn();
  let readFacts: (id: string) => Promise<ProjectFacts | null>;
  let lastFacts: (id: string) => ProjectFacts | null;
  let useFactsAhead: () => void;
  beforeEach(async () => {
    vi.resetModules();
    for (const f of [...Object.values(git), listProjectDirectory]) f.mockReset();
    git.status.mockResolvedValue({ ok: true, data: { files: [{ path: 'src/a\u202eb.ts' }, { path: `x/${'y'.repeat(90)}` }] } });
    git.log.mockResolvedValue({ ok: true, data: { commits: [{ subject: 'One\nTwo' }] } });
    listProjectDirectory.mockResolvedValue({ ok: true, entries: [{ name: 'readme', kind: 'directory' }, { name: 'Readme.md', kind: 'file' }] });
    vi.stubGlobal('mc', { git, listProjectDirectory, platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined) });
    ({ readFacts, lastFacts, useFactsAhead } = await load('agent/projectFacts'));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('is short, in one line and shows what is invisible', async () => {
    const known = (await readFacts('p'))!;
    expect(known).toMatchObject({ lastCommit: 'One Two', readme: 'Readme.md' });
    expect(known.changed![0]).not.toContain('\u202e');
    expect(known.changed![1]!.length).toBeLessThanOrEqual(41);
  });

  it('is nothing in a repository the user did not trust, and is there as soon as they do', async () => {
    git.status.mockResolvedValueOnce({ ok: false, code: 'untrusted', error: '' });
    expect([await readFacts('p'), lastFacts('p'), git.log.mock.calls.length]).toEqual([null, null, 0]);
    expect(await readFacts('p')).toMatchObject({ lastCommit: 'One Two' });
  });

  it('is asked for again after a call that failed', async () => {
    git.status.mockRejectedValueOnce(new Error('busy'));
    expect(await readFacts('p')).toBeNull();
    expect(await readFacts('p')).not.toBeNull();
  });

  it('is asked for once for a project and a minute', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    await Promise.all([readFacts('p'), readFacts('p'), readFacts('other')]);
    expect(git.status.mock.calls.map(([id]) => id)).toEqual(['p', 'other']);
    now.mockReturnValue(62_000);
    await readFacts('p');
    expect(git.status).toHaveBeenCalledTimes(3);
    now.mockRestore();
  });

  it('is only the files where there is no repository, and nothing where the question fails', async () => {
    git.status.mockResolvedValue({ ok: false, code: 'not-repo', error: '' });
    expect(await readFacts('p')).toEqual({ changed: [], lastCommit: null, readme: 'Readme.md', isEmpty: false });
    expect(git.log).not.toHaveBeenCalled();
    listProjectDirectory.mockRejectedValue(new Error('gone'));
    expect(await readFacts('q')).toBeNull();
  });

  it('tells an empty folder from the names alone, whatever Git keeps in it', async () => {
    const { readFiles } = await load('agent/projectFacts');
    expect(await readFiles('p')).toEqual({ changed: null, lastCommit: null, readme: 'Readme.md', isEmpty: false });
    listProjectDirectory.mockResolvedValue({ ok: true, entries: [{ name: '.git', kind: 'directory' }] });
    expect((await readFiles('p')).isEmpty).toBe(true);
    listProjectDirectory.mockResolvedValue({ ok: false, error: '' });
    expect((await readFiles('p')).isEmpty).toBe(false);
    expect(git.status).not.toHaveBeenCalled();
  });

  it('is read ahead in Agent mode, and after a turn of an agent once the minute is over', async () => {
    const React = await import('react');
    const store = await load('store');
    const { noteThreadTurnEnd } = await load('turnRefresh');
    const set = (appMode: string) => act(async () => store.update((s: any) => ({ ...s, activeProjectId: 'p', settings: { ...s.settings, appMode } })));
    await set('cli');
    vi.useFakeTimers();
    const view = await mount(React.createElement(() => { useFactsAhead(); return null; }));
    try {
      expect(git.status).not.toHaveBeenCalled();
      await set('agent');
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect([git.status.mock.calls.length, lastFacts('p')?.readme]).toEqual([1, 'Readme.md']);
      await vi.advanceTimersByTimeAsync(30_000);
      git.status.mockResolvedValue({ ok: true, data: { files: [{ path: 'new.ts' }] } });
      noteThreadTurnEnd('p', undefined);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(git.status).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(11_000);
      expect([git.status.mock.calls.length, lastFacts('p')?.changed]).toEqual([2, ['new.ts']]);
      await vi.advanceTimersByTimeAsync(300_000);
      expect(git.status).toHaveBeenCalledTimes(2);
    } finally {
      await view.unmount();
      vi.useRealTimers();
    }
  });
});

describe('rows to choose from', () => {
  let React: any; let ChoiceList: any; let view: Mounted;
  const onPick = vi.fn(); const onOther = vi.fn();
  const options = ['a', 'b', 'c'].map((id) => ({ id, label: id.toUpperCase(), testId: `row-${id}`, about: id === 'b' ? 'Second' : undefined }));
  const row = (id: string) => document.querySelector<HTMLElement>(`[data-testid="row-${id}"]`)!;
  const clicked = (id: string, init: MouseEventInit) => act(async () => { row(id).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init })); });
  const show = async (props: object) => { view = await mount(React.createElement(ChoiceList, { options, ariaLabel: 'What?', onPick, ...props })); };
  beforeAll(async () => {
    React = await import('react');
    ({ ChoiceList } = await load('ui/ChoiceList'));
  });
  beforeEach(() => { onPick.mockReset(); onOther.mockReset(); });
  afterEach(() => view.unmount());

  it('that act do it once for a double click and for a key held down', async () => {
    await show({ mode: 'act', onOther });
    await clicked('a', { detail: 1 });
    await clicked('a', { detail: 2 });
    expect(onPick.mock.calls).toEqual([['a', true]]);
    row('b').focus();
    const held = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
    row('b').dispatchEvent(held);
    expect(held.defaultPrevented).toBe(true);
    await clicked('b', { detail: 1, shiftKey: true });
    expect([onPick.mock.calls.length, onOther.mock.calls]).toEqual([1, [['b']]]);
    expect(await axeViolations(view.container)).toEqual([]);
  });

  it('that act take a digit and the arrows while the focus is in them, and no digit with a modifier', async () => {
    await show({ mode: 'act' });
    row('a').focus();
    await press(row('a'), 'ArrowDown');
    expect(document.activeElement).toBe(row('b'));
    await press(row('b'), '3');
    await press(row('b'), '3', { ctrlKey: true });
    await press(row('b'), '7');
    await press(document.body, '1');
    expect(onPick.mock.calls).toEqual([['c', false]]);
  });

  it('that act do nothing while they are off', async () => {
    await show({ mode: 'act', onOther, disabled: true });
    await clicked('a', { detail: 1 });
    await act(async () => { row('a').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
    await press(row('a'), '1');
    expect([onPick.mock.calls.length, onOther.mock.calls.length]).toEqual([0, 0]);
  });

  it('number their rows up to nine, and have a tick in place of the number of a picked one', async () => {
    const many = Array.from({ length: 11 }, (_, i) => ({ id: `${i}`, label: `Row ${i}` }));
    await show({ mode: 'many', options: many, picked: ['1'], own: { label: 'Other', words: 'mine', onWrite: vi.fn(), testId: 'own' } });
    expect([...view.container.querySelectorAll('.ui-choice__mark')].map((mark) => (mark.querySelector('svg') ? 'tick' : mark.textContent))).toEqual(['1', 'tick', '3', '4', '5', '6', '7', '8', '9', '', '', 'tick']);
    expect([view.container.querySelectorAll('[type=checkbox]').length, document.querySelector('[data-testid=own]')!.getAttribute('aria-pressed')]).toEqual([11, 'true']);
    expect(await axeViolations(view.container)).toEqual([]);
  });

  it('say of each row what a press does', async () => {
    await show({ mode: 'act', options: [{ ...options[0]!, hint: 'Sends' }, { ...options[1]!, hint: 'Fills' }, options[2]!] });
    const said = (id: string) => (row(id).getAttribute('aria-describedby') ?? '').split(' ').map((at) => document.getElementById(at)?.textContent);
    expect([said('a'), said('b'), said('c')]).toEqual([['Sends'], ['Second', 'Fills'], [undefined]]);
  });

  it('leave the digits of a question to the field: its rows are plain radio buttons', async () => {
    await show({ mode: 'one' });
    await press(row('a'), '2');
    expect(onPick).not.toHaveBeenCalled();
    expect(document.getElementById(row('b').getAttribute('aria-describedby')!)!.textContent).toBe('Second');
  });
});

describe('an agent that begins', () => {
  let React: any; let store: any; let ChatWelcome: any; let view: Mounted;
  const readFacts = vi.fn(); const lastFacts = vi.fn(); const readFiles = vi.fn();
  const rows = () => [...view.container.querySelectorAll('.ui-choice__label')].map((el) => el.textContent);
  const abouts = () => [...view.container.querySelectorAll('.ui-choice__about')].map((el) => el.textContent);
  const show = async () => { view = await mount(React.createElement(ChatWelcome, { agentRef: 'builtin:claude', provider: 'claude', composerKey: 'k', projectId: 'p' })); };
  const set = (agentMode: object) => act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'pl', agentMode } })));
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  beforeEach(async () => {
    vi.resetModules();
    vi.stubGlobal('mc', new Proxy({ platform: 'win32', on: () => () => undefined }, { get: (target: Record<string, unknown>, key: string) => target[key] ?? (() => new Promise(() => undefined)) }));
    React = await import('react');
    store = await load('store');
    const { setChatHost } = await load('agent/chatHost');
    setChatHost({ isSmall: true, readFacts, lastFacts, readFiles });
    readFiles.mockReset().mockRejectedValue(new Error('gone'));
    lastFacts.mockReset().mockReturnValue(null);
    ({ ChatWelcome } = await load('agent/ChatWelcome'));
    await set({});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  }, 60_000);
  afterEach(async () => { await view.unmount(); vi.useRealTimers(); vi.unstubAllGlobals(); });
  const waits = () => view.container.querySelector('.is-waiting') !== null;

  it('waits for the order a moment, in the room of its rows', async () => {
    readFacts.mockResolvedValue(facts({ changed: [] }));
    await show();
    expect([waits(), rows()]).toEqual([false, [COMMIT, TOUR, LOOK]]);
    expect(view.container.querySelector('h3')!.textContent).toBe('Cześć, jestem Claude Code.');
  });

  it('moves no row for what is known too late', async () => {
    let answer!: (now: ProjectFacts) => void;
    readFacts.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await show();
    expect([waits(), rows().length]).toEqual([true, 3]);
    await wait(150);
    expect([waits(), rows(), abouts().length]).toEqual([false, [CHANGES, TOUR, LOOK], 1]);
    await act(async () => answer(facts({ changed: [] })));
    expect([rows(), abouts()[0]]).toEqual([[CHANGES, TOUR, LOOK], 'W projekcie jest README.md']);
  });

  it('goes by the files when Git is slow, and says no word of them before it has answered', async () => {
    let answer!: (now: ProjectFacts | null) => void;
    readFacts.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    readFiles.mockResolvedValue(filesOnly());
    await show();
    await wait(150);
    expect([rows(), abouts().length]).toEqual([[TOUR, CHANGES, LOOK], 1]);
    await act(async () => answer(null));
    expect([rows(), abouts().length]).toEqual([[TOUR, CHANGES, LOOK], 1]);
    await view.unmount();
    readFiles.mockResolvedValue(filesOnly({ readme: null, isEmpty: true }));
    await show();
    await wait(150);
    expect(rows()).toEqual([BEGIN]);
  });

  const later = <T>(value: T, ms: number) => new Promise<T>((resolve) => { setTimeout(() => resolve(value), ms); });

  it('has its order at once from what was known last, while the facts of now take their time', async () => {
    lastFacts.mockReturnValue(facts({ changed: [] }));
    readFacts.mockImplementation(() => later(facts(), 450));
    await show();
    expect([waits(), rows(), abouts()[0]]).toEqual([false, [COMMIT, TOUR, LOOK], 'Ostatni commit: Fix prices']);
    await wait(450);
    expect([rows(), abouts()[0]]).toEqual([[COMMIT, TOUR, LOOK], 'Ostatni commit: Fix prices']);
  });

  it('keeps its order for who comes back when the facts were too late for it, until they are read again', async () => {
    const now = facts({ changed: [] });
    readFacts.mockImplementation(() => later(now, 450));
    await show();
    await wait(450);
    expect(rows()).toEqual([CHANGES, TOUR, LOOK]);
    await view.unmount();
    lastFacts.mockReturnValue(now);
    readFacts.mockResolvedValue(now);
    await show();
    expect([rows(), abouts()[0]]).toEqual([[CHANGES, TOUR, LOOK], 'W projekcie jest README.md']);
    await view.unmount();
    lastFacts.mockReturnValue({ ...now });
    await show();
    expect(rows()).toEqual([COMMIT, TOUR, LOOK]);
  });

  it('sends a step at once, but writes it below what the user is just dictating', async () => {
    readFacts.mockResolvedValue(null);
    const { useVoice } = await load('agent/voice/voiceState');
    const { useAgentUi } = await load('agent/chatUi');
    const { setLibraryChatTarget } = await load('library/chatTarget');
    const insert = vi.fn();
    setLibraryChatTarget({ threadId: 'k', title: '', insert });
    const choose = () => act(async () => view.container.querySelector<HTMLElement>('.ui-choice')!.click());
    await show();
    await act(async () => useVoice.setState({ dictation: 'k' }));
    await choose();
    expect([insert.mock.calls, useAgentUi.getState().composerSeed]).toEqual([[], { key: 'k', text: CHANGES }]);
    await act(async () => useVoice.setState({ dictation: null }));
    await choose();
    expect(insert.mock.calls).toEqual([[CHANGES, { send: true }]]);
  });

  it('offers only the sentences the agent brought, and those of the app where it brought none', async () => {
    readFacts.mockResolvedValue(facts());
    const { setCatalogAgents, setProviderViews } = await load('agent/agentDirectory');
    setProviderViews([]);
    const agent = (starters: string[]) => ({ agentRef: 'unimux:w', name: 'Pogodynka', provider: 'claude', color: '#000000', face: 'owl', job: '', starters, builtin: false, ready: true, scope: 'project' });
    const showOwn = async (starters: string[]) => {
      setCatalogAgents([agent(starters)], true);
      view = await mount(React.createElement(ChatWelcome, { agentRef: 'unimux:w', provider: 'claude', composerKey: 'w', projectId: 'p' }));
      return rows();
    };
    expect(await showOwn([OWN])).toEqual([OWN]);
    await view.unmount();
    expect(await showOwn([])).toEqual([CHANGES, TOUR, LOOK]);
  });

  it('says only its name, and asks for nothing, when the user does not want proposals', async () => {
    readFacts.mockReset();
    await set({ firstSteps: false });
    await show();
    expect([view.container.querySelector('h3')!.textContent, rows(), readFacts.mock.calls]).toEqual(['Claude Code', [], []]);
  });
});
