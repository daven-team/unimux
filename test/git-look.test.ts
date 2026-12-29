// @vitest-environment jsdom
// The Git surfaces on the design system (1.3.0): the panel (changes, history, the details of a commit, the read-only bar), the
// diff and the clone and publish dialogs.
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';
// @ts-expect-error plain ESM script without types
import { TOKENS_CSS, parseTokens } from '../scripts/tokens-lib.mjs';

// Computed paths keep tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let h: any; let store: any; let git: any; let turns: any; let memory: any; let GitPanel: any; let GitCloneDialog: any; let GitDiffView: any; let ContextMenuHost: any; let toastRows: any;
// The marks of the file tree ask for the status of the project too, 400 ms after an operation: into a later test, whose `statusOf`
// would then name the wrong folder.
vi.mock('../src/renderer/src/git/gitBadges', async (original) => ({ ...await original<object>(), refreshGitBadges: () => undefined }));

let mounted: Mounted | null = null;
const calls: unknown[][] = [];
const ok = (data: unknown) => ({ ok: true, data });
const change = (path: string, extra: object = {}) => ({ path, x: ' ', y: 'M', staged: false, unstaged: true, untracked: false, conflict: false, ...extra });
const commit = (hash: string, parents: string[], refs: object[] = []) => ({ hash, short: hash.slice(0, 7), parents, author: 'Ada', at: 1700000000, subject: `Change ${hash}`, refs });
const DIFF = '--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +1,2 @@\n same\n-old\n+new\n';
let statusOf: string | undefined; let worktrees: any[] = []; let inView: any;
let worktreesAnswer: ((prefer?: string) => Promise<unknown>) | null = null; let commitAnswer: Promise<unknown> | null = null; let statusReads = 0;
let pullAnswer: unknown; let fetched: (() => unknown) | null = null; let pushAnswer: unknown;
let branches: object[] = [];
/** The reads of the panel in their order, with the worktree they were for; `held` answers one of them later. */
const reads: string[] = [];
const held: Record<string, Promise<unknown> | undefined> = {};
const read = async (channel: string, req: { worktree?: string } | undefined, answer: () => unknown) => { reads.push(req?.worktree ? `${channel} ${req.worktree}` : channel); await held[channel]; return answer(); };
const hold = (channel: string) => { let go = (): void => undefined; held[channel] = new Promise<void>((done) => { go = () => { delete held[channel]; done(); }; }); return () => act(async () => go()); };
const skips: number[] = [];
let logAnswer: ((skip: number) => object) | null = null; let stageAnswer: (() => unknown) | null = null;
let status: any; let trust: any; let diff: any; let cloneResult: Promise<unknown>;

beforeAll(async () => {
  const gitApi: Record<string, unknown> = {
    probe: async () => 'repo',
    trust: (_project: string, req: { worktree?: string }) => read('trust', req, () => (trust.error ? { ok: false, code: 'timeout', error: trust.error } : ok(trust))),
    status: (_project: string, req: { worktree?: string }) => read('status', req, () => { statusOf = req.worktree; statusReads++; return ok(status); }),
    // As the app answers: the folder that was asked for is marked.
    worktrees: async (_project: string, { prefer }: { prefer?: string }) => reads.push('worktrees') && worktreesAnswer?.(prefer) || ok(worktrees.map((w) => ({ ...w, preferred: w.path === prefer }))),
    branches: async () => ok([{ name: 'main', hash: 'a', current: true, remote: false, track: '' }, ...branches]),
    checkout: async (...args: unknown[]) => { calls.push(['checkout', ...args]); return ok({ message: 'done' }); },
    stage: async (...args: unknown[]) => { calls.push(['stage', ...args]); return stageAnswer?.() ?? ok({ message: 'done' }); },
    log: (_project: string, req: { skip: number; worktree?: string }) => skips.push(req.skip) && read('log', req, () => ok(logAnswer?.(req.skip) ?? { commits: [commit('c3', ['c2'], [{ name: 'main', kind: 'branch', current: true }, { name: 'origin/main', kind: 'remote' }, { name: 'v1', kind: 'tag' }]), commit('c2', ['c1']), commit('c1', [])], hasMore: false })),
    show: async () => ok({ message: 'Change c3\n\nMore', added: 2, deleted: 1, filesTruncated: false, files: [{ path: 'src/a.ts', status: 'M', added: 2, deleted: 1 }] }),
    diff: async () => ok(diff),
    clone: (...args: unknown[]) => { calls.push(['clone', ...args]); return cloneResult; },
    pull: async (...args: unknown[]) => { calls.push(['pull', ...args]); return typeof pullAnswer === 'function' ? pullAnswer() : pullAnswer; },
    push: async (...args: unknown[]) => { calls.push(['push', ...args]); return pushAnswer; },
    fetch: async (...args: unknown[]) => { calls.push(['fetch', ...args]); return fetched?.() ?? ok({ message: 'done' }); },
    // As the app: only what the question was about is granted.
    trustGrant: async (project: string, req: { seen?: string }) => { calls.push(['trustGrant', project, req]); return req.seen === trust.hash ? ok({ ...trust, state: 'trusted' }) : { ok: false, code: 'untrusted', error: 'not trusted' }; },
    commit: async (...args: unknown[]) => { calls.push(['commit', ...args]); return commitAnswer ?? ok({ message: 'done' }); },
  };
  const github = { status: async () => ({ signedIn: true, source: 'stored', login: 'ada', deviceFlow: true, storage: 'encrypted' }), publish: async (...args: unknown[]) => { calls.push(['publish', ...args]); return { ok: false, code: 'exists', error: 'Taken' }; } };
  const answers: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined, git: gitApi, github, pickFolder: async () => 'C:\\work',
    applyStateEdit: async (edit: { id: string }) => ({ revision: 1, editId: edit.id }),
    loadSnapshot: () => new Promise(() => undefined),
  };
  vi.stubGlobal('mc', new Proxy(answers, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => undefined;
  h = (await import('react')).createElement;
  store = await import(/* @vite-ignore */ `${base}store`);
  git = await import(/* @vite-ignore */ `${base}git/gitProbe`);
  turns = await import(/* @vite-ignore */ `${base}turnRefresh`);
  inView = await import(/* @vite-ignore */ `${base}git/worktreeInView`);
  memory = await import(/* @vite-ignore */ `${base}git/repoMemory`);
  ({ GitPanel } = await import(/* @vite-ignore */ `${base}components/GitPanel`));
  ({ GitCloneDialog } = await import(/* @vite-ignore */ `${base}components/GitClone`));
  ({ default: GitDiffView } = await import(/* @vite-ignore */ `${base}components/GitDiffView`));
  toastRows = await import(/* @vite-ignore */ `${base}ui/Toast`);
  ({ ContextMenuHost } = await import(/* @vite-ignore */ `${base}ui/ContextMenu`));
}, 60000);

beforeEach(() => act(async () => {
  calls.length = 0;
  worktrees = [];
  branches = [];
  worktreesAnswer = commitAnswer = fetched = logAnswer = stageAnswer = null;
  reads.length = 0;
  memory.forgetAllRepos();
  pushAnswer = ok({ message: 'done' });
  statusOf = undefined;
  localStorage.clear();
  toastRows.clearToasts();
  trust = { state: 'safe', keys: [] };
  status = {
    root: 'C:/p', parent: false, projectRelation: '', branch: 'main', head: 'c3', upstream: null, ahead: 0, behind: 0, initial: false, hasRemote: false, push: null, truncated: false,
    files: [change('src/a.ts'), change('b.ts', { x: 'M', y: ' ', staged: true, unstaged: false })],
  };
  diff = { text: DIFF, truncated: false, binary: false };
  cloneResult = Promise.resolve(ok({ path: 'C:\\work\\repo' }));
  store.useStore.setState((st: any) => ({ s: { ...st.s, activeProjectId: 'p', projects: [{ id: 'p', name: 'Alpha', path: 'C:/alpha', color: '#3b82f6', tabs: [], archive: [] }] } }));
  await git.refreshGitProbe('p');
}));
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  document.body.innerHTML = '';
});

const tid = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
/** Waits in short acts: React applies the updates of an act when it ends. */
const until = async (check: () => unknown) => {
  for (let i = 0; i < 600 && !check(); i++) await act(() => new Promise<void>((done) => { setTimeout(done, 25); }));
  expect(check()).toBeTruthy();
};
const openPanel = async () => { mounted = await mount(h('div', null, h(GitPanel), h(ContextMenuHost))); };
const openFromMenu = async (item: string) => {
  await openPanel();
  await until(() => tid('git-more'));
  await click(tid('git-more')!);
  await until(() => tid(item));
  await click(tid(item)!);
};

describe('the Git panel', () => {
  it('shows the worktree of the focused cell in CLI mode and the one of the chat in Agent mode', async () => {
    const setMode = (appMode: string) => act(async () => { store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode } })); });
    const worktree = (path: string) => ({ path, branch: path, head: 'c3', main: false, detached: false, allowed: true, isProject: false });
    worktrees = [{ ...worktree('C:/alpha'), isProject: true }, worktree('C:/alpha-wt-cell'), worktree('C:/alpha-wt-chat')];
    await act(async () => {
      const cell = { id: 'c1', profileId: 'claude', worktree: { path: 'C:/alpha-wt-cell', branch: 'mc/cell' } };
      store.useStore.setState((st: any) => ({ s: { ...st.s, projects: [{ ...st.s.projects[0], tabs: [{ id: 't', name: 'Grid', cells: [cell] }] }] } }));
      store.setUi({ focusedCellId: 'c1' });
      inView.setChatWorktree('C:/alpha-wt-chat');
    });
    await setMode('cli');
    await openPanel();
    await until(() => statusOf === 'C:/alpha-wt-cell');
    await setMode('agent');
    await until(() => statusOf === 'C:/alpha-wt-chat');
    // A chat that works in the project folder: not the worktree of a cell that nobody sees.
    await act(async () => { inView.setChatWorktree(undefined); });
    await until(() => statusOf === undefined);
    await setMode('cli');
    await until(() => statusOf === 'C:/alpha-wt-cell');
    await act(async () => { store.setUi({ focusedCellId: null }); });
  });

  describe('beside a chat', () => {
    const worktree = (path: string) => ({ path, branch: path, head: 'c3', main: false, detached: false, allowed: true, isProject: false });
    const look = (path?: string) => act(async () => { inView.setChatWorktree(path); });
    const message = () => tid('git-message') as HTMLTextAreaElement;
    const wait = (ms: number) => act(() => new Promise<void>((done) => { setTimeout(done, ms); }));
    const A = 'C:/alpha-wt-a'; const B = 'C:/alpha-wt-b';
    beforeEach(async () => {
      worktrees = [{ ...worktree('C:/alpha'), isProject: true }, worktree(A), worktree(B)];
      await act(async () => { store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'pl', appMode: 'agent' } })); });
      await look(A);
    });
    afterEach(async () => {
      await look(undefined);
      await act(async () => { store.update((s: any) => ({ ...s, settings: { ...s.settings, language: undefined, appMode: 'cli' } })); });
    });

    it('reads the changes again after a turn of the chat, and only of its folder', async () => {
      await openPanel();
      await until(() => statusOf === A && message());
      await wait(50);
      const before = statusReads;
      turns.noteThreadTurnEnd('p', B);
      await wait(1700);
      expect(statusReads).toBe(before);
      turns.noteThreadTurnEnd('p', A);
      await wait(700);
      expect([statusOf, statusReads]).toEqual([A, before + 1]);
      // Once more, for what the turn left running.
      await wait(1000);
      expect([statusOf, statusReads]).toEqual([A, before + 2]);
    });

    it('keeps the unfinished message of each chat, and a commit empties only its own', async () => {
      await openPanel();
      await until(() => statusOf === A && message());
      await typeInto(message(), 'fix login');
      await look(B);
      await until(() => statusOf === B && message());
      expect(message().value).toBe('');
      await typeInto(message(), 'new colors');
      await click(tid('git-submit')!);
      await until(() => message()?.value === '');
      expect(calls).toMatchObject([['commit', 'p', { message: 'new colors', worktree: B }]]);
      await look(A);
      await until(() => statusOf === A && message());
      expect(message().value).toBe('fix login');
      await typeInto(message(), '');
    });

    it('goes on with the chat in view when a commit of the one before it ends', async () => {
      let end = (_: unknown): void => undefined;
      commitAnswer = new Promise((done) => { end = done; });
      await openPanel();
      await until(() => statusOf === A && message());
      await typeInto(message(), 'fix login');
      await click(tid('git-submit')!);
      await look(B);
      await until(() => statusOf === B && message());
      const before = statusReads;
      await act(async () => { end(ok({ message: 'done' })); });
      await until(() => statusReads > before);
      expect(statusOf).toBe(B);
    });

    it('shows nothing of the chat before it until it is known where the new one works', async () => {
      await openPanel();
      await until(() => statusOf === A && message());
      let answer = (_: unknown): void => undefined;
      worktreesAnswer = () => new Promise((done) => { answer = done; });
      await look(B);
      expect(message()).toBeNull();
      expect(tid('git-panel')!.textContent).toBe('Wczytywanie…');
      await act(async () => { answer({ ok: false, code: 'timeout', error: 'Git is busy' }); });
      expect(message()).toBeNull();
      expect(tid('git-panel')!.textContent).toContain('Git is busy');
      expect(await axeViolations(tid('git-panel')!)).toEqual([]);
      worktreesAnswer = null;
      await click(tid('git-panel')!.querySelector('button')!);
      await until(() => statusOf === B && message());
    });

    it('keeps the shown worktree when a later read of the list fails', async () => {
      await openPanel();
      await until(() => statusOf === A && message());
      worktreesAnswer = () => Promise.reject(new Error('Git is busy'));
      reads.length = 0;
      await click(tid('git-more')!);
      await click(document.querySelector('[role^="menuitem"][data-action="refresh"]')!);
      await wait(50);
      expect(reads).toContain('worktrees');
      expect(statusOf).toBe(A);
      expect(message()).not.toBeNull();
    });
  });

  describe('after a file was added to the commit', () => {
    const page = (from: number) => Array.from({ length: 50 }, (_, i) => commit(`h${from + i}`, [`h${from + i + 1}`]));
    /** The next page begins after what is loaded. */
    const more = async () => { await click([...tid('git-log')!.querySelectorAll('button')].at(-1)!); await act(async () => undefined); return skips.at(-1); };
    const add = async () => {
      reads.length = 0;
      await click([...tid('git-change-src/a.ts')!.querySelectorAll('button')].at(-1)!);
      await until(() => calls.length && reads.includes('status'));
      await act(() => new Promise<void>((done) => { setTimeout(done, 50); }));
    };
    beforeEach(async () => {
      logAnswer = (skip) => ({ commits: page(skip), hasMore: true });
      await openPanel();
      await until(() => tid('git-commit-h0'));
      expect(await more()).toBe(50);
    });

    it('reads the changes only, and the commits that were loaded stay', async () => {
      stageAnswer = () => { status = { ...status, files: [change('src/a.ts', { x: 'M', y: ' ', staged: true, unstaged: false })] }; return ok({ message: 'done' }); };
      await add();
      expect([reads, tid('git-change-src/a.ts')!.dataset.group]).toEqual([['status'], 'staged']);
      expect(await more()).toBe(100);
    });

    it('looks at everything again when it was refused', async () => {
      stageAnswer = () => ({ ok: false, code: 'untrusted', error: 'no' });
      await add();
      expect([...reads].sort()).toEqual(['log', 'status', 'trust']);
    });
  });

  describe('opened again', () => {
    const wait = () => act(() => new Promise<void>((done) => { setTimeout(done, 30); }));
    const submit = () => tid('git-submit') as HTMLButtonElement;
    const writes = () => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="git-submit"], .git-group .git-row-actions button:last-child')];
    /** Seen once and closed; what the next opening reads waits for the test. */
    const again = async () => {
      await openPanel();
      await until(() => tid('git-commit-c3') && !submit().disabled);
      await typeInto(tid('git-message') as HTMLTextAreaElement, 'Again');
      await mounted!.unmount();
      reads.length = 0;
      const go = { trust: hold('trust'), status: hold('status'), log: hold('log') };
      await openPanel();
      return go;
    };
    afterEach(async () => { for (const channel of Object.keys(held)) delete held[channel]; await act(async () => memory.forgetAllRepos()); });

    it('shows what it knew at once, and writes only after the trust and then the changes were read anew', async () => {
      const go = await again();
      expect([!!tid('git-change-src/a.ts'), !!tid('git-commit-c3'), tid('git-panel')!.textContent]).toEqual([true, true, expect.not.stringContaining('Loading')]);
      const isShut = async () => {
        expect(writes().length).toBeGreaterThan(3);
        expect(writes().filter((button) => !button.disabled).length).toBe(0);
        // Not even a word about what is missing: that would be judged by the old changes.
        for (const text of ['', 'Again']) {
          await typeInto(tid('git-message') as HTMLTextAreaElement, text);
          await press(tid('git-message')!, 'Enter', { ctrlKey: true, code: 'Enter' });
        }
        expect([calls, toastRows.toastRows()]).toEqual([[], []]);
      };
      await isShut();
      expect(reads).toEqual(['log', 'trust']);
      await go.trust();
      await until(() => reads.includes('status'));
      expect(reads).toEqual(['log', 'trust', 'status']);
      await isShut();
      status = { ...status, files: [change('b.ts', { x: 'M', y: ' ', staged: true, unstaged: false })] };
      await go.status();
      await go.log();
      expect([!!tid('git-change-src/a.ts'), submit().disabled]).toEqual([false, false]);
      await press(tid('git-message')!, 'Enter', { ctrlKey: true, code: 'Enter' });
      await until(() => calls.length);
      expect(calls).toMatchObject([['commit', 'p', { message: 'Again' }]]);
      expect(reads.filter((name) => name === 'worktrees')).toEqual([]);
    });

    it('forgets a repository that is no longer trusted', async () => {
      const go = await again();
      trust = { state: 'untrusted', keys: ['core.fsmonitor'] };
      await go.trust();
      await until(() => document.querySelector('[role="alert"]'));
      expect([!!tid('git-changes'), reads.includes('status')]).toEqual([false, false]);
      await go.log();
      await mounted!.unmount();
      const goOn = hold('trust');
      await openPanel();
      expect(tid('git-panel')!.textContent).toBe('Loading…');
      await goOn();
    });

    it('says why it cannot read the folder instead of showing the old changes for good', async () => {
      const go = await again();
      trust = { error: 'Git is busy' };
      await go.trust();
      await until(() => tid('git-panel')!.textContent!.includes('Git is busy'));
      expect(!!tid('git-changes')).toBe(false);
      trust = { state: 'safe', keys: [] };
      await click(tid('git-panel')!.querySelector('button')!);
      await go.status();
      await until(() => !submit()?.disabled);
    });

    it('shows each worktree its own, and reads nothing in the project folder before it knows the worktree', async () => {
      const worktree = (path: string) => ({ path, branch: path, head: 'c3', main: false, detached: false, allowed: true, isProject: false });
      const [A, B] = ['C:/alpha-wt-a', 'C:/alpha-wt-b'];
      const look = (path?: string) => act(async () => { inView.setChatWorktree(path); });
      const seen = () => [...document.querySelectorAll<HTMLElement>('.git-group [data-group]')].map((row) => row.dataset.testid);
      const only = (path: string) => { status = { ...status, files: [change(path)] }; logAnswer = () => ({ commits: [commit(`of-${path}`, [])], hasMore: false }); };
      worktrees = [{ ...worktree('C:/alpha'), isProject: true }, worktree(A), worktree(B)];
      await act(async () => { store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode: 'agent' } })); });
      try {
        await look(A);
        only('in-a.ts');
        await openPanel();
        await until(() => statusOf === A && tid('git-commit-of-in-a.ts'));
        expect(reads).toEqual(['worktrees', `trust ${A}`, `status ${A}`, `log ${A}`]);
        only('in-b.ts');
        await look(B);
        await until(() => statusOf === B && tid('git-commit-of-in-b.ts'));
        const go = [hold('trust'), hold('log')];
        await look(A);
        expect([seen(), !!tid('git-commit-of-in-a.ts'), !!tid('git-commit-of-in-b.ts')]).toEqual([['git-change-in-a.ts'], true, false]);
        only('in-a.ts');
        for (const goOn of go) await goOn();
        await wait();
      } finally {
        await look(undefined);
        await act(async () => { store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode: 'cli' } })); });
      }
    });

    describe('for a chat that has got its worktree back since', () => {
      const W = 'C:/alpha-wt-w';
      const look = (path?: string) => act(async () => { inView.setChatWorktree(path); });
      const setMode = (appMode: string) => act(async () => { store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode } })); });
      const project = { path: 'C:/alpha', branch: 'main', head: 'c3', main: true, detached: false, allowed: true, isProject: true };
      let answer: (_: unknown) => void;
      /** Seen while the worktree was gone, so in the project folder; now the list of the worktrees is late. */
      const openLate = async (isSeen: () => unknown) => {
        worktrees = [project];
        await setMode('agent');
        await look(W);
        await openPanel();
        await until(isSeen);
        await mounted!.unmount();
        reads.length = 0;
        worktreesAnswer = () => new Promise((done) => { answer = done; });
        await openPanel();
      };
      const tell = (data: unknown) => act(async () => answer(data));
      afterEach(async () => { await mounted?.unmount(); mounted = null; await look(undefined); await setMode('cli'); });

      it('writes nothing in the project folder before the list says where the chat works, and says why it does not', async () => {
        await openLate(() => tid('git-commit-c3') && tid('git-submit') && !document.querySelector('.git-group button:disabled'));
        await until(() => reads.includes('status'));
        await wait();
        expect(writes().length).toBeGreaterThan(3);
        expect(writes().filter((button) => !button.disabled).length).toBe(0);
        await typeInto(tid('git-message') as HTMLTextAreaElement, 'Not here');
        await press(tid('git-message')!, 'Enter', { ctrlKey: true, code: 'Enter' });
        expect(calls).toEqual([]);
        await tell({ ok: false, code: 'timeout', error: 'Git is busy' });
        expect([!!tid('git-changes'), !!submit()]).toEqual([false, false]);
        expect(tid('git-panel')!.textContent).toContain('Git is busy');
        worktreesAnswer = null;
        worktrees = [project, { ...project, path: W, branch: 'w', main: false, isProject: false }];
        await click(tid('git-panel')!.querySelector('button')!);
        await until(() => statusOf === W && submit());
      });

      it('takes no trust for the project folder before that either', async () => {
        trust = { state: 'untrusted', keys: ['core.fsmonitor'] };
        const grant = () => document.querySelector<HTMLButtonElement>('.git-callout .ui-button--primary');
        await openLate(() => grant() && !grant()!.disabled);
        await until(() => reads.includes('trust') && grant());
        await wait();
        expect(grant()!.disabled).toBe(true);
        await tell(ok([{ ...project, preferred: false }]));
        await until(() => !grant()!.disabled);
      });
    });
  });

  describe('what was opened for a folder that the panel has left', () => {
    const worktree = (path: string) => ({ path, branch: path, head: 'c3', main: false, detached: false, allowed: true, isProject: false });
    const [A, B] = ['C:/alpha-wt-a', 'C:/alpha-wt-b'];
    const look = (path?: string) => act(async () => { inView.setChatWorktree(path); });
    const setMode = (appMode: string) => act(async () => { store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode } })); });
    const item = (label: string) => [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent!.startsWith(label));
    const said = () => toastRows.toastRows().map((row: any) => row.text ?? row.message ?? JSON.stringify(row)).join();
    /** Both folders were seen, and the panel shows A as it is now. */
    const start = async () => {
      worktrees = [{ ...worktree('C:/alpha'), isProject: true }, worktree(A), worktree(B)];
      status = { ...status, files: [] };
      branches = [{ name: 'next', hash: 'b', current: false, remote: false, track: '' }];
      await setMode('agent');
      await look(B);
      await openPanel();
      await until(() => statusOf === B && tid('git-commit-c3'));
      await look(A);
      await until(() => statusOf === A && document.querySelector('.git-branch'));
      await act(() => new Promise<void>((done) => { setTimeout(done, 50); }));
      reads.length = 0;
    };
    afterEach(async () => { await mounted?.unmount(); mounted = null; await look(undefined); await setMode('cli'); });

    it('publishes nothing: the dialog goes with its folder', async () => {
      await start();
      await click([...document.querySelectorAll('button')].find((el) => el.textContent === 'Publish to GitHub')!);
      const button = () => tid('dialog-git-publish-publish') as HTMLButtonElement | null;
      await until(() => button() && !button()!.disabled);
      const go = [hold('trust'), hold('status')];
      await look(B);
      await until(() => reads.includes(`trust ${B}`));
      const left = button();
      if (left) await click(left);
      expect([!!left, calls]).toEqual([false, []]);
      for (const goOn of go) await goOn();
    });

    it('switches no branch from a menu that stayed open, and says why', async () => {
      await start();
      await click(document.querySelector('.git-branch')!);
      await until(() => item('next'));
      await look(B);
      await until(() => statusOf === B);
      await click(item('next')!);
      await until(() => toastRows.toastRows().length);
      expect(calls).toEqual([]);
      expect(said()).toContain('shows another folder now');
    });

    it('pushes nothing on the answer to a question about it, also when the project changed', async () => {
      status = { ...status, upstream: 'origin/main', ahead: 1, hasRemote: true, push: { remote: 'origin', branch: 'main', url: 'https://example.com/r.git', urlId: 'abcdef0123456789', setUpstream: false } };
      await start();
      const goOn = [
        async () => { await look(B); await until(() => statusOf === B); },
        async () => {
          const beta = { id: 'q', name: 'Beta', path: 'C:/beta', color: '#3b82f6', tabs: [], archive: [] };
          await act(async () => { store.useStore.setState((st: any) => ({ s: { ...st.s, activeProjectId: 'q', projects: [...st.s.projects, beta] } })); });
        },
      ];
      for (const leave of goOn) {
        await until(() => tid('git-more') && !(tid('git-sync') as HTMLButtonElement).disabled);
        await click(tid('git-more')!);
        await until(() => item('Push'));
        await click(item('Push')!);
        await until(() => store.getUi().dialog);
        const { onChoose } = store.getUi().dialog;
        await leave();
        await act(async () => { onChoose('push'); });
        expect(calls).toEqual([]);
      }
    });

    describe('ends what was started in it', () => {
      const target = { remote: 'origin', branch: 'main', url: 'https://example.com/r.git', urlId: 'abcdef0123456789', setUpstream: false };
      /** The panel goes on to B, and there everything is read, while `channel` still runs for A. */
      const leaveDuring = async (channel: 'fetch' | 'stage', begin: () => Promise<void>) => {
        let end = (): void => undefined;
        const answer = new Promise((done) => { end = () => done({ ok: true, data: { message: 'done' } }); });
        if (channel === 'fetch') fetched = () => answer; else stageAnswer = () => answer;
        await begin();
        await until(() => calls.some(([name]) => name === channel));
        await look(B);
        await until(() => statusOf === B);
        await act(async () => { end(); });
      };
      const done = () => calls.map(([channel, , req]: any[]) => [channel, req.worktree]);
      afterEach(() => { fetched = null; stageAnswer = null; pullAnswer = undefined; });

      it('a sync pulls after the fetch, and pushes on the answer to its question', async () => {
        status = { ...status, upstream: 'origin/main', ahead: 1, behind: 1, hasRemote: true, push: target };
        await start();
        pullAnswer = ok({ message: 'done' });
        await until(() => !(tid('git-sync') as HTMLButtonElement).disabled);
        await leaveDuring('fetch', () => click(tid('git-sync')!));
        await until(() => store.getUi().dialog);
        expect(done()).toEqual([['fetch', A], ['pull', A]]);
        expect(store.getUi().dialog.body, 'it says which folder it is about').toContain(A);
        await act(async () => { store.getUi().dialog.onChoose('push'); });
        await until(() => calls.length > 2);
        expect(done()[2]).toEqual(['push', A]);
      });

      it('"Commit everything" commits what it has staged', async () => {
        await start();
        status = { ...status, files: [change('src/a.ts')] };
        await click(tid('git-more')!);
        await click(item('Refresh')!);
        await until(() => tid('git-submit')?.textContent === 'Commit everything');
        await typeInto(tid('git-message') as HTMLTextAreaElement, 'All of it');
        await leaveDuring('stage', () => click(tid('git-submit')!));
        await until(() => calls.length > 1);
        expect(done()).toEqual([['stage', A], ['commit', A]]);
      });
    });
  });

  it('asks again when what the repository can start changed behind the question about trust', async () => {
    trust = { state: 'untrusted', keys: ['hooks/pre-commit'], hash: 'a' };
    await openPanel();
    const grant = () => document.querySelector<HTMLButtonElement>('.git-callout .ui-button--primary');
    await until(grant);
    await click(grant()!);
    await until(() => store.getUi().dialog);
    trust = { state: 'untrusted', keys: ['core.sshcommand', 'hooks/pre-commit'], hash: 'b' };
    await act(async () => { store.getUi().dialog.onChoose('trust'); });
    await until(() => store.getUi().dialog?.body.includes('core.sshcommand'));
    // The same names, but another program in the hook.
    trust = { ...trust, hash: 'c' };
    const asked = store.getUi().dialog;
    await act(async () => { asked.onChoose('trust'); });
    await until(() => store.getUi().dialog && store.getUi().dialog !== asked);
    expect(!!grant()).toBe(true);
    await act(async () => { store.getUi().dialog.onChoose('trust'); });
    await until(() => !grant());
    expect(calls.map(([channel, , req]: any[]) => [channel, req.seen])).toEqual([['trustGrant', 'a'], ['trustGrant', 'b'], ['trustGrant', 'c']]);
  });

  it('commits the staged file with the typed message', async () => {
    await openPanel();
    await until(() => tid('git-message') && tid('git-commit-c3'));
    await typeInto(tid('git-message') as HTMLTextAreaElement, 'Fix it');
    await click(tid('git-submit')!);
    await until(() => calls.some((c) => c[0] === 'commit'));
    expect(calls).toMatchObject([['commit', 'p', { message: 'Fix it' }]]);
  });

  it('commits everything at the click when nothing is staged, as the button says, and asks before a push', async () => {
    status = { ...status, upstream: 'origin/main', hasRemote: true, push: { remote: 'origin', branch: 'main', url: 'https://example.com/r.git', urlId: 'abcdef0123456789', setUpstream: false }, files: [change('src/a.ts'), change('new.ts', { x: '?', y: '?', untracked: true })] };
    await openPanel();
    await until(() => tid('git-submit')?.textContent === 'Commit everything');
    await typeInto(tid('git-message') as HTMLTextAreaElement, 'All of it');
    await click(document.querySelector('.git-split-more')!);
    await until(() => document.querySelector('[role="menu"]'));
    await click([...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent!.startsWith('Commit everything and push'))!);
    await until(() => store.getUi().dialog);
    expect(calls).toMatchObject([['stage', 'p', { all: true }], ['commit', 'p', { message: 'All of it' }]]);
    expect(store.getUi().dialog.title).toMatch(/^Push /);
    await act(async () => { store.getUi().dialog.onChoose(null); });
    expect(calls.some((c) => c[0] === 'push')).toBe(false);
  });

  it('does not promise everything while some files are staged or conflicts are left', async () => {
    await openPanel();
    await until(() => tid('git-submit'));
    expect(tid('git-submit')!.textContent).toBe('Commit changes');
    await mounted!.unmount();
    status = { ...status, files: [change('src/a.ts'), change('b.ts', { x: 'U', y: 'U', conflict: true })] };
    await openPanel();
    await until(() => tid('git-submit'));
    expect(tid('git-submit')!.textContent).toBe('Commit changes');
  });

  describe('switching to another branch', () => {
    const pick = async () => {
      branches = [{ name: 'next', hash: 'b', current: false, remote: false, track: '' }];
      await openPanel();
      await until(() => document.querySelector('.git-branch'));
      await click(document.querySelector('.git-branch')!);
      await until(() => [...document.querySelectorAll('[role="menuitem"]')].some((el) => el.textContent === 'next'));
      await click([...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === 'next')!);
    };

    it('is done at the click in a clean folder', async () => {
      status = { ...status, files: [] };
      await pick();
      await until(() => calls.length);
      expect([calls[0].slice(0, 2), (calls[0][2] as any).branch, store.getUi().dialog]).toEqual([['checkout', 'p'], 'next', null]);
    });

    it('is refused while there are uncommitted changes', async () => {
      await pick();
      await until(() => toastRows.toastRows().length);
      expect([calls, store.getUi().dialog]).toEqual([[], null]);
    });

    it('asks where it starts programs of the repository', async () => {
      status = { ...status, files: [] };
      trust = { state: 'trusted', keys: ['core.fsmonitor'] };
      await pick();
      await until(() => store.getUi().dialog);
      expect([store.getUi().dialog.title, calls]).toEqual(['Switch to branch “next”?', []]);
      await act(async () => { store.getUi().dialog.onChoose(null); });
      expect(calls).toEqual([]);
    });
  });

  it('keeps an unfinished message while the panel is closed, and empties it with the commit', async () => {
    const message = () => tid('git-message') as HTMLTextAreaElement;
    await openPanel();
    await until(message);
    await typeInto(message(), 'Half a mess');
    await mounted!.unmount();
    await openPanel();
    await until(message);
    expect(message().value).toBe('Half a mess');
    await click(tid('git-submit')!);
    await until(() => message().value === '');
  });

  it('folds each section and each group with a named, focusable button', async () => {
    await openPanel();
    await until(() => tid('git-change-src/a.ts') && tid('git-commit-c3'));
    const group = tid('git-change-src/a.ts')!.parentElement!.querySelector('button[aria-expanded]')!;
    await click(group);
    expect([group.getAttribute('aria-expanded'), !!tid('git-change-src/a.ts')]).toEqual(['false', false]);
    const toggle = tid('git-history-head')!.querySelector('button[aria-expanded]')!;
    expect(toggle.textContent).not.toBe('');
    await click(toggle);
    expect([toggle.getAttribute('aria-expanded'), tid('git-history')!.dataset.state]).toEqual(['false', 'collapsed']);
  });

  it('shows the changes to who had folded them away in 1.2.8, where a head stayed to open them', async () => {
    localStorage.setItem('mc-git-changes-v1', JSON.stringify({ view: 'tree', sort: 'name', collapsed: true }));
    await openPanel();
    await until(() => tid('git-change-src/a.ts'));
    expect([tid('git-message-box'), tid('git-submit')]).not.toContain(null);
    // What else was chosen there still holds.
    expect(tid('git-dir')).not.toBeNull();
  });

  it('shows the refs of a commit and opens its details and back', async () => {
    await openPanel();
    await until(() => tid('git-commit-c3'));
    const row = tid('git-commit-c3')!;
    expect(row.textContent).toContain('main');
    expect(row.querySelector('[role="img"]')!.textContent).toBe('origin/main');
    expect(await axeViolations(tid('git-log')!)).toEqual([]);
    await press(row, 'Enter');
    await until(() => tid('git-details-file'));
    expect(await axeViolations(tid('git-details')!)).toEqual([]);
    await click(tid('git-details')!.querySelector('button')!);
    await until(() => tid('git-log'));
  });

  it('draws the graph as high as a row', async () => {
    const { GRAPH_ROW } = await import(/* @vite-ignore */ `${base}components/GitGraph`);
    expect(`${GRAPH_ROW}px`).toBe(parseTokens(readFileSync(TOKENS_CSS, 'utf8'))['--row-h']);
  });

  it('draws only the line of the current branch in the accent, whatever was merged into it', async () => {
    const { branchLine } = await import(/* @vite-ignore */ `${base}components/GitGraph`);
    const list = [commit('x', ['b']), commit('m', ['b', 's'], [{ name: 'main', kind: 'branch', current: true }]), commit('s', ['a']), commit('b', ['a'])];
    expect([...branchLine(list)]).toEqual(['m', 'b', 'a']);
    expect(branchLine([commit('x', ['b'])]).size).toBe(0);
  });

  it('fills the Commit button once there is a message or something put into the commit', async () => {
    const isFilled = () => tid('git-submit')!.classList.contains('ui-button--primary');
    status = { ...status, files: [change('src/a.ts')] };
    await openPanel();
    await until(() => tid('git-submit'));
    expect(isFilled()).toBe(false);
    await typeInto(tid('git-message') as HTMLTextAreaElement, 'fix');
    expect(isFilled()).toBe(true);
    await typeInto(tid('git-message') as HTMLTextAreaElement, '');
    expect(isFilled()).toBe(false);
  });

  it('opens the search of the history from its icon, and Escape gives the keyboard back to it', async () => {
    await openPanel();
    await until(() => tid('git-search-open'));
    expect(tid('git-search')).toBeNull();
    await click(tid('git-search-open')!);
    const field = () => document.querySelector<HTMLInputElement>('[data-testid="git-search"] input, input[data-testid="git-search"]');
    await until(field);
    expect(document.activeElement).toBe(field());
    await press(field()!, 'Escape');
    await until(() => !field());
    expect(document.activeElement).toBe(tid('git-search-open'));
  });

  it('keeps the name of the current branch readable in a narrow history', async () => {
    await openPanel();
    await until(() => tid('git-commit-c3'));
    const chips = [...tid('git-commit-c3')!.querySelectorAll('.is-current')];
    expect(chips.map((el) => el.textContent)).toEqual(['main']);
    // It does not shrink, and its limit is a share of the row: in a wide panel a long name shows whole.
    const css = readFileSync('src/renderer/src/components/gitPanel.css', 'utf8');
    const rule = css.match(/\.git-ref\.is-current \{([^}]*)\}/)![1];
    expect(rule).toContain('flex: none');
    expect(Number(rule.match(/max-width: (\d+)%/)![1])).toBeGreaterThanOrEqual(50);
  });

  it('announces a repository that can start programs and folds the note', async () => {
    trust = { state: 'untrusted', keys: ['core.fsmonitor'] };
    await openPanel();
    await until(() => document.querySelector('[role="alert"]'));
    const alert = document.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain('core.fsmonitor');
    expect(tid('git-changes')).toBeNull();
    await click(alert.querySelectorAll('button')[1]);
    expect([document.querySelector('[role="alert"]'), document.querySelectorAll('[role="note"] button').length]).toEqual([null, 1]);
  });
});

describe('the one button of the server', () => {
  const push = { remote: 'origin', branch: 'main', url: 'https://example.com/r.git', urlId: 'abcdef0123456789', setUpstream: false };
  const start = async (ahead: number, behind: number) => {
    status = { ...status, upstream: 'origin/main', hasRemote: true, ahead, behind, push };
    pullAnswer = ok({ message: 'done' });
    await openPanel();
    await until(() => tid('git-sync') && !(tid('git-sync') as HTMLButtonElement).disabled);
  };
  const done = () => calls.map(([name]) => name);
  const dialog = () => store.getUi().dialog;
  const toasts = (): string[] => toastRows.toastRows().map((toast: { text: string }) => toast.text);

  it('looks for news when there is nothing to do', async () => {
    await start(0, 0);
    expect(tid('git-sync')!.textContent).toContain('Sync');
    await click(tid('git-sync')!);
    await until(() => toasts().length);
    expect([done(), toasts()]).toEqual([['fetch'], [expect.stringContaining('fetch')]]);
  });

  it('pulls without a question and never merges for that', async () => {
    await start(0, 2);
    await click(tid('git-sync')!);
    await until(() => done().includes('pull'));
    expect([done(), (calls[1][2] as { merge?: boolean }).merge, dialog()]).toEqual([['fetch', 'pull'], undefined, null]);
  });

  it('pulls first and pushes only after the answer, counted anew', async () => {
    await start(1, 2);
    expect(tid('git-sync')!.getAttribute('aria-label')).toContain('Pull 2, push 1');
    // The pull made a commit that joins both sides: the question keeps the number of the button and says what else goes.
    pullAnswer = () => { status = { ...status, ahead: 2, behind: 0 }; return ok({ message: 'done', summary: { kind: 'pulled', commits: 2, files: 1, merged: true } }); };
    await click(tid('git-sync')!);
    await until(dialog);
    expect([done(), (calls[1][2] as { merge?: boolean }).merge]).toEqual([['fetch', 'pull'], true]);
    expect(dialog().title).toBe('Push 1 commit?');
    expect(dialog().body).toContain('A new commit that joins both sides goes with them.');
    expect(dialog().body).toContain('origin/main');
    expect(toasts().at(-1)).toContain('Commits pulled: 2');
    await act(async () => dialog().onChoose(null));
    expect(done()).toEqual(['fetch', 'pull']);
    await until(() => !(tid('git-sync') as HTMLButtonElement).disabled);
    await click(tid('git-sync')!);
    await until(dialog);
    await act(async () => dialog().onChoose('push'));
    await until(() => done().includes('push'));
    expect(calls.at(-1)![2]).toMatchObject({ remote: 'origin', branch: 'main', urlId: push.urlId });
  });

  it('does not push when the pull failed', async () => {
    await start(1, 2);
    pullAnswer = { ok: false, code: 'failed', error: 'no' };
    await click(tid('git-sync')!);
    await until(() => done().includes('pull') && !(tid('git-sync') as HTMLButtonElement).disabled);
    expect([done(), dialog()]).toEqual([['fetch', 'pull'], null]);
  });

  it('gets out of a push that the server refuses for a commit nobody has fetched', async () => {
    // Somebody else pushed: the panel still says "1 to send". The server refuses a push until their commit is here.
    let isHere = false;
    await start(1, 0);
    fetched = () => { if (!isHere) status = { ...status, behind: 1 }; return ok({ message: 'done' }); };
    pullAnswer = () => { isHere = true; status = { ...status, ahead: 2, behind: 0 }; return ok({ message: 'done', summary: { kind: 'pulled', commits: 1, files: 1, merged: true } }); };
    await click(tid('git-sync')!);
    await until(dialog);
    expect(done()).toEqual(['fetch', 'pull']);
    await act(async () => dialog().onChoose('push'));
    await until(() => done().includes('push'));

    // They were faster while the question stood there: the next press asks the server again, not only for the same push.
    await until(() => !(tid('git-sync') as HTMLButtonElement).disabled);
    calls.length = 0;
    isHere = false;
    await click(tid('git-sync')!);
    await until(dialog);
    expect(done()).toEqual(['fetch', 'pull']);
    await act(async () => dialog().onChoose(null));
  });

  it('sends nothing when the server does not answer', async () => {
    await start(1, 0);
    fetched = () => ({ ok: false, code: 'failed', error: 'fatal: no network' });
    await click(tid('git-sync')!);
    await until(() => done().length && !(tid('git-sync') as HTMLButtonElement).disabled);
    expect([done(), dialog()]).toEqual([['fetch'], null]);
    expect(toasts().at(-1)).toContain('no network');
  });

  it('names the acts in its menu as the button does, and has a sign of its own', async () => {
    await start(1, 1);
    await click(tid('git-more')!);
    const item = (id: string) => document.querySelector(`[role^="menuitem"][data-action="${id}"]`);
    await until(() => item('pull'));
    expect(['pull', 'push', 'refresh'].map((id) => item(id)!.textContent)).toEqual(['Pull', 'Push', 'Refresh']);
    expect(tid('git-sync')!.querySelector('svg')!.innerHTML).not.toBe(item('refresh')!.querySelector('svg')!.innerHTML);
    expect(item('show-changes')).toBeNull();
  });

  it('keeps its word while the name of the branch can be read, whatever the width of the panel is', async () => {
    const width = { full: 0, room: 0 };
    const size = (key: 'scrollWidth' | 'clientWidth', value: () => number) => Object.defineProperty(HTMLElement.prototype, key, { configurable: true, get(this: HTMLElement) { return this.matches('.git-branch > *') ? value() : 0; } });
    const before = ['scrollWidth', 'clientWidth'].map((key) => [key, Object.getOwnPropertyDescriptor(HTMLElement.prototype, key)] as const);
    size('scrollWidth', () => width.full);
    size('clientWidth', () => width.room);
    try {
      const isTight = async (full: number, room: number) => {
        Object.assign(width, { full, room });
        await mounted?.unmount();
        await start(0, 0);
        return tid('git-bar')!.classList.contains('is-tight');
      };
      expect(await isTight(30, 30)).toBe(false);
      expect(await isTight(200, 100)).toBe(false);
      expect(await isTight(200, 40)).toBe(true);
      expect(await isTight(60, 40)).toBe(true);
    } finally {
      for (const [key, was] of before) if (was) Object.defineProperty(HTMLElement.prototype, key, was); else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key];
    }
  });
});

describe('the diff of a file', () => {
  it('has one head with what is compared, and goes from change to change', async () => {
    diff = { text: '--- a/a.ts\n+++ b/a.ts\n@@ -1,4 +1,4 @@\n-old\n+new\n same\n+more\n', truncated: false, binary: false };
    mounted = await mount(h(GitDiffView, { projectId: 'p', source: 'commit', hash: '53ff56b0c1', path: 'src/a.ts' }));
    await until(() => tid('git-diff'));
    expect(document.querySelectorAll('.ui-work-head')).toHaveLength(1);
    expect(tid('file-editor-toolbar')!.textContent).toContain('a.ts');
    expect(tid('file-editor-toolbar')!.textContent).toContain('53ff56b');
    const at = () => tid('git-diff-at')!.textContent;
    await click(tid('git-diff-next')!);
    expect(at()).toBe('1/2');
    await click(tid('git-diff-next')!);
    expect(at()).toBe('2/2');
    await click(tid('git-diff-previous')!);
    expect(at()).toBe('1/2');
  });

  it('has the lines of a long diff in blocks, in their order, and still goes from change to change', async () => {
    const open = async (lines: number) => {
      await mounted?.unmount();
      // A change on every hundredth line.
      const text = Array.from({ length: lines }, (_, i) => (i % 100 === 50 ? `+new ${i}` : ` line ${i}`)).join('\n');
      diff = { text: `--- a/a.ts\n+++ b/a.ts\n@@ -1,${lines} +1,${lines} @@\n${text}\n`, truncated: false, binary: false };
      mounted = await mount(h(GitDiffView, { projectId: 'p', source: 'working', path: `${lines}.ts` }));
      await until(() => tid('git-diff-line'));
    };
    const blocks = () => [...tid('git-diff')!.querySelectorAll('.git-diff-block')].map((el) => [el.children.length, (el as HTMLElement).style.getPropertyValue('--lines')]);
    await open(99);
    expect(blocks()).toEqual([]);
    await open(250);
    expect(blocks()).toEqual([[100, '100'], [100, '100'], [51, '51']]);
    const lines = [...document.querySelectorAll<HTMLElement>('[data-testid="git-diff-line"]')];
    expect(lines.map((line) => Number(line.dataset.line))).toEqual(Array.from({ length: 251 }, (_, i) => i));
    expect(lines.at(-1)!.textContent).toBe('248250line 249');
    const shown: string[] = [];
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) { shown.push(this.querySelector('.code')!.textContent!); });
    for (const way of ['next', 'next', 'previous']) await click(tid(`git-diff-${way}`)!);
    scroll.mockRestore();
    expect(shown).toEqual(['new 50', 'new 150', 'new 50']);
  });

  it('goes on from what is on the screen when long lines above it were never drawn', async () => {
    const finder: { current: ((replace: boolean) => void) | null } = { current: null };
    // A change on every twentieth line; line 0 is the head of the hunk.
    const text = Array.from({ length: 599 }, (_, i) => (i % 20 === 10 ? `+new ${i}` : ` line ${i}`)).join('\n');
    diff = { text: `--- a/a.ts\n+++ b/a.ts\n@@ -1,599 +1,599 @@\n${text}\n`, truncated: false, binary: false };
    mounted = await mount(h(GitDiffView, { projectId: 'p', source: 'working', path: 'wrapped.ts', finder }));
    await until(() => tid('git-diff-line'));
    // Every line takes three rows, a block that was not drawn has the place of one row each: its lines reach over the next ones.
    const tall = 54;
    const drawn = 2;
    const blockTop = (n: number) => n * 1800 + (n > drawn ? 3600 : 0);
    const scrolled = blockTop(drawn) + 50 * tall;
    const measured = new Set<number>();
    const rect = (top: number, height: number) => ({ top, height, bottom: top + height }) as DOMRect;
    const blockOf = (el: Element) => [...el.parentElement!.children].indexOf(el);
    const layout = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.classList.contains('git-diff-block')) return rect(blockTop(blockOf(this)) - scrolled, blockOf(this) === drawn ? 5400 : 1800);
      const line = (this as HTMLElement).dataset.line;
      if (line === undefined) return rect(0, 600);
      measured.add(Math.floor(Number(line) / 100));
      return rect(blockTop(Math.floor(Number(line) / 100)) - scrolled + (Number(line) % 100) * tall, tall);
    });
    const shown: string[] = [];
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) { shown.push(this.querySelector('.code')!.textContent!); });
    try {
      // Line 250 is the first one on the screen.
      await click(tid('git-diff-next')!);
      await click(tid('git-diff-previous')!);
      expect(shown.splice(0)).toEqual(['new 250', 'new 230']);
      await click(tid('git-diff-previous')!);
      expect(shown.splice(0)).toEqual(['new 230']);
      await act(async () => finder.current!(false));
      const input = tid('find-widget')!.querySelector('input')!;
      const current = () => document.querySelector('.find-mark.current')?.closest('.code')!.textContent;
      await typeInto(input, 'new');
      await until(() => current() === 'new 250');
      expect(shown).toEqual([]);
      expect([...measured]).toEqual([drawn]);
      // Its place would be on the screen, were it drawn.
      await typeInto(input, 'new 190');
      await until(() => current() === 'new 190');
      expect(shown).toEqual(['new 190']);
    } finally {
      scroll.mockRestore();
      layout.mockRestore();
    }
  });

  it('names a moved file once and says where it was in words', async () => {
    const head = async (oldPath: string, path: string) => {
      await mounted?.unmount();
      mounted = await mount(h(GitDiffView, { projectId: 'p', source: 'staged', path, oldPath }));
      const step = document.querySelector('.ui-work-head__step')!;
      return [document.querySelector('.ui-work-head h2')!.textContent, document.querySelector('.ui-work-head__state')!.textContent, step.getAttribute('title')];
    };
    expect(await head('src/db/Old.tsx', 'src/db/New.tsx')).toEqual(['New.tsx', 'Before: Old.tsx', 'src/db/New.tsx\nBefore: src/db/Old.tsx\nStaged']);
    // Only the folder is another one.
    expect((await head('src/a/index.ts', 'src/b/index.ts')).slice(0, 2)).toEqual(['index.ts', 'Before: src/a/index.ts']);
  });

  it('marks added and removed lines, and says when only the start is shown', async () => {
    diff = { text: DIFF, truncated: true, binary: false };
    mounted = await mount(h(GitDiffView, { projectId: 'p', source: 'working', path: 'a.ts' }));
    await until(() => tid('git-diff'));
    expect([...document.querySelectorAll('[data-testid="git-diff-line"]')].map((l) => (l as HTMLElement).dataset.kind)).toEqual(['hunk', 'ctx', 'del', 'add']);
    expect(document.querySelectorAll('[role="note"]')).toHaveLength(1);
  });
});

describe('cloning a repository', () => {
  it('suggests the folder from the address, clones into the picked one and stays open while it runs', async () => {
    let finish = (_: unknown) => undefined as void;
    cloneResult = new Promise((done) => { finish = done; });
    const onClose = vi.fn();
    mounted = await mount(h(GitCloneDialog, { target: { kind: 'new' }, onClose }));
    const dialog = tid('dialog-git-clone')!;
    const url = tid('git-clone-url') as HTMLInputElement;
    expect(document.activeElement).toBe(url);
    expect(await axeViolations(dialog)).toEqual([]);
    await typeInto(url, 'nope');
    expect(url.getAttribute('aria-invalid')).toBe('true');
    await typeInto(url, 'https://github.com/owner/repo.git');
    expect([url.getAttribute('aria-invalid'), (tid('dialog-git-clone-ok') as HTMLButtonElement).disabled]).toEqual([null, true]);
    await click(dialog.querySelector('.git-clone-parent button')!);
    expect(dialog.textContent).toContain('C:\\work\\repo');
    await click(tid('dialog-git-clone-ok')!);
    expect(calls).toEqual([['clone', { url: 'https://github.com/owner/repo.git', parent: 'C:\\work', name: 'repo' }]]);
    await press(url, 'Escape');
    expect([onClose.mock.calls.length, tid('dialog-git-clone-close')]).toEqual([0, null]);
    await act(async () => { finish({ ok: false, code: 'failed', error: 'No such repository' }); });
    expect(dialog.querySelector('[role="alert"]')!.textContent).toContain('No such repository');
    await press(url, 'Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('publishing on GitHub', () => {
  it('publishes as private unless public is chosen, and marks a taken name', async () => {
    await openFromMenu('git-menu-publish');
    const dialog = tid('dialog-git-publish')!;
    const name = document.getElementById('gh-publish-name') as HTMLInputElement;
    await until(() => !(tid('dialog-git-publish-publish') as HTMLButtonElement).disabled);
    expect([document.activeElement === name, name.value, dialog.querySelector('[aria-checked="true"]')]).toEqual([true, 'alpha', dialog.querySelectorAll('[role="radio"]')[0]]);
    expect(await axeViolations(dialog)).toEqual([]);
    await click(tid('dialog-git-publish-publish')!);
    await click(dialog.querySelectorAll('[role="radio"]')[1]);
    await click(tid('dialog-git-publish-publish')!);
    expect(calls.map((c) => (c[2] as { private: boolean }).private)).toEqual([true, false]);
    expect([name.getAttribute('aria-invalid'), dialog.querySelector('[role="alert"]')!.textContent]).toEqual(['true', 'Taken']);
    await press(name, 'Escape');
    expect(tid('dialog-git-publish')).toBeNull();
  });
});

describe('what an action of the panel says', () => {
  it('says in one sentence what a pull did, and shows an error short with the rest behind Details', async () => {
    const { ToastHost, clearToasts } = await import(/* @vite-ignore */ `${base}ui/Toast`);
    clearToasts();
    const toast = () => tid('toast')?.querySelector('.ui-toast__text')?.textContent ?? '';
    status = { ...status, upstream: 'origin/main', hasRemote: true };
    pullAnswer = ok({ message: 'Updating files: 100% (2453/2453), done.', summary: { kind: 'pulled', commits: 12, files: 2453 } });
    const pull = async () => {
      await until(() => tid('git-more') && !(tid('git-more') as HTMLButtonElement).disabled);
      await click(tid('git-more')!);
      const item = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent === 'Pull');
      await until(() => item() && item()!.getAttribute('aria-disabled') !== 'true');
      await click(item()!);
    };
    mounted = await mount(h('div', null, h(GitPanel), h(ContextMenuHost), h(ToastHost)));
    await pull();
    await until(() => toast());
    expect(toast()).toBe('Commits pulled: 12, files changed: 2453');
    await act(async () => clearToasts());
    const error = Array.from({ length: 9 }, (_, i) => `error: file ${i}`).join('\n');
    pullAnswer = { ok: false, code: 'failed', error };
    await pull();
    await until(() => toast());
    expect(toast()).toBe('Git: error: file 0 …\nerror: file 6\nerror: file 7\nerror: file 8');
    await click(tid('toast')!.querySelector('button')!);
    await until(() => store.getUi().dialog);
    expect(store.getUi().dialog.body).toBe(error);
    await act(async () => { store.setUi({ dialog: null }); clearToasts(); });
  });
});
