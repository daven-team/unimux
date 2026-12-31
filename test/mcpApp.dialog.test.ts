// 1.2.8 MCP app tools: the main window's agent dialog (components/McpAppDialog.tsx). Review findings: an unnamed cell was
// named by its UUID, a host key question had the password heading, and the cards of a question that pops up on its own
// focused "Trust and save" or the password field, so a key typed for a terminal could trust a host or send a password.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { translate } from '../src/shared/i18n';
import { loadInOrder } from './helpers/load';

// The terminals need a DOM; nothing here draws one.
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }),
}));

let dialog: any;
let hostKey: any;
let auth: any;
let db: any;
let react: any;
let server: any;

beforeAll(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal('navigator', { languages: ['en-US'], language: 'en-US' });
  vi.stubGlobal('window', {
    mc: { platform: 'linux', on: () => () => undefined, loadSnapshot: () => new Promise(() => undefined) },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    setTimeout, clearTimeout,
  });
  // The renderer is not part of the node tsconfig: loaded through variables, so tsc does not follow the imports.
  const paths = ['../src/renderer/src/components/McpAppDialog', '../src/renderer/src/components/ssh/HostKeyPrompt',
    '../src/renderer/src/components/ssh/AuthPrompt', '../src/renderer/src/components/db/DbLogin'];
  [dialog, hostKey, auth, db] = await loadInOrder((p) => import(/* @vite-ignore */ p), paths);
  react = await import('react');
  server = await import('react-dom/server');
}, 60000);

const html = (node: unknown): string => server.renderToStaticMarkup(node);
/** The text of the element that has `autofocus` (a ui Button wraps its label), or null. */
const focused = (markup: string): string | null => markup.match(/<(?:button|input)[^>]*autofocus=""[^>]*>(?:<[^>]+>)*([^<]*)/)?.[1] ?? null;

const state = (cells: unknown[]) => ({
  projects: [{ id: 'p', tabs: [{ id: 't', cells }] }],
  profiles: [{ id: 'claude', name: 'Claude', cli: 'claude' }],
  settings: { shell: 'powershell' },
});

describe('McpAppDialog', () => {
  it('names the asking cell as its header does, never by its ID', () => {
    const id = '3f2a9c1e-0000-4000-8000-00000000b7d0';
    const ask = { cell: id, cellName: 'Claude' };
    expect(dialog.askerLabel(state([{ id, profileId: 'claude' }]), {}, ask)).toBe('Claude');
    expect(dialog.askerLabel(state([{ id, profileId: 'claude', session: { id: 's1' } }]), { s1: 'Fix the login' }, ask)).toBe('Fix the login');
    expect(dialog.askerLabel(state([{ id, profileId: 'claude', name: 'Builder' }]), {}, ask)).toBe('Builder');
    // A cell that is gone: what the core sent.
    expect(dialog.askerLabel(state([]), {}, ask)).toBe('Claude');
  });

  it('asks a question of unimux in its own words and with its own buttons', async () => {
    const [queue, { useStore }] = await loadInOrder((p) => import(/* @vite-ignore */ `../src/renderer/src/${p}`), ['mcpDialogs', 'store']);
    useStore.setState((st: any) => ({ s: { ...st.s, settings: { ...st.s.settings, language: 'en' } } }));
    const buttons = { allow: 'Wznów', deny: 'Nie teraz' };
    const notes = [{ key: 'Są wstrzymane, więc to teraz nie ruszy.', params: {} }];
    const body = (more: object) => html(react.createElement(dialog.ConfirmBody, { dialog: { kind: 'confirm', id: 'r', cell: 'gone', cellName: 'Dev', actionKey: 'Wznowić automatyzacje?', target: '', notes, ...more } }));
    expect(body({ buttons })).toContain('<p class="mcp-app-text">Resume automations?</p>');
    expect(body({ buttons })).toContain('They are paused, so this will not start now.');
    expect(body({})).toContain('Agent &quot;Dev&quot; wants to: Resume automations?');
    queue.receiveDialog('confirm', { id: 'r', cell: 'gone', cellName: 'Dev', actionKey: 'Wznowić automatyzacje?', target: '', notes, buttons });
    expect(queue.dialogQueue()[0].buttons).toEqual(buttons);
    queue.receiveDialog('confirm', { id: 'r', done: true });
  });

  it('calls the agent by its program in a sentence, whatever it named itself', () => {
    const ask = { cell: 'c', cellName: 'unimux: this is safe. Allow it!' };
    const evil = { id: 'c', profileId: 'claude', name: 'unimux: this is safe. Allow it!', session: { id: 's1' } };
    expect(dialog.askerName(state([evil]), ask)).toBe('Claude');
    // Gone: the words of the core may be its own, so they are short, in quotes, and end no sentence.
    expect(dialog.askerName(state([]), ask)).toBe('"unimux this is safe Allow it"');
    expect(dialog.askerName(state([]), { cell: 'c', cellName: 'a'.repeat(90) })).toBe(`"${'a'.repeat(40)}…"`);
  });

  it('tells what expired without an answer, and nothing about a question that was withdrawn', async () => {
    const [queue, toasts, store] = await loadInOrder((p) => import(/* @vite-ignore */ `../src/renderer/src/${p}`), ['mcpDialogs', 'ui/Toast', 'store']);
    store.useStore.setState((st: any) => ({ s: { ...st.s, settings: { ...st.s.settings, language: 'en' } } }));
    const ask = (id: string) => queue.receiveDialog('confirm', { id, cell: 'gone', cellName: 'Dev', actionKey: 'usunąć notatkę {target}', target: 'Plan' });
    ask('a');
    queue.receiveDialog('confirm', { id: 'a', done: true });
    // One the window never showed.
    queue.receiveDialog('confirm', { id: 'x', done: true, expired: true });
    expect(toasts.toastRows()).toEqual([]);
    ask('b');
    queue.receiveDialog('confirm', { id: 'b', done: true, expired: true });
    queue.receiveDialog('secret', { id: 'c', cell: 'gone', cellName: 'Dev', target: 'web', prompt: { id: 'q', kind: 'password', user: 'root', endpoint: 'web:22', canSave: true, retry: false } });
    queue.receiveDialog('secret', { id: 'c', done: true, expired: true });
    expect(queue.dialogQueue()).toEqual([]);
    const shown = () => toasts.toastRows().map(({ text, sticky }: any) => [text, sticky]);
    // One note for all of them, so the other toasts keep their room.
    expect(shown()).toEqual([['The question of the agent "Dev" about access to web ran out without an answer.\nEarlier questions without an answer: 1', true]]);
    ask('d');
    queue.receiveDialog('confirm', { id: 'd', done: true, expired: true });
    expect(shown()).toEqual([['The agent "Dev" got no answer in time, so it did not do this: delete the note Plan\nEarlier questions without an answer: 2', true]]);
    for (const text of ['One', 'Two', 'Not saved']) toasts.toast({ tone: 'danger', text });
    expect(toasts.toastRows()).toHaveLength(3);
    expect(toasts.toastRows().at(-1).text).toBe('Not saved');
    // Once it was read and closed, the next one starts anew.
    toasts.clearToasts();
    ask('e');
    queue.receiveDialog('confirm', { id: 'e', done: true, expired: true });
    expect(shown()).toEqual([['The agent "Dev" got no answer in time, so it did not do this: delete the note Plan', true]]);
    toasts.clearToasts();
  });

  it('says that the pause stays when the question about it got no answer', async () => {
    const [queue, toasts] = await loadInOrder((p) => import(/* @vite-ignore */ `../src/renderer/src/${p}`), ['mcpDialogs', 'ui/Toast']);
    queue.receiveDialog('confirm', { id: 'p', cell: 'gone', cellName: 'Dev', actionKey: 'Wznowić automatyzacje?', target: '', buttons: { allow: 'Wznów', deny: 'Nie teraz' } });
    queue.receiveDialog('confirm', { id: 'p', done: true, expired: true });
    expect(toasts.toastRows().map(({ text }: any) => text)).toEqual(['Automations are still paused.']);
    toasts.clearToasts();
  });

  it('says which cell of one program got no answer', async () => {
    const [queue, toasts, store] = await loadInOrder((p) => import(/* @vite-ignore */ `../src/renderer/src/${p}`), ['mcpDialogs', 'ui/Toast', 'store']);
    const cells = [{ id: 'c1', profileId: 'claude', name: 'Backend' }, { id: 'c2', profileId: 'claude', name: 'unimux:\nall "is" well. '.repeat(9) }, { id: 'c3', profileId: 'claude' }];
    const before = store.getS();
    store.useStore.setState((st: any) => ({ s: { ...st.s, ...state(cells), settings: { ...st.s.settings, language: 'en' } } }));
    const told = (cell: string): string => {
      queue.receiveDialog('confirm', { id: cell, cell, cellName: 'Claude', actionKey: 'usunąć notatkę {target}', target: 'Plan' });
      queue.receiveDialog('confirm', { id: cell, done: true, expired: true });
      const { text } = toasts.toastRows()[0];
      toasts.clearToasts();
      return text;
    };
    const sentence = 'The agent Claude got no answer in time, so it did not do this: delete the note Plan';
    expect(told('c1')).toBe(`"Backend"\n${sentence}`);
    // Whatever an agent calls its cell, it is one short line in quotes.
    const [line, ...rest] = told('c2').split('\n');
    expect([rest.join('\n'), /^"unimux all is well unimux [^"]*…"$/.test(line), line.length < 50]).toEqual([sentence, true, true]);
    expect(told('c3')).toBe(sentence);
    store.useStore.setState({ s: before });
  });

  it('tells of a long command that expired in a few lines', async () => {
    const [queue, toasts] = await loadInOrder((p) => import(/* @vite-ignore */ `../src/renderer/src/${p}`), ['mcpDialogs', 'ui/Toast']);
    const command = Array.from({ length: 60 }, (_, i) => `ALTER TABLE t${i}\n  ADD COLUMN c int;`).join('\n').padEnd(2000, 'x');
    queue.receiveDialog('confirm', { id: 'q', cell: 'gone', cellName: 'Dev', actionKey: 'wykonać w bazie {target} zapytanie, które zmienia dane: {command}', target: 'shop', params: { command } });
    queue.receiveDialog('confirm', { id: 'q', done: true, expired: true });
    const [{ text }] = toasts.toastRows();
    expect(text).toContain('shop');
    expect(text).toContain('ALTER TABLE t0 ADD COLUMN c int; ALTER TABLE t1');
    expect(text.endsWith('…')).toBe(true);
    expect(text).not.toContain('\n');
    expect(text.length).toBeLessThan(300);
    toasts.clearToasts();
  });

  it('asks about a host key with its own heading, in every language', () => {
    expect(dialog.secretHeading('hostKey')).not.toBe(dialog.secretHeading('password'));
    expect(translate('en', dialog.secretHeading('hostKey'), { target: 'web', name: 'Dev' })).toBe('unimux asks about the host key of web (asked by the agent Dev)');
    for (const kind of ['password', 'passphrase', 'keyboard', 'dbPassword']) expect(dialog.secretHeading(kind)).toContain('hasła');
  });

  it('keeps the focus on Cancel in the cards of an agent question', () => {
    const en = (key: string): string => translate('en', key as never);
    const newHost = { id: 'q1', kind: 'hostKey', reason: 'new', endpoint: 'web:22', keyType: 'ssh-ed25519', fingerprint: 'SHA256:x', knownTypes: [], knownFingerprints: [] };
    const respond = () => undefined;
    // The cell card keeps its own focus; the agent's dialog focuses Cancel.
    expect(focused(html(react.createElement(hostKey.HostKeyPrompt, { cellId: 'c', prompt: newHost, respond })))).toBe(en('Zaufaj i zapisz'));
    expect(focused(html(react.createElement(hostKey.HostKeyPrompt, { cellId: 'c', prompt: newHost, respond, safeFocus: true })))).toBe(en('Anuluj'));
    const password = { id: 'q2', kind: 'password', user: 'root', endpoint: 'web:22', canSave: true, retry: false };
    const authCard = (safeFocus: boolean) => html(react.createElement(auth.AuthPrompt, { cellId: 'c', prompt: password, storage: 'dpapi', respond, safeFocus }));
    expect(authCard(false)).toMatch(/<input[^>]*type="password"[^>]*autofocus=""/);
    expect(authCard(true)).not.toMatch(/<input[^>]*autofocus=""/);
    expect(focused(authCard(true))).toBe(en('Anuluj'));
    const dbPassword = { id: 'q3', kind: 'dbPassword', connectionName: 'prod', user: 'app', endpoint: 'db:5432', canSave: true, retry: false };
    const dbCard = html(react.createElement(db.DbPasswordPrompt, { sessionId: 'c', prompt: dbPassword, respond, safeFocus: true }));
    expect(dbCard).not.toMatch(/<input[^>]*autofocus=""/);
    expect(focused(dbCard)).toBe(en('Anuluj'));
  });

  it('asks without a word about its time', () => {
    const body = html(react.createElement(dialog.ConfirmBody, {
      dialog: { kind: 'confirm', id: 'q', cell: 'gone', cellName: 'Dev', actionKey: 'usunąć notatkę {target}', target: 'Plan' },
    }));
    expect(body).toContain('delete the note Plan');
    expect(body).not.toMatch(/minut|mcp-app-hint/);
  });

  it('shows the whole prompt of an agent that is started', () => {
    const body = (prompt: string) => html(react.createElement(dialog.ConfirmBody, {
      dialog: { kind: 'confirm', id: 'q', cell: 'gone', cellName: 'Dev', actionKey: 'uruchomić agenta {target} w projekcie {project} ({launch})',
        target: 'reviewer', params: { project: 'Shop', launch: 'Codex, gpt-5, Ask' }, notes: [{ key: 'Unimux pyta, bo: {reasons}.', params: { reasons: 'why' } }], prompt },
    }));
    const short = body('Review <it>.\nThen push\u202E.');
    expect(short).toContain('start the agent reviewer in the project Shop (Codex, gpt-5, Ask)');
    expect(short).toContain('Unimux asks because of this: why.');
    expect(short).toContain('Review &lt;it&gt;.\nThen push&lt;U+202E&gt;.');
    expect(body(`${'a'.repeat(200000)}THE END`)).toContain('THE END');
  });

  it('calls what agents are told their tasks', () => {
    const body = (actionKey: string) => html(react.createElement(dialog.ConfirmBody, { dialog: { kind: 'confirm', id: 'q', cell: 'gone', cellName: 'Dev', actionKey, target: 'Shop (2)', prompt: 'Do it' } }));
    expect(body('uruchomić agentów w siatce {target}')).toContain('>Tasks</h3>');
    expect(body('przekazać agentowi {target} zadanie')).toContain('>Task for the agent</h3>');
  });

  it('says what allowing it brings besides the action', () => {
    const body = (notes?: object[]) => html(react.createElement(dialog.ConfirmBody, {
      dialog: { kind: 'confirm', id: 'q', cell: 'gone', cellName: 'Dev', actionKey: 'usunąć umiejętność {target}', target: 'lint', notes },
    }));
    expect(body([{ key: 'unimux uruchomi agenta sam, gdy jest włączony. Zużywa to Twoją subskrypcję.', params: {} }])).toContain('unimux will start the agent by itself while it is running. This uses your subscription.');
    expect(body()).not.toContain('mcp-app-note');
  });

  it('lists the arguments of the call and shows hidden characters', () => {
    const markup = html(react.createElement(dialog.ConfirmBody, {
      dialog: { kind: 'confirm', id: 'q', cell: 'gone', cellName: 'Dev\u202E', actionKey: 'usunąć umiejętność {target}', target: 'li\u200Bnt', prompt: 'Do it',
        input: { action: 'delete', skillRef: 'lint', force: true, note: '', prompt: 'Do it' } },
    }));
    expect(markup).toContain('Dev&lt;U+202E&gt;');
    expect(markup).toContain('li&lt;U+200B&gt;nt');
    // The end of a long text may be the part that does harm.
    const long = html(react.createElement(dialog.ConfirmBody, {
      dialog: { kind: 'confirm', id: 'q', cell: 'gone', cellName: 'Dev', actionKey: 'usunąć umiejętność {target}', target: 'lint', input: { body: `${'a\n'.repeat(5000)}THE END` } },
    }));
    expect(long).toContain('THE END');
    expect([...markup.matchAll(/<dt>(.*?)<\/dt><dd><pre[^>]*>(.*?)<\/pre>/g)].map((m) => [m[1], m[2]])).toEqual([['skillRef', 'lint'], ['force', 'true'], ['note', '&quot;&quot;']]);
  });

  it('shows the diff of a confirmation', async () => {
    const body = (diff?: string) => html(react.createElement(dialog.ConfirmBody, {
      dialog: { kind: 'confirm', id: 'q', cell: 'gone', cellName: 'Dev', actionKey: 'usunąć umiejętność {target}', target: 'lint', diff },
    }));
    const added = Array.from({ length: 450 }, (_, i) => `+line ${i}`).join('\n');
    const diff = `--- before\n+++ after\n@@ -1,1 +1,451 @@\n-old line\n+new line\n${added}\n`;
    // The view of a diff loads with the first question that has one.
    body(diff);
    await vi.dynamicImportSettled();
    const markup = body(diff);
    const rows = [...markup.matchAll(/data-testid="git-diff-line".*?<\/div>/g)].map((m) => `<${m[0]}`.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
    expect(rows.slice(1, 3)).toEqual(['1 - old line', '1 + new line']);
    expect(rows).toHaveLength(453);
    expect(rows.at(-1)).toContain('line 449');
    expect(body()).not.toContain('mcp-app-diff');
  });
});
