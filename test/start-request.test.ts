// @vitest-environment jsdom
/** A request of the user that starts a chat while they stay where they are. */
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';

const answer = vi.hoisted(() => vi.fn());
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }) }));
vi.mock('../src/renderer/src/ui/ConfirmDialog', async (original) => ({ ...await original<object>(), requestConfirm: answer }));

const load = (file: string): Promise<any> => import(/* @vite-ignore */ `../src/renderer/src/${file}`);
const start = vi.fn(); const list = vi.fn(); const trustFolder = vi.fn();
let startRequest: any; let ui: any; let store: any; let contents: any;

const view = (id: string, over: object = {}) => ({ id, displayName: id, status: 'connected', version: '2.0.0', enabled: true, signedIn: true, agentReady: true, installMethods: [], runningSessions: 0, ...over });
const providers = (...views: object[]) => list.mockResolvedValue(views);
const chosen = async () => { await startRequest('x', { projectId: 'p' }); return start.mock.lastCall![0].agentRef; };
const failure = (text = 'do it') => startRequest(text, { projectId: 'p' }).then(() => null, (e: any) => e.failure);

beforeAll(async () => {
  vi.stubGlobal('mc', {
    platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined),
    chat: { start, trustFolder, list: async () => [] }, providers: { list },
  });
  store = await load('store');
  ui = await load('agent/agentUi');
  contents = await load('agent/composerContent');
  ({ startRequest } = await load('agent/startRequest'));
}, 60_000);

beforeEach(() => {
  vi.clearAllMocks();
  start.mockImplementation(async ({ threadId, agentRef, projectId }: any) => ({ ok: true, thread: { id: threadId, agentRef, projectId, status: 'idle', archived: false, createdAt: 1, updatedAt: 1 } }));
  providers(view('claude'), view('codex'));
  store.update((s: any) => ({
    ...s, activeProjectId: 'p', projects: [{ ...s.projects[0], id: 'p', path: 'C:/p' }],
    settings: { ...s.settings, defaultProvider: undefined, agentTools: true, agentMode: undefined },
  }));
  contents.useContents.setState({}, true);
  ui.useAgentUi.setState({ visibleThreadId: null, draft: null, selectedAgentRef: null });
});

it('starts a chat with the text and leaves the user where they are, also in the same empty draft', async () => {
  const draft = { agentRef: 'builtin:claude', projectId: 'p', model: null, permission: null };
  ui.useAgentUi.setState({ draft });
  contents.changeContent('draft:builtin:claude:p', { text: 'half a thought' });
  const { threadId } = await startRequest('make a card', { projectId: 'p' });
  expect(start).toHaveBeenCalledTimes(1);
  expect(start.mock.calls[0][0]).toMatchObject({ threadId, agentRef: 'builtin:claude', projectId: 'p', initialMessage: { text: 'make a card', attachments: [] } });
  expect(ui.useAgentUi.getState()).toMatchObject({ visibleThreadId: null, draft });
  expect(contents.contentOf('draft:builtin:claude:p').text).toBe('half a thought');
  expect(store.getS().settings.agentMode.openThreads).toEqual([threadId]);
});

it('takes the default provider when it is ready and has the unimux tools, else the first such one', async () => {
  const usual = (defaultProvider: string) => store.update((s: any) => ({ ...s, settings: { ...s.settings, defaultProvider } }));
  usual('codex');
  expect(await chosen()).toBe('builtin:codex');
  providers(view('claude'), view('codex', { agentReady: false }));
  expect(await chosen()).toBe('builtin:claude');
  usual('pi');
  providers(view('codex'), view('pi'));
  expect(await chosen()).toBe('builtin:codex');
});

it('also starts one while an earlier version has the unimux tools turned off', async () => {
  store.update((s: any) => ({ ...s, settings: { ...s.settings, agentTools: false } }));
  await startRequest('x', { projectId: 'p' });
  expect(start).toHaveBeenCalledTimes(1);
});

// As Rust `providers/view.rs` makes them: `agentReady` tells of the version alone, and a version below the minimum of Agent mode
// does not change the status.
const signedOut = { status: 'signInNeeded', signedIn: false };
const tooOld = { status: 'updateAvailable', agentReady: false };
const searched = { status: 'connecting', version: undefined, signedIn: null, agentReady: false };
const unchecked = { status: 'error', version: undefined, signedIn: null, agentReady: false };
const missing = { status: 'notInstalled', version: undefined, signedIn: null, agentReady: false };

it('passes over a provider that is signed out or too old while another one can work', async () => {
  for (const claude of [signedOut, tooOld, unchecked, missing]) {
    providers(view('claude', claude), view('codex'));
    expect(await chosen(), claude.status).toBe('builtin:codex');
  }
});

it('leaves it to the service while the version of the program is not known', async () => {
  for (const claude of [searched, unchecked]) {
    providers(view('claude', claude), view('codex', signedOut));
    expect(await chosen(), claude.status).toBe('builtin:claude');
  }
  // The default one is being looked for; of the others a ready one comes first.
  providers(view('claude', searched), view('codex'));
  expect(await chosen()).toBe('builtin:claude');
  providers(view('claude', searched), view('codex'), view('opencode', signedOut));
  store.update((s: any) => ({ ...s, settings: { ...s.settings, defaultProvider: 'opencode' } }));
  expect(await chosen()).toBe('builtin:codex');
});

it('says what is missing when no provider can work', async () => {
  const reason = async (over: object) => { providers(view('claude', over)); return failure(); };
  expect(await reason(signedOut)).toEqual({ code: 'signedOut' });
  expect(await reason(tooOld)).toEqual({ code: 'versionTooOld' });
  expect(await reason({ status: 'updateRequired', agentReady: false })).toEqual({ code: 'versionTooOld' });
  expect(await reason(missing)).toEqual({ code: 'notInstalled' });
  providers(view('claude', { enabled: false }), view('pi'));
  expect(await failure()).toEqual({ code: 'notInstalled' });
  expect(start).not.toHaveBeenCalled();
});

it('starts nothing in a project that is gone', async () => {
  store.update((s: any) => ({ ...s, projects: [] }));
  expect(await failure()).toEqual({ code: 'refused', key: 'Projekt już nie istnieje.' });
  expect(start).not.toHaveBeenCalled();
});

it('asks about a new folder, and leaves no tab behind when the user says no', async () => {
  const untrusted = { ok: false, code: 'folderUntrusted', folder: { path: 'C:/p', files: [] } };
  start.mockResolvedValue(untrusted);
  answer.mockResolvedValue(false);
  expect(await failure()).toMatchObject({ code: 'folderUntrusted' });
  expect(trustFolder).not.toHaveBeenCalled();
  expect(store.getS().settings.agentMode?.openThreads ?? []).toEqual([]);
  expect(ui.useAgentUi.getState()).toMatchObject({ visibleThreadId: null, draft: null });

  start.mockResolvedValueOnce(untrusted).mockImplementation(async ({ threadId }: any) => ({ ok: true, thread: { id: threadId, agentRef: 'builtin:claude', projectId: 'p' } }));
  trustFolder.mockResolvedValue({ ok: true });
  answer.mockResolvedValue(true);
  await startRequest('x', { projectId: 'p' });
  expect(trustFolder).toHaveBeenCalledWith('C:/p');
});
