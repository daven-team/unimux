// 1.2.8: the main window's side of the unimux tools for agents: the action listener (src/renderer/src/mcpApp.ts), the
// dialog queue (src/renderer/src/mcpDialogs.ts) and their agreement with unimux-mcp's registry (apptools/registry.rs).
import { readFileSync } from 'fs';
import { describe, expect, it, vi } from 'vitest';
import type { McpAppAnswer, McpAppRequest, McpConfirmRequest, McpSecretRequest } from '../src/shared/mcpApp';
import { mcpAppMessages } from '../src/shared/mcpAppMessages';
import { messages } from '../src/shared/messages';

vi.mock('../src/renderer/src/errorReport', () => ({ reportError: vi.fn() }));
// The group handlers load the renderer store (it reads window.mc as it loads) and, through notesUi and actions.ts, the
// terminal manager (xterm needs a DOM): a stubbed window, and no terminals.
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: { xterm: () => null, dispose: vi.fn(), focus: vi.fn(), has: () => false } }));
vi.mock('../src/renderer/src/terminals/terminalFind', () => ({ focusedTerminalCell: () => null }));
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
vi.stubGlobal('navigator', { languages: ['en-US'], language: 'en-US' });
vi.stubGlobal('window', {
  mc: {
    platform: 'linux',
    applyStateEdit: () => new Promise(() => undefined),
    loadSnapshot: () => new Promise(() => undefined),
    on: () => () => undefined,
  },
  setTimeout, clearTimeout,
  getSelection: () => null,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
});

// The renderer is not part of the node tsconfig: loaded through a variable, so tsc does not follow the import.
type WindowHandler = (args: Record<string, unknown>, ctx: { cellId: string; projectId: string | null }) => Promise<unknown>;
type Host = { onAction(cb: (r: McpAppRequest) => void): () => void; done(a: McpAppAnswer): Promise<unknown>; ready(): Promise<unknown> };
const appPath = '../src/renderer/src/mcpApp';
const { answerOf, startMcpApp, WINDOW_ACTIONS } = (await import(/* @vite-ignore */ appPath)) as {
  answerOf: (request: McpAppRequest, actions: Readonly<Record<string, WindowHandler>>) => Promise<McpAppAnswer>;
  startMcpApp: (host: Host, actions?: Readonly<Record<string, WindowHandler>>) => () => void;
  WINDOW_ACTIONS: Readonly<Record<string, WindowHandler>>;
};
const dialogsPath = '../src/renderer/src/mcpDialogs';
const { dialogQueue, dropDialog, receiveDialog } = (await import(/* @vite-ignore */ dialogsPath)) as {
  dialogQueue: () => ReadonlyArray<{ id: string; kind: 'confirm' | 'secret' }>;
  dropDialog: (id: string) => void;
  receiveDialog: (kind: 'confirm' | 'secret', request: McpConfirmRequest | McpSecretRequest) => void;
};

const registry = readFileSync('src-tauri/crates/unimux-mcp/src/apptools/registry.rs', 'utf8');

/** "<group>.<action>" of every registry entry that runs in the window (W) or the core (C). */
function registered(runs: 'W' | 'C'): string[] {
  const out: string[] = [];
  for (const m of registry.matchAll(/(?:read|write|once|ask)\(\s*"(\w+)",\s*"(\w+)",\s*(W|C)\b/g)) if (m[3] === runs) out.push(`${m[1]}.${m[2]}`);
  return out;
}

const request = (group: string, action: string, id = 'r1'): McpAppRequest => ({ id, cell: 'c1', projectId: 'p1', group, action, args: { action } });

/** A host that records the answers and lets the test deliver requests. */
function fakeHost() {
  let deliver: (r: McpAppRequest) => void = () => {};
  const answers: McpAppAnswer[] = [];
  let ready = 0;
  const host = {
    onAction: (cb: (r: McpAppRequest) => void) => { deliver = cb; return () => { deliver = () => {}; }; },
    done: async (a: McpAppAnswer) => { answers.push(a); return true; },
    ready: async () => { ready += 1; },
  };
  return { host, answers, send: (r: McpAppRequest) => deliver(r), readyCount: () => ready };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('mcpApp window actions', () => {
  it('has a handler for every window action of the registry and nothing else', () => {
    const window = registered('W');
    expect(window.length).toBeGreaterThan(30);
    expect(Object.keys(WINDOW_ACTIONS).sort()).toEqual([...window].sort());
    // Core actions never reach the window.
    for (const key of registered('C')) expect(WINDOW_ACTIONS[key], key).toBeUndefined();
  });

  it('answers an unknown action and a throwing handler with an error, a result with ok', async () => {
    const actions: Record<string, WindowHandler> = {
      'notes.list': async (_args, ctx) => ({ notes: [], project: ctx.projectId, cell: ctx.cellId }),
      'notes.get': async () => { throw new Error('Note not found.'); },
      'notes.open': async () => undefined,
    };
    expect(await answerOf(request('notes', 'nope'), actions)).toEqual({ id: 'r1', ok: false, error: 'Unknown app action notes.nope.' });
    expect(await answerOf(request('notes', 'get'), actions)).toEqual({ id: 'r1', ok: false, error: 'Note not found.' });
    expect(await answerOf(request('notes', 'list'), actions)).toEqual({ id: 'r1', ok: true, result: { notes: [], project: 'p1', cell: 'c1' } });
    expect(await answerOf(request('notes', 'open'), actions)).toEqual({ id: 'r1', ok: true, result: null });
    // An inherited property is not an action.
    expect((await answerOf(request('notes', 'constructor'), {})).ok).toBe(false);
  });

  it('leaves Settings open: what an agent shows waits under them', async () => {
    const [{ getUi, setUi }, { leaveSettings }] = await Promise.all(['store', 'settings/openSettings'].map((f) => import(/* @vite-ignore */ `../src/renderer/src/${f}`)));
    setUi({ settingsActive: true });
    await answerOf(request('notes', 'open'), { 'notes.open': async () => leaveSettings() });
    expect(getUi().settingsActive).toBe(true);
    leaveSettings();
    expect(getUi().settingsActive).toBe(false);
  });

  it('says it is ready, runs each request once and answers it', async () => {
    const calls: string[] = [];
    const { host, answers, send, readyCount } = fakeHost();
    const off = startMcpApp(host, { 'projects.list': async () => { calls.push('list'); return { projects: [] }; } });
    expect(readyCount()).toBe(1);
    send(request('projects', 'list', 'a'));
    send(request('projects', 'list', 'a'));
    send(request('projects', 'list', 'b'));
    await settle();
    expect(calls).toEqual(['list', 'list']);
    expect(answers.map((a) => a.id)).toEqual(['a', 'b']);
    off();
  });

  it('has no stub left: every window action of the spec has its own handler', () => {
    const stubs = Object.entries(WINDOW_ACTIONS).filter(([, handler]) => /Not implemented/.test(String(handler))).map(([key]) => key);
    expect(stubs).toEqual([]);
    expect(new Set(Object.values(WINDOW_ACTIONS)).size).toBe(Object.keys(WINDOW_ACTIONS).length);
  });
});

describe('mcp app dialogs', () => {
  it('queues requests oldest first, does not double a repeated one and drops a withdrawn one', () => {
    for (const d of dialogQueue()) dropDialog(d.id);
    receiveDialog('confirm', { id: 'c1', cell: 'x', cellName: 'Dev', actionKey: 'usunąć notatkę {target}', target: 'Plan' });
    receiveDialog('secret', { id: 's1', cell: 'x', cellName: 'Dev', target: 'web', prompt: { id: 'q', kind: 'password', user: 'root', endpoint: 'web:22', canSave: true, retry: false } });
    receiveDialog('confirm', { id: 'c1', cell: 'x', cellName: 'Dev', actionKey: 'usunąć notatkę {target}', target: 'Plan' });
    expect(dialogQueue().map((d) => `${d.kind}:${d.id}`)).toEqual(['confirm:c1', 'secret:s1']);
    receiveDialog('confirm', { id: 'c1', done: true });
    expect(dialogQueue().map((d) => d.id)).toEqual(['s1']);
    dropDialog('s1');
    expect(dialogQueue()).toEqual([]);
  });

  it('has every confirmation text of the registry in the messages', () => {
    const keys = [...registry.matchAll(/"([^"\n]*\{target\}[^"\n]*)"/g)].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(15);
    for (const key of keys) expect(Object.hasOwn(mcpAppMessages, key), key).toBe(true);
    expect(Object.hasOwn(messages, 'Agent {name} chce: {action}')).toBe(true);
  });
});
