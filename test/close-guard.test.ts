// The renderer side of the close confirmation with a stubbed window (no DOM): a dialog that replaces another resolves the
// replaced one as cancelled, and the quit question never leaves main waiting on a dialog that is gone.
import { beforeAll, describe, expect, it, vi } from 'vitest';

let store: any;
let guard: any;
let sftpStore: any;
const answers: string[] = [];
const guards: boolean[] = [];
/** What works outside the cells when the page asks once more. */
let nowWorking: () => Promise<unknown> = () => Promise.reject(new Error('no answer'));
const handlers = new Map<string, (...args: unknown[]) => void>();

beforeAll(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal('navigator', { languages: ['en-US'], language: 'en-US' });
  vi.stubGlobal('window', {
    mc: {
      platform: 'linux',
      applyStateEdit: (edit: { id: string }) => Promise.resolve({ revision: 0, editId: edit.id }),
      loadSnapshot: () => new Promise(() => undefined),
      setQuitGuard: (ask: boolean) => { guards.push(ask); },
      updateBusy: () => nowWorking().then((chat) => ({ swap: false, login: false, chat })),
      answerQuit: (answer: string) => { answers.push(answer); },
      on: (channel: string, cb: (...args: unknown[]) => void) => { handlers.set(channel, cb); return () => undefined; },
    },
    setTimeout, clearTimeout,
  });
  // The renderer is not part of the node tsconfig: loaded through variables, so tsc does not follow the imports.
  const storePath = '../src/renderer/src/store';
  const guardPath = '../src/renderer/src/closeGuard';
  const sftpStorePath = '../src/renderer/src/sftpStore';
  store = await import(/* @vite-ignore */ storePath);
  guard = await import(/* @vite-ignore */ guardPath);
  sftpStore = await import(/* @vite-ignore */ sftpStorePath);
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A state with one working Claude cell named "Reviewer". */
function workingState() {
  const s = store.getS();
  const project = {
    id: 'p1', name: 'Project X', path: '/x', activeTabId: 't1', archive: [],
    tabs: [{ id: 't1', name: 'Main', layout: { cols: 1, rows: 1 }, cells: [{ id: 'a', profileId: 'claude', name: 'Reviewer' }] }],
  };
  store.useStore.setState({ s: { ...s, projects: [project], settings: { ...s.settings, confirmCloseWorking: true } } });
  store.setUi({ statuses: { a: 'working' } });
}

describe('replaced dialogs', () => {
  it('resolves the replaced dialog as cancelled and gives each dialog its own id', async () => {
    const first = store.askChoice('First', '', [{ label: 'Go', value: 'go' }]);
    const firstId = store.getUi().dialog.id;
    const second = store.askChoiceChecked('Second', '', [{ label: 'Go', value: 'go' }], 'Do not ask again');
    const secondId = store.getUi().dialog.id;
    expect(secondId).not.toBe(firstId);
    await expect(first).resolves.toBeNull();
    store.getUi().dialog.onChoose('go', true);
    await expect(second).resolves.toEqual({ value: 'go', checked: true });
    expect(store.getUi().dialog).toBeNull();
  });
});

describe('quit question', () => {
  it('acknowledges a repeated question only while its dialog is on screen, and asks again when it is gone', async () => {
    workingState();
    guard.initQuitGuard();
    const ask = handlers.get('app:confirm-quit')!;
    answers.length = 0;
    ask();
    expect(answers).toEqual(['asking']);
    const quitDialog = store.getUi().dialog;
    expect(quitDialog.title).toContain('agents');
    expect(quitDialog.body).toBe('Still working: Reviewer. This work will be cut off.');
    expect(quitDialog.actions.map((a: { label: string }) => a.label)).toEqual(['Quit']);
    // A second Close while the dialog is open: still asking, no second dialog.
    ask();
    expect(answers).toEqual(['asking', 'asking']);
    expect(store.getUi().dialog.id).toBe(quitDialog.id);
    // Another dialog replaces the quit question: it counts as cancelled (main stops holding), the next Close asks afresh.
    const other = store.askChoice('Other', '', [{ label: 'Go', value: 'go' }]);
    await flush();
    expect(answers).toEqual(['asking', 'asking', 'cancel']);
    ask();
    expect(answers).toEqual(['asking', 'asking', 'cancel', 'asking']);
    await expect(other).resolves.toBeNull();
    const again = store.getUi().dialog;
    expect(again.id).not.toBe(quitDialog.id);
    again.onChoose(null);
    await flush();
    expect(answers.at(-1)).toBe('cancel');
    ask();
    store.getUi().dialog.onChoose('close');
    await flush();
    expect(answers.at(-1)).toBe('quit');
  });
});

describe('quit question about agents outside the cells', () => {
  const thread = (id: string, label: string, askingSince?: number) => ({ id, projectId: 'p1', label, askingSince });
  const ask = (chat: unknown) => { answers.length = 0; handlers.get('app:confirm-quit')!(chat); };

  it('names working threads and runs in one question with the cells, and not the ones that wait for the user', async () => {
    workingState();
    ask({ threads: [thread('t1', 'Refactor'), thread('t2', 'Asks', 5)], runs: [
      { id: 'r1', projectId: 'p1', label: 'Release', worker: 't1' }, { id: 'r2', projectId: 'p1', label: 'Nightly' },
      { id: 'r3', projectId: 'p1', label: 'By the cell', worker: 'cell:a' }] });
    expect(store.getUi().dialog.body).toBe('Still working: Reviewer, Refactor, Nightly. Their work will be cut off.');
    store.getUi().dialog.onChoose(null);
    await flush();
    expect(answers).toEqual(['asking', 'cancel']);
  });

  it('asks when only a thread works, and lets the quit go when everything waits or the setting is off', async () => {
    workingState();
    store.setUi({ statuses: {} });
    ask({ threads: [thread('t1', 'Refactor')], runs: [] });
    expect(store.getUi().dialog.body).toBe('Still working: Refactor. This work will be cut off.');
    store.getUi().dialog.onChoose('close');
    await flush();
    expect(answers).toEqual(['asking', 'quit']);

    store.setUi({ waits: { a: { kind: 'permission', since: 1 } } });
    ask({ threads: [thread('t2', 'Asks', 5)], runs: [
      { id: 'r', projectId: 'p1', label: 'By the cell', worker: 'cell:a' }, { id: 'w', projectId: 'p1', label: 'Approval', waits: true }] });
    expect(store.getUi().dialog).toBeNull();
    await flush();
    expect(answers).toEqual(['asking', 'quit']);
    store.setUi({ waits: {} });

    const { s } = store.useStore.getState();
    store.useStore.setState({ s: { ...s, settings: { ...s.settings, confirmCloseWorking: false } } });
    ask({ threads: [thread('t1', 'Refactor')], runs: [] });
    expect(store.getUi().dialog).toBeNull();
    await flush();
    expect(answers).toEqual(['asking', 'quit']);
  });
});

describe('the close of the window', () => {
  const close = (about: object = {}, chat: unknown = { threads: [], runs: [] }) => {
    answers.length = 0;
    handlers.get('app:confirm-quit')!(chat, { kind: 'close', dock: false, schedule: false, resume: null, restart: false, ...about });
    return store.getUi().dialog;
  };
  const choose = async (value: string | null) => { store.getUi().dialog.onChoose(value); await flush(); };

  it('says who works and leaves unimux in the background or ends it, and a closed question keeps the window', async () => {
    workingState();
    const dialog = close();
    expect(dialog.title).toBe('Keep unimux in the background?');
    expect(dialog.body).toBe('Still working: Reviewer. The work goes on in the background.');
    expect(dialog.actions.map((a: { label: string; primary?: boolean; testId: string }) => [a.label, !!a.primary, a.testId])).toEqual([
      ['Quit unimux', false, 'close-quit'], ['Keep in the background', true, 'close-to-background'],
    ]);
    expect([dialog.cancelLabel, dialog.closeLabel]).toEqual([null, 'Keep the window open']);
    await choose('background');
    expect(answers).toEqual(['asking', 'background']);
    close();
    // The user has just read who works: that is not asked again.
    await choose('quit');
    expect(answers).toEqual(['asking', 'quit']);
    close();
    await choose(null);
    expect(answers).toEqual(['asking', 'cancel']);
  });

  it('says what goes on without anybody working', async () => {
    store.setUi({ statuses: {} });
    expect(close({ dock: true }).body).toBe('Your agents stay at hand on the screen.');
    await choose(null);
    expect(close({ dock: true, schedule: true }).body).toBe('Scheduled tasks start on time.');
    await choose(null);
    // A chat that the user told to go on is no scheduled task.
    const soon = new Date(); soon.setSeconds(0, 0);
    const time = soon.toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit' });
    expect(close({ resume: { name: 'Docs', at: soon.getTime() } }).body).toBe(`The chat Docs goes on by itself at ${time}.`);
    await choose(null);
    const later = new Date(soon.getTime() + 3 * 86_400_000);
    const day = later.toLocaleDateString('en', { day: 'numeric', month: 'long' });
    const at = later.toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit' });
    expect(close({ schedule: true, resume: { name: 'Docs', at: later.getTime() } }).body).toBe(`The chat Docs goes on by itself on ${day} at ${at}. Scheduled tasks start on time.`);
    await choose(null);
    // What main asked about has ended on the way here: the question still says why.
    expect(close().body).toBe('Agents and scheduled tasks keep working.');
    await choose(null);
    expect(close({}, { threads: [{ id: 't1', projectId: 'p1', label: 'Refactor' }, { id: 't2', projectId: 'p1', label: 'Docs' }], runs: [] }).body)
      .toBe('Still working: Refactor, Docs. Their work goes on in the background.');
    await choose(null);
  });

  it('asks about whoever started to work while the question stood, and only then', async () => {
    const thread = (id: string, label: string) => ({ id, projectId: 'p1', label });
    const works = (...threads: object[]) => { nowWorking = () => Promise.resolve({ threads, runs: [] }); };
    workingState();
    store.setUi({ statuses: {} });
    try {
      close({ dock: true });
      works(thread('t1', 'Nightly'));
      await choose('quit');
      expect(store.getUi().dialog.body).toBe('Still working: Nightly. This work will be cut off.');
      expect(answers).toEqual(['asking']);
      await choose(null);
      expect(answers).toEqual(['asking', 'cancel']);

      close({}, { threads: [thread('t1', 'Nightly')], runs: [] });
      works(thread('t1', 'Nightly'), thread('t2', 'Docs'));
      await choose('quit');
      expect(store.getUi().dialog.body).toBe('Still working: Nightly, Docs. Their work will be cut off.');
      await choose('close');
      expect(answers).toEqual(['asking', 'quit']);

      close({}, { threads: [thread('t1', 'Nightly')], runs: [] });
      works(thread('t1', 'Nightly'));
      await choose('quit');
      expect(answers).toEqual(['asking', 'quit']);
    } finally {
      nowWorking = () => Promise.reject(new Error('no answer'));
    }
  });

  it('asks about a restart in its own words', async () => {
    workingState();
    const about = (restart: boolean) => ({ kind: 'quit', dock: false, schedule: false, resume: null, restart });
    const ask = (restart: boolean) => { handlers.get('app:confirm-quit')!({ threads: [], runs: [] }, about(restart)); return store.getUi().dialog; };
    const labels = () => store.getUi().dialog.actions.map((a: { label: string }) => a.label);
    answers.length = 0;
    const quit = ask(false);
    expect([quit.title, ...labels()]).toEqual(['Quit while agents are working?', 'Quit']);
    // Another question: the open one does not answer for it.
    const restart = ask(true);
    expect([restart.title, ...labels()]).toEqual(['Restart while agents are working?', 'Restart']);
    expect(ask(true).id).toBe(restart.id);
    await choose(null);
    expect(answers).toEqual(['asking', 'asking', 'asking', 'cancel']);
    sftpStore.useSftpStore.setState({ transfers: [{ id: 'a', state: 'running', sessionId: 'sftp:x', batchId: 'b', name: 'a' }], preparing: [] });
    ask(true);
    expect(labels()).toEqual(['Restart']);
    await choose(null);
    sftpStore.useSftpStore.setState({ transfers: [], preparing: [] });
  });

  it('asks about running transfers only when unimux ends', async () => {
    workingState();
    sftpStore.useSftpStore.setState({ transfers: [{ id: 'a', state: 'running', sessionId: 'sftp:x', batchId: 'b', name: 'a' }], preparing: [] });
    close();
    await choose('background');
    expect(answers).toEqual(['asking', 'background']);
    close();
    await choose('quit');
    expect(store.getUi().dialog.title).toBe('Quit while transfers are running?');
    await choose('quit');
    expect(answers).toEqual(['asking', 'quit']);
    sftpStore.useSftpStore.setState({ transfers: [], preparing: [] });
  });

  it('gives way to the question of a quit, and goes when it is decided without an answer', async () => {
    workingState();
    const first = close();
    handlers.get('app:confirm-quit')!({ threads: [], runs: [] }, { kind: 'quit', dock: false, schedule: false, resume: null, restart: false });
    expect(store.getUi().dialog.id).not.toBe(first.id);
    expect(store.getUi().dialog.title).toContain('agents');
    await flush();
    expect(answers).toEqual(['asking', 'asking']);
    handlers.get('app:confirm-quit')!(null, null);
    expect(store.getUi().dialog).toBeNull();
    await flush();
    expect(answers).toEqual(['asking', 'asking']);
    store.askChoice('Other', '', [{ label: 'Go', value: 'go' }]);
    handlers.get('app:confirm-quit')!(null, null);
    expect(store.getUi().dialog.title).toBe('Other');
    await choose(null);
  });
});

describe('quit question with SFTP transfers', () => {
  const item = (id: string, state: string) => ({ id, state, sessionId: 'sftp:x', batchId: 'b', name: id });
  it('holds the quit while transfers run, asks about them first (Cancel keeps them), then about working agents', async () => {
    // initQuitGuard already ran in the test above: its subscriptions and the 'app:confirm-quit' handler are live.
    const ask = handlers.get('app:confirm-quit')!;
    store.setUi({ statuses: {} });
    guards.length = 0;
    sftpStore.useSftpStore.setState({ transfers: [item('a', 'running'), item('b', 'queued'), item('c', 'done')], preparing: [] });
    expect(guards).toEqual([true]);
    expect(guard.activeTransferCount()).toBe(2);
    answers.length = 0;
    ask();
    expect(answers).toEqual(['asking']);
    const q = store.getUi().dialog;
    expect(q.title).toBe('Quit while transfers are running?');
    expect(q.body).toBe('Transfers in progress: 2. Quitting the app stops them.');
    expect(q.actions.map((a: { label: string }) => a.label)).toEqual(['Quit anyway']);
    ask();
    expect(answers).toEqual(['asking', 'asking']);
    q.onChoose(null);
    await flush();
    expect(answers.at(-1)).toBe('cancel');
    expect(sftpStore.useSftpStore.getState().transfers).toHaveLength(3);
    // Quit anyway with no working agent: quits.
    ask();
    store.getUi().dialog.onChoose('quit');
    await flush();
    expect(answers.at(-1)).toBe('quit');
    // Transfers and working agents: both questions in turn; a further Close during the second one is "still asking".
    workingState();
    answers.length = 0;
    ask();
    store.getUi().dialog.onChoose('quit');
    await flush();
    const agents = store.getUi().dialog;
    expect(agents.title).toContain('agents');
    ask();
    expect(answers).toEqual(['asking', 'asking']);
    agents.onChoose('close');
    await flush();
    expect(answers.at(-1)).toBe('quit');
    // A preparing folder walk counts too; nothing running and no working agent lets the quit go unasked.
    store.setUi({ statuses: {} });
    sftpStore.useSftpStore.setState({ transfers: [item('c', 'done')], preparing: [{ batchId: 'p', queue: null, sources: 1 }] });
    expect(guards.at(-1)).toBe(true);
    sftpStore.useSftpStore.setState({ preparing: [] });
    expect(guards.at(-1)).toBe(false);
  });
});

describe('quit question with database work', () => {
  // A fake of what the database module registers: `pending` and a question of its own (Quit anyway / Cancel).
  let pending = false;
  let notify: () => void = () => undefined;
  const asked: string[] = [];
  const work = {
    pending: () => pending,
    ask: () => { asked.push('db'); return store.askChoice('Unsaved database work', '', [{ label: 'Quit anyway', value: 'quit', danger: true }]).then((v: string | null) => v === 'quit'); },
    subscribe: (changed: () => void) => { notify = changed; },
  };
  const item = (id: string, state: string) => ({ id, state, sessionId: 'sftp:x', batchId: 'b', name: id });
  const setPending = (value: boolean) => { pending = value; notify(); };
  const reset = () => {
    store.setUi({ statuses: {} });
    sftpStore.useSftpStore.setState({ transfers: [], preparing: [] });
    setPending(false);
  };

  it('registers through setDatabaseQuitWork and holds the quit only while database work is pending', () => {
    // initQuitGuard already ran above: the registration feeds its guard.
    store.setUi({ statuses: {} });
    sftpStore.useSftpStore.setState({ transfers: [], preparing: [] });
    guard.setDatabaseQuitWork(work);
    guards.length = 0;
    setPending(true);
    expect(guards).toEqual([true]);
    setPending(false);
    expect(guards).toEqual([true, false]);
  });

  it('asks about database work first and cancels the quit when it is cancelled', async () => {
    const ask = handlers.get('app:confirm-quit')!;
    reset();
    workingState();
    sftpStore.useSftpStore.setState({ transfers: [item('a', 'running')], preparing: [] });
    setPending(true);
    answers.length = 0;
    ask();
    expect(answers).toEqual(['asking']);
    const db = store.getUi().dialog;
    expect(db.title).toBe('Unsaved database work');
    // A further Close while the database question is on screen: still asking, no second dialog.
    ask();
    expect(answers).toEqual(['asking', 'asking']);
    expect(store.getUi().dialog.id).toBe(db.id);
    db.onChoose(null);
    await flush();
    expect(answers.at(-1)).toBe('cancel');
    expect(store.getUi().dialog).toBeNull();
  });

  it('then asks about transfers and then about agents, in that order, and cancels at each step', async () => {
    const ask = handlers.get('app:confirm-quit')!;
    // Quit anyway at every step: three dialogs in order, then quit.
    reset();
    workingState();
    sftpStore.useSftpStore.setState({ transfers: [item('a', 'running')], preparing: [] });
    setPending(true);
    answers.length = 0;
    const titles: string[] = [];
    ask();
    titles.push(store.getUi().dialog.title);
    store.getUi().dialog.onChoose('quit');
    await flush();
    titles.push(store.getUi().dialog.title);
    store.getUi().dialog.onChoose('quit');
    await flush();
    titles.push(store.getUi().dialog.title);
    store.getUi().dialog.onChoose('close');
    await flush();
    expect(titles[0]).toBe('Unsaved database work');
    expect(titles[1]).toBe('Quit while transfers are running?');
    expect(titles[2]).toContain('agents');
    expect(answers).toEqual(['asking', 'quit']);
    // Cancel at the transfers step.
    answers.length = 0;
    ask();
    store.getUi().dialog.onChoose('quit');
    await flush();
    expect(store.getUi().dialog.title).toBe('Quit while transfers are running?');
    store.getUi().dialog.onChoose(null);
    await flush();
    expect(answers).toEqual(['asking', 'cancel']);
    expect(store.getUi().dialog).toBeNull();
    // Cancel at the agents step.
    answers.length = 0;
    ask();
    store.getUi().dialog.onChoose('quit');
    await flush();
    store.getUi().dialog.onChoose('quit');
    await flush();
    const agents = store.getUi().dialog;
    expect(agents.title).toContain('agents');
    // A further Close during the last question is "still asking".
    ask();
    expect(answers).toEqual(['asking', 'asking']);
    agents.onChoose(null);
    await flush();
    expect(answers).toEqual(['asking', 'asking', 'cancel']);
  });

  it('a database question replaced by another dialog answers cancel and never goes on to the next steps', async () => {
    const ask = handlers.get('app:confirm-quit')!;
    reset();
    workingState();
    setPending(true);
    answers.length = 0;
    ask();
    const other = store.askChoice('Other', '', [{ label: 'Go', value: 'go' }]);
    await flush();
    expect(answers).toEqual(['asking', 'cancel']);
    expect(store.getUi().dialog.title).toBe('Other');
    store.getUi().dialog.onChoose('go');
    await expect(other).resolves.toBe('go');
  });

  it('without pending database work there is no database question', async () => {
    const ask = handlers.get('app:confirm-quit')!;
    reset();
    workingState();
    asked.length = 0;
    answers.length = 0;
    ask();
    expect(store.getUi().dialog.title).toContain('agents');
    store.getUi().dialog.onChoose('close');
    await flush();
    expect(asked).toEqual([]);
    expect(answers).toEqual(['asking', 'quit']);
    // Nothing at all to ask about: the quit is not held.
    store.setUi({ statuses: {} });
    expect(guards.at(-1)).toBe(false);
  });
});

describe('quit question with a form that has unsaved edits', () => {
  it('asks about them, and goes on to nothing else when the user stays', async () => {
    const { useUnsavedForms } = await import(/* @vite-ignore */ `${'../src/renderer/src/'}shell/unsavedEdits`);
    const ask = handlers.get('app:confirm-quit')!;
    store.setUi({ statuses: {} });
    sftpStore.useSftpStore.setState({ transfers: [], preparing: [] });
    guards.length = 0;
    useUnsavedForms.setState({ forms: [{ view: 'workflows', isDirty: true }] });
    expect(guards).toEqual([true]);
    answers.length = 0;
    ask();
    const question = store.getUi().dialog;
    expect(question.title).toBe('Discard unsaved changes?');
    ask();
    expect(answers).toEqual(['asking', 'asking']);
    question.onChoose(null);
    await flush();
    expect(answers.at(-1)).toBe('cancel');
    ask();
    store.getUi().dialog.onChoose('quit');
    await flush();
    expect(answers.at(-1)).toBe('quit');
    useUnsavedForms.setState({ forms: [] });
    expect(guards.at(-1)).toBe(false);
  });

  it('names each text that was typed, also in a window of its own, and speaks of a form only where there is one', async () => {
    const { markUnsaved, useUnsavedForms } = await import(/* @vite-ignore */ `${'../src/renderer/src/'}shell/unsavedEdits`);
    const ask = handlers.get('app:confirm-quit')!;
    const body = () => { ask(); const { body: text, onChoose } = store.getUi().dialog; onChoose(null); return text; };
    markUnsaved('value:file:t', true, 'Unsaved value: note in items');
    expect(body()).toBe('Unsaved value: note in items');
    await flush();
    guard.setDetachedWork('w', { tx: 0, staged: 0, redis: 0, typed: ['Unsaved value: body in orders'] });
    expect(body()).toBe('Unsaved value: note in items\nUnsaved value: body in orders');
    await flush();
    markUnsaved('value:file:t', false);
    expect(guards.at(-1)).toBe(true);
    useUnsavedForms.setState({ forms: [{ view: 'workflows', isDirty: true }] });
    expect(body()).toBe('Quitting the app discards the changes in the open form.\nUnsaved value: body in orders');
    await flush();
    useUnsavedForms.setState({ forms: [] });
    guard.setDetachedWork('w', null);
    expect(guards.at(-1)).toBe(false);
  });
});
