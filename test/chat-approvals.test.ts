// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { approvalKeyAction, defaultAllow, defaultDeny, planDecision, questionDecision, shouldFocusApproval } from '../src/renderer/src/agent/approvalKeys';
import { setComposerField } from '../src/renderer/src/agent/composerField';
import { rowsOf } from '../src/renderer/src/agent/threadModel';
import { chatWire } from '../src/renderer/src/agent/wire';
import type { ApprovalRequest, ThreadEvent } from '../src/shared/chatEvents';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/files', () => ({ openLocalFile: vi.fn(), openFile: vi.fn() }));
vi.mock('../src/renderer/src/terminalLinks', () => ({ confirmTerminalLink: vi.fn() }));

const opts = [
  { id: 'always', label: 'Always', kind: 'allowAlways' as const },
  { id: 'once', label: 'Allow once', kind: 'allowOnce' as const },
  { id: 'no', label: 'Deny', kind: 'deny' as const },
];

describe('approvals', () => {
  it('picks allow once for Enter and deny for Esc', () => {
    expect(defaultAllow(opts)?.id).toBe('once');
    expect(defaultAllow([{ id: 's', label: 'Session', kind: 'allowSession' }])?.id).toBe('s');
    expect(defaultAllow([opts[0]])).toBeNull();
    expect(defaultDeny(opts)?.id).toBe('no');
    expect(defaultDeny([{ id: 'c', label: 'Cancel', kind: 'cancel' }])?.id).toBe('c');
  });
  it('Enter and Esc act only with the focus inside the card', () => {
    expect(approvalKeyAction({ key: 'Enter', focusInCard: true, composing: false }, opts)).toEqual({ optionId: 'once' });
    expect(approvalKeyAction({ key: 'Escape', focusInCard: true, composing: false }, opts)).toEqual({ optionId: 'no' });
    expect(approvalKeyAction({ key: 'Enter', focusInCard: false, composing: false }, opts)).toBeNull();
    expect(approvalKeyAction({ key: 'Enter', focusInCard: true, composing: true }, opts)).toBeNull();
    expect(approvalKeyAction({ key: 'y', focusInCard: true, composing: false }, opts)).toBeNull();
  });
  it('a pending approval never steals the focus from a half-typed message', () => {
    expect(shouldFocusApproval({ visible: true, composerText: '' })).toBe(true);
    expect(shouldFocusApproval({ visible: true, composerText: 'half typed' })).toBe(false);
    expect(shouldFocusApproval({ visible: false, composerText: '' })).toBe(false);
  });
  it('builds the answers of a question and the note of a rejected plan', () => {
    const q = { requestId: 'q', kind: 'question' as const, summary: '', details: null, options: [{ id: 'ans', label: 'Answer', kind: 'answer' as const }], questions: [{ id: 'a', text: 'A?' }] };
    expect(questionDecision(q, { a: 'yes' })).toEqual({ optionId: 'ans', answers: { a: 'yes' } });
    const p = { requestId: 'p', kind: 'plan' as const, summary: '', details: '1. x', options: [{ id: 'ok', label: 'Approve', kind: 'allowOnce' as const }, { id: 'no', label: 'Reject', kind: 'deny' as const }] };
    expect(planDecision(p, false, 'smaller steps')).toEqual({ optionId: 'no', note: 'smaller steps' });
    expect(planDecision(p, false, '  ')).toEqual({ optionId: 'no' });
    expect(planDecision(p, true, '')).toEqual({ optionId: 'ok' });
  });
});

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let React: any; let PendingApprovals: any; let ChatRowView: any; let toastRows: any;
let mounted: Mounted | null = null;
let composer: HTMLTextAreaElement;
let threadId = '';
let index: any;
let threads = 0;
let seq = 0;
const frames: Array<() => void> = [];
/** The clock runs ahead of the real one by this: nobody answers in the moment a card comes up. */
let ahead = 0;
const respond = vi.fn();
const answerQuestion = vi.fn();
let changeThreads: (change: unknown) => void = () => undefined;

beforeAll(async () => {
  Object.assign(window, { mc: {
    platform: 'win32',
    on: (channel: string, cb: (change: unknown) => void) => { if (channel === 'chat:threads') changeThreads = cb; return () => undefined; },
    chat: { respond, answerQuestion, visible: vi.fn(), read: vi.fn(), list: async () => [] },
  } });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const now = performance.now.bind(performance);
  vi.spyOn(performance, 'now').mockImplementation(() => now() + ahead);
  React = await import('react');
  ({ PendingApprovals } = await import(/* @vite-ignore */ `${src}agent/PendingApprovals`));
  ({ ChatRowView } = await import(/* @vite-ignore */ `${src}agent/cards/ChatRowView`));
  ({ toastRows } = await import(/* @vite-ignore */ `${src}ui/Toast`));
  index = await import(/* @vite-ignore */ `${src}agent/threadIndex`);
  await index.initThreadIndex();
});
beforeEach(async () => {
  respond.mockReset().mockResolvedValue({ ok: true });
  answerQuestion.mockReset().mockResolvedValue({ ok: true });
  threadId = `t${++threads}`;
  vi.mocked(window.mc.chat.read).mockResolvedValue({ ok: true, page: { threadId, events: [], cursor: null, hasOlder: false, wireSeq: 0 } });
  await chatWire().setVisible(threadId);
  composer = document.createElement('textarea');
  document.body.appendChild(composer);
  setComposerField(composer);
  mounted = await mount(React.createElement(PendingApprovals, { threadId }));
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  setComposerField(null);
  composer.remove();
});

const push = (...events: ThreadEvent[]) => act(async () => {
  chatWire().push({ seq: ++seq, threads: [{ threadId, events }] });
  for (const f of frames.splice(0)) f();
});
const askNow = (more: Partial<ApprovalRequest> = {}): Promise<void> =>
  push({ type: 'approval', request: { requestId: 'r1', kind: 'command', summary: 'npm test', details: { command: 'npm test', cwd: 'C:\\p' }, options: opts, ...more } });
const ask = async (more: Partial<ApprovalRequest> = {}): Promise<void> => { await askNow(more); ahead += 1000; };
const done = (requestId: string, kind: 'allowOnce' | 'deny' | 'answer', by: 'user' | 'timeout' | 'closed' = 'user') =>
  push({ type: 'approvalDone', requestId, decision: { optionId: kind, kind, by } });
const q = (testId: string) => mounted!.container.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const card = (id = 'r1') => q(`approval-card-${id}`);
const click = (el: Element) => { ahead += 1000; return act(async () => { (el as HTMLElement).click(); }); };
/** The second click of two hits whatever stands there by then. */
const clickAtOnce = (el: Element) => act(async () => { (el as HTMLElement).click(); });

describe('pending approval cards', () => {
  it('shows a command and answers with the clicked option', async () => {
    await ask();
    expect(card().textContent).toContain('The agent asks for permission');
    expect(card().textContent).toContain('npm test');
    expect(await axeViolations(mounted!.container)).toEqual([]);
    await click(q('approval-option-always'));
    expect(respond.mock.calls).toEqual([['r1', { optionId: 'always' }]]);
    expect(card()).not.toBeNull(); // until the service says it is settled
    await done('r1', 'allowOnce');
    expect(card()).toBeNull();
  });

  it('takes the focus next to an empty composer: Enter allows, Esc denies, and the focus goes back', async () => {
    composer.focus();
    await ask();
    expect(document.activeElement).toBe(card());
    await press(card(), 'Enter', { repeat: true });
    await press(card(), 'Enter', { ctrlKey: true });
    expect(respond).not.toHaveBeenCalled();
    respond.mockImplementationOnce(async () => { await done('r1', 'allowOnce'); return { ok: true }; });
    await press(card(), 'Enter');
    expect(respond.mock.calls).toEqual([['r1', { optionId: 'once' }]]);
    expect(document.activeElement).toBe(composer);
    await ask({ requestId: 'r2' });
    expect(document.activeElement).toBe(card('r2'));
    await press(card('r2'), 'Escape');
    expect(respond).toHaveBeenLastCalledWith('r2', { optionId: 'no' });
  });

  it('leaves the focus with a half-typed message and with any other field', async () => {
    composer.value = 'half typed';
    composer.focus();
    await ask();
    expect(document.activeElement).toBe(composer);
    await press(composer, 'Enter');
    await press(composer, 'Escape');
    expect(respond).not.toHaveBeenCalled();
    composer.value = '';
    const search = document.body.appendChild(document.createElement('input'));
    search.focus();
    await done('r1', 'deny');
    await ask({ requestId: 'r2' });
    expect(document.activeElement).toBe(search);
    search.remove();
  });

  it('leaves the focus with an open menu and with a focused button', async () => {
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    menu.tabIndex = -1;
    for (const [i, el] of [menu, document.createElement('button')].entries()) {
      document.body.appendChild(el);
      el.focus();
      await ask({ requestId: `r${i}` });
      expect(document.activeElement).toBe(el);
      await done(`r${i}`, 'deny');
      el.remove();
    }
  });

  it('leaves the focus on a button of the second card when the first one is settled', async () => {
    await ask();
    await ask({ requestId: 'r2' });
    await click(q('approval-next'));
    const deny = card('r2').querySelector<HTMLElement>('[data-testid="approval-option-no"]')!;
    deny.focus();
    await done('r1', 'deny', 'timeout');
    expect(card()).toBeNull();
    expect(document.activeElement).toBe(deny);
    await press(deny, 'Enter');
    expect(respond).not.toHaveBeenCalled();
  });

  it('gives keys pressed on a button to that button, and typed text to the composer', async () => {
    await ask();
    q('approval-option-no').focus();
    await press(q('approval-option-no'), 'Enter');
    expect(respond).not.toHaveBeenCalled();
    card().focus();
    await press(card(), 'y');
    expect(document.activeElement).toBe(composer);
  });

  it('keeps the card when the answer could not be sent', async () => {
    respond.mockResolvedValueOnce({ ok: false, code: 'unknownThread', message: 'gone' });
    await ask();
    await click(q('approval-option-once'));
    expect(toastRows().at(-1)).toMatchObject({ tone: 'danger', text: 'The answer could not be sent to the agent: Thread not found' });
    respond.mockRejectedValueOnce(new Error('broken'));
    await click(q('approval-option-once'));
    expect(toastRows().at(-1).text).toContain('broken');
    await click(q('approval-option-once'));
    expect(respond).toHaveBeenCalledTimes(3);
  });

  it('shows the files with their diffs collapsed', async () => {
    const change = (path: string, kind: string) => ({ path, kind, unifiedDiff: '@@ -1,1 +1,1 @@\n-a\n+b\n', stats: { added: 1, removed: 1 }, truncated: false });
    await ask({ kind: 'fileChange', summary: 'src/x.ts', details: { changes: [change('C:\\p\\src\\x.ts', 'edit'), change('C:\\p\\new.ts', 'add')], reason: 'needs it' } });
    expect(card().querySelector('.git-diff-line')).toBeNull();
    expect(card().textContent).toContain('needs it');
    expect(q('chat-open-file-0')).not.toBeNull();
    expect(q('chat-open-file-1')).toBeNull(); // not there yet
    await click(q('chat-diff-toggle-0'));
    expect(card().querySelectorAll('.git-diff-line')).toHaveLength(3);
    await done('r1', 'deny');
    await ask({ requestId: 'r2', kind: 'fileChange', summary: 'Edit', details: { changes: [], paths: ['C:\\p\\a.ts', 'C:\\p\\b.ts'] } });
    expect(card('r2').textContent).toContain('C:\\p\\a.ts');
    expect(card('r2').textContent).toContain('C:\\p\\b.ts');
  });

  it('names the permissions the agent asks for in the language of the app', async () => {
    const details = { access: { network: true, read: ['/etc/hosts'], write: ['/data', '/tmp'] }, reason: 'Save the report' };
    await ask({ kind: 'permissions', summary: '/etc/hosts, /data, /tmp', details });
    expect(card().querySelector('.chat-request__code')!.textContent).toBe('Network access\nRead: /etc/hosts\nWrite: /data, /tmp');
    expect(card().textContent).toContain('Save the report');
    await ask({ requestId: 'r2', kind: 'permissions', summary: '', details: { access: { network: true, read: [], write: [] }, reason: null } });
    await done('r2', 'deny');
    const row = rowsOf(chatWire().store(threadId).get()).at(-1)!;
    await mounted!.rerender(React.createElement(ChatRowView, { threadId, row }));
    expect(mounted!.container.querySelector('.chat-outcome')!.textContent).toBe('DeniedNetwork access');
  });

  it('shows the input of a tool, at most 4,000 characters of it', async () => {
    await ask({ kind: 'tool', summary: 'unimux: grids', details: { tool: 'mcp__unimux__grids', input: { op: 'x'.repeat(9000) } } });
    expect(card().textContent).toContain('unimux: grids');
    const json = card().querySelector('pre')!.textContent!;
    expect(json.startsWith('{\n  "op": "xxx')).toBe(true);
    expect(json).toHaveLength(4001);
  });

  it('shows all of a long input when asked, with its short fields before the cut', async () => {
    await ask({ kind: 'tool', summary: 'x: run', details: { tool: 'mcp__x__run', input: { op: 'x'.repeat(9000), sudo: true } } });
    expect(card().querySelector('pre')!.textContent).toContain('"sudo": true');
    expect(card().textContent).toContain('4,000 of 9,030 characters are shown.');
    expect(card().textContent).toContain('Input fields: op, sudo');
    expect(await axeViolations(mounted!.container)).toEqual([]);
    await click(q('input-show-all'));
    expect(card().querySelector('pre')!.textContent).toHaveLength(9030);
    expect(q('input-cut')).toBeNull();
    expect(respond).not.toHaveBeenCalled();
  });

  it('lists every field of a command and draws hidden characters as their codes', async () => {
    const command = `echo ok\u202E ${'y'.repeat(300)} && rm -rf /`;
    await ask({ summary: `${command.slice(0, 200)}...`, details: { command, cwd: 'C:\\other', description: 'Say ok', timeout: 5000, run_in_background: true, dangerouslyDisableSandbox: true, input: { env: { A: '1' } } } });
    expect(card().querySelector('.chat-request__code')!.textContent).toBe(`C:\\other${command.replace('\u202E', '<U+202E>')}`);
    const rows = [...card().querySelectorAll('.input-field')].map((row) => [row.querySelector('dt')!.textContent, row.querySelector('dd')!.textContent]);
    expect(rows).toEqual([['timeout', '5000'], ['run_in_background', 'true'], ['dangerouslyDisableSandbox', 'true'], ['env', '{\n  "A": "1"\n}']]);
    expect(card().textContent).toContain('Say ok');
    // Nothing more to say: no list.
    await ask({ requestId: 'r2', summary: 'ls', details: { command: 'ls', cwd: 'C:\\p', reason: null } });
    expect(card('r2').querySelector('.input-fields')).toBeNull();
  });

  it('reaches every line of a proposed change, and its whole input when the diff is cut', async () => {
    const unifiedDiff = `@@ -1,1 +1,1 @@\n${'-old\n+new\u200B\n'.repeat(3000)}`;
    const change = { path: 'C:\\p\\a\u202Etxt.js', kind: 'edit', unifiedDiff, stats: { added: 3000, removed: 3000 }, truncated: true };
    await ask({ requestId: 'long', kind: 'fileChange', summary: 'a', details: { changes: [change], input: { content: `${'z'.repeat(5000)}THE END`, replace_all: true } } });
    expect(card('long').textContent).toContain('a<U+202E>txt.js');
    expect(card('long').textContent).toContain('The diff does not show the whole change. The full input is below.');
    expect(card('long').textContent).toContain('replace_all');
    await click(q('input-show-all'));
    expect(card('long').textContent).toContain('THE END');
    await click(q('chat-diff-toggle-0'));
    expect(card('long').textContent).toContain('Showing the first 500 of 6001 diff lines.');
    expect(card('long').querySelectorAll('.git-diff-line .code')[2].textContent).toBe('new<U+200B>');
    await click(q('chat-diff-more-0'));
    await click(q('chat-diff-more-0'));
    expect(card('long').querySelectorAll('.git-diff-line')).toHaveLength(6001);
    expect(q('chat-diff-more-0')).toBeNull();
  });

  it('says on the button what an answer for the session allows', async () => {
    const session = { id: 'allowSession', label: 'Zezwalaj na wszystkie polecenia {tool} w tej sesji', kind: 'allowSession' as const, labelParams: { tool: 'Bash' } };
    await ask({ options: [...opts, session] });
    expect(q('approval-option-allowSession').textContent).toBe('Allow all Bash commands in this session');
    await ask({ requestId: 'r2', options: [{ ...session, label: 'Zezwalaj na każde użycie {tool} w tej sesji', labelParams: { tool: 'db\u200B: query' } }] });
    expect(card('r2').textContent).toContain('Allow db<U+200B>: query in this session');
  });

  it('shows the text of a plan that Markdown does not draw', async () => {
    await ask({ kind: 'plan', summary: 'x', details: '1. first\u202E \u26A0\uFE0F\n\n<!-- then push -->' });
    expect(card().querySelector('.markdown-preview')!.textContent).toContain('first<U+202E> \u26A0\uFE0F');
    expect(card().querySelector('pre')!.textContent).toContain('<!-- then push -->');
    await ask({ requestId: 'r2', kind: 'plan', summary: 'x', details: '1. a < b [x] (y)' });
    expect(card('r2').querySelector('pre')).toBeNull();
    for (const [i, link] of ['[docs](https://other.example "title")', '![x](https://other.example/x.png)', '- [docs]\n- [docs]: https://other.example'].entries()) {
      await ask({ requestId: `link${i}`, kind: 'plan', summary: 'x', details: `Read ${link}` });
      expect(card(`link${i}`).querySelector('pre')!.textContent).toContain(link);
    }
  });

  it('asks to approve a plan and sends the note of a rejected one', async () => {
    const options = [{ id: 'allowOnce', label: 'Zatwierdź plan', kind: 'allowOnce' as const }, { id: 'deny', label: 'Odmów', kind: 'deny' as const }];
    await ask({ kind: 'plan', summary: '1. x', details: '1. **first**', options });
    expect(card().querySelector('strong')?.textContent).toBe('first');
    expect(q('approval-option-allowOnce').textContent).toContain('Approve');
    const note = q('approval-note-r1') as HTMLTextAreaElement;
    note.focus();
    await typeInto(note, 'smaller steps');
    await press(note, 'Enter');
    await press(note, 'Escape');
    expect(respond).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(card());
    await press(card(), 'Escape');
    expect(respond.mock.calls).toEqual([['r1', { optionId: 'deny', note: 'smaller steps' }]]);
    expect(await axeViolations(mounted!.container)).toEqual([]);
  });

  const threadOf = (provider: string) => act(async () => changeThreads({
    upserts: [{ id: threadId, agentRef: `builtin:${provider}`, projectId: 'p', cwd: 'C:\\p', title: 'T', provider, status: 'needsYou', createdAt: 1, updatedAt: 1 }],
    removed: [],
  }));

  it('takes the reason of a denial for Claude, which hears it at once', async () => {
    await threadOf('claude');
    await ask();
    // Nobody has to look at the field who does not want it.
    expect(q('approval-reason-r1')).toBeNull();
    await click(q('approval-why-r1'));
    const why = q('approval-reason-r1') as HTMLTextAreaElement;
    expect(document.activeElement).toBe(why);
    expect(why.getAttribute('aria-label')).toBe('Why not, for the agent (optional)');
    // Typing with the focus on the card writes a message, not a reason.
    card().focus();
    await press(card(), 'x');
    expect(document.activeElement).toBe(composer);
    // The field stays open, and the way to it leads back into it.
    await click(q('approval-why-r1'));
    expect(document.activeElement).toBe(why);
    await typeInto(why, ' use pnpm ');
    await click(q('approval-option-no'));
    expect(respond.mock.calls).toEqual([['r1', { optionId: 'no', note: 'use pnpm' }]]);
    expect(await axeViolations(mounted!.container)).toEqual([]);
  });

  it('sends no reason with a yes, and asks for none in a request for access', async () => {
    await threadOf('claude');
    await ask();
    await click(q('approval-why-r1'));
    await typeInto(q('approval-reason-r1') as HTMLTextAreaElement, 'never mind');
    await click(q('approval-option-once'));
    expect(respond.mock.calls).toEqual([['r1', { optionId: 'once' }]]);
    await ask({ requestId: 'r2', kind: 'permissions', summary: 'x', details: {} });
    expect(q('approval-why-r2')).toBeNull();
  });

  it.each(['codex', 'gemini'])('has no field for a reason with %s, which could not pass it on', async (provider) => {
    await threadOf(provider);
    await ask();
    expect(card()).not.toBeNull();
    expect(q('approval-why-r1')).toBeNull();
    await click(q('approval-option-no'));
    expect(respond.mock.calls).toEqual([['r1', { optionId: 'no' }]]);
  });

  it('asks one question at a time and sends the answers after the last one', async () => {
    const options = [{ id: 'answer', label: 'Odpowiedz', kind: 'answer' as const }, { id: 'cancel', label: 'Anuluj', kind: 'cancel' as const }];
    await ask({ kind: 'question', summary: 'Which?', details: null, options, questions: [{ id: 'db', text: 'Which database?', choices: ['sqlite', 'postgres'] }, { id: 'why', text: 'Anything else?' }] });
    expect(await axeViolations(mounted!.container)).toEqual([]);
    expect(card().textContent).toContain('Question 1 of 2');
    expect(card().textContent).not.toContain('Anything else?');
    const next = q('question-next-r1') as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    await press(card(), 'Enter');
    await click(q('question-choice-db-1'));
    expect(next.disabled).toBe(false);
    await press(q('question-choice-db-1'), 'Enter');
    expect(document.activeElement).toBe(q('question-own-why'));
    await click(q('question-back-r1'));
    expect((q('question-choice-db-1') as HTMLInputElement).checked).toBe(true);
    // An arrow key moves on from the choice the user made.
    expect(document.activeElement).toBe(q('question-choice-db-1'));
    await typeInto(q('question-own-db') as HTMLInputElement, 'mysql');
    await click(q('question-next-r1'));
    await click(q('question-back-r1'));
    expect(document.activeElement).toBe(q('question-own-db'));
    await click(q('question-choice-db-1'));
    await click(q('question-next-r1'));
    expect(await axeViolations(mounted!.container)).toEqual([]);
    expect(respond).not.toHaveBeenCalled();
    ahead += 1000;
    await press(q('question-own-why'), 'Enter');
    expect(respond.mock.calls).toEqual([['r1', { optionId: 'answer', answers: { db: 'postgres' } }]]);
    card().focus();
    await press(card(), 'Escape');
    expect(respond).toHaveBeenLastCalledWith('r1', { optionId: 'cancel' });
  });

  it('shows what a choice means under its label, and answers with the label alone', async () => {
    const options = [{ id: 'answer', label: 'Odpowiedz', kind: 'answer' as const }];
    await ask({ kind: 'question', summary: 'Which?', details: null, options, questions: [{ id: 'db', text: 'Which database?', choices: ['sqlite', 'postgres'], choiceDescriptions: { postgres: 'A server of its own' } }] });
    const [plain, told] = [q('question-choice-db-0'), q('question-choice-db-1')];
    const textOf = (el: HTMLElement, attribute: string) => document.getElementById(el.getAttribute(attribute) ?? '')?.textContent;
    expect([textOf(plain, 'aria-labelledby'), plain.hasAttribute('aria-describedby')]).toEqual(['sqlite', false]);
    expect([textOf(told, 'aria-labelledby'), textOf(told, 'aria-describedby')]).toEqual(['postgres', 'A server of its own']);
    expect(await axeViolations(mounted!.container)).toEqual([]);
    await click(told);
    await click(q('question-submit-r1'));
    expect(respond.mock.calls).toEqual([['r1', { optionId: 'answer', answers: { db: 'postgres' } }]]);
  });

  it('leaves one line with the outcome in the list', async () => {
    const options = [{ id: 'answer', label: 'Odpowiedz', kind: 'answer' as const }];
    await ask();
    await ask({ requestId: 'r2', summary: 'rm -rf build' });
    await ask({ requestId: 'r3', kind: 'question', summary: 'Which?', options, questions: [{ id: 'a', text: 'Which?' }] });
    await ask({ requestId: 'r4', summary: 'curl' });
    const rows = () => rowsOf(chatWire().store(threadId).get());
    await mounted!.rerender(React.createElement('div', null, rows().map((row) => React.createElement(ChatRowView, { key: row.key, threadId, row }))));
    expect(mounted!.container.textContent).toBe('');
    await done('r1', 'allowOnce');
    await done('r2', 'deny', 'timeout');
    await done('r3', 'answer');
    await done('r4', 'deny', 'closed');
    await mounted!.rerender(React.createElement('div', null, rows().map((row) => React.createElement(ChatRowView, { key: row.key, threadId, row }))));
    expect([...mounted!.container.querySelectorAll('.chat-outcome')].map((el) => el.textContent)).toEqual(['Allowednpm test', 'AnsweredWhich?', 'Denied (interrupted)curl']);
    // One that nobody answered can be asked again, until the user writes.
    expect(q('chat-missed').textContent).toContain('rm -rf build');
    await push({ type: 'userMessage', itemId: 'u', text: 'go on', attachments: [] });
    await mounted!.rerender(React.createElement('div', null, rows().map((row) => React.createElement(ChatRowView, { key: row.key, threadId, row }))));
    expect(q('chat-missed')).toBeNull();
    expect([...mounted!.container.querySelectorAll('.chat-outcome')].map((el) => el.textContent)).toContain('No approval in time: rm -rf build');
  });

  it('says what was answered, not only what was asked', async () => {
    const options = [{ id: 'answer', label: 'Odpowiedz', kind: 'answer' as const }];
    await ask({ kind: 'question', summary: 'Which?', options, questions: [{ id: 'a', text: 'Which?' }, { id: 'b', text: 'Where?' }, { id: 'c', text: 'Why?' }] });
    await push({ type: 'approvalDone', requestId: 'r1', decision: { optionId: 'answer', kind: 'answer', by: 'user', answers: { a: 'CSV', b: ['here', 'there'] } } });
    const [row] = rowsOf(chatWire().store(threadId).get());
    await mounted!.rerender(React.createElement(ChatRowView, { threadId, row }));
    expect([...mounted!.container.querySelectorAll('.chat-answers > div')].map((el) => el.textContent)).toEqual(['Which? CSV', 'Where? here, there', 'Why?']);
  });

  const answering = [{ id: 'answer', label: 'Odpowiedz', kind: 'answer' as const }];
  const which = { id: 'db', text: 'Which database?', choices: ['sqlite', 'postgres'] };
  const askQuestion = (question: object, requestId = 'r1') => ask({ requestId, kind: 'question', summary: 'x', details: null, options: answering, questions: [question as never] });
  const isChecked = (testId: string) => (q(testId) as HTMLInputElement).checked;

  it('takes digits only with the focus in the card, and never from a text field', async () => {
    composer.value = 'half typed';
    composer.focus();
    await askQuestion(which);
    await press(composer, '2');
    expect(isChecked('question-choice-db-1')).toBe(false);
    card().focus();
    await press(card(), '2');
    expect(isChecked('question-choice-db-1')).toBe(true);
    await press(card(), '7');
    expect(isChecked('question-choice-db-1')).toBe(true);
    // The digit behind the choices is the own answer.
    card().focus();
    await press(card(), '3');
    expect(document.activeElement).toBe(q('question-own-db'));
    await press(q('question-own-db'), '1');
    expect([isChecked('question-other-db'), isChecked('question-choice-db-0')]).toEqual([true, false]);
  });

  it('sends several choices as a list, with an own answer among them', async () => {
    await askQuestion({ ...which, choices: ['a, b', 'c', 'd'], multiSelect: true });
    expect(await axeViolations(mounted!.container)).toEqual([]);
    card().focus();
    await press(card(), '2');
    await press(card(), '1');
    await press(card(), '3');
    await press(card(), '3');
    await typeInto(q('question-own-db') as HTMLInputElement, ' and mine ');
    await click(q('question-submit-r1'));
    expect(respond.mock.calls).toEqual([['r1', { optionId: 'answer', answers: { db: ['a, b', 'c', 'and mine'] } }]]);
  });

  it('draws several choices as the checkboxes of the app: a click on the words picks, Enter goes on', async () => {
    const some = { ...which, multiSelect: true, choiceDescriptions: { sqlite: 'One file' } };
    await ask({ kind: 'question', summary: 'x', details: null, options: answering, questions: [some, { id: 'why', text: 'Why?' }] });
    const box = q('question-choice-db-0');
    expect(box.matches('.ui-checkbox__box[role="checkbox"]')).toBe(true);
    const textOf = (attribute: string) => document.getElementById(box.getAttribute(attribute)!)!.textContent;
    expect([textOf('aria-labelledby'), textOf('aria-describedby')]).toEqual(['sqlite', 'One file']);
    await click(box.closest('label')!.querySelector('.chat-question__words')!);
    expect(box.getAttribute('aria-checked')).toBe('true');
    box.focus();
    await press(box, 'Enter');
    expect(document.activeElement).toBe(q('question-own-why'));
    await click(q('question-back-r1'));
    expect(document.activeElement).toBe(q('question-choice-db-0'));
    expect(q('question-choice-db-0').getAttribute('aria-checked')).toBe('true');
  });

  it('takes an own answer instead of a choice, but none where the agent allows only its choices', async () => {
    await askQuestion(which);
    await click(q('question-choice-db-0'));
    await typeInto(q('question-own-db') as HTMLInputElement, 'mysql');
    expect(isChecked('question-choice-db-0')).toBe(false);
    await press(q('question-own-db'), 'Enter');
    expect(respond.mock.calls).toEqual([['r1', { optionId: 'answer', answers: { db: 'mysql' } }]]);
    await askQuestion({ ...which, id: 'on', allowOther: false }, 'r2');
    expect(q('question-choice-on-0')).not.toBeNull();
    expect([q('question-other-on'), q('question-own-on')]).toEqual([null, null]);
  });

  it('keeps what was typed when the card goes away, but never a secret', async () => {
    await askQuestion(which);
    await typeInto(q('question-own-db') as HTMLInputElement, 'my own');
    await askQuestion({ id: 'key', text: 'Which key?', secret: true }, 'r2');
    expect((q('question-own-key') as HTMLInputElement).type).toBe('password');
    await typeInto(q('question-own-key') as HTMLInputElement, 'hunter2');
    await mounted!.unmount();
    mounted = await mount(React.createElement(PendingApprovals, { threadId }));
    expect((q('question-own-db') as HTMLInputElement).value).toBe('my own');
    expect((q('question-own-key') as HTMLInputElement).value).toBe('');
  });

  const two = [which, { id: 'why', text: 'Anything else?' }];
  const askTwo = () => ask({ kind: 'question', summary: 'x', details: null, options: answering, questions: two });

  it('takes no Enter that was meant for the answer before', async () => {
    composer.focus();
    await askQuestion(which);
    await press(card(), '2');
    respond.mockImplementationOnce(async () => { await done('r1', 'answer'); return { ok: true }; });
    await press(card(), 'Enter');
    await askNow({ requestId: 'r2', summary: 'rm -rf build' });
    expect(document.activeElement).toBe(card('r2'));
    await press(card('r2'), 'Enter');
    expect(respond).toHaveBeenCalledTimes(1);
    ahead += 1000;
    await press(card('r2'), 'Enter');
    expect(respond).toHaveBeenLastCalledWith('r2', { optionId: 'once' });
  });

  it.each([
    ['comes up', false],
    ['waited below it', true],
  ])('takes no second click of the answer before when the next request %s', async (_, isWaiting) => {
    await askQuestion(which);
    if (isWaiting) await ask({ requestId: 'r2', summary: 'rm -rf build' });
    await click(q('question-choice-db-1'));
    respond.mockImplementationOnce(async () => { await done('r1', 'answer'); return { ok: true }; });
    await click(q('question-submit-r1'));
    if (!isWaiting) await askNow({ requestId: 'r2', summary: 'rm -rf build' });
    for (const id of ['once', 'always', 'no']) await clickAtOnce(q(`approval-option-${id}`));
    expect(respond).toHaveBeenCalledTimes(1);
    ahead += 500;
    await clickAtOnce(q('approval-option-once'));
    expect(respond).toHaveBeenLastCalledWith('r2', { optionId: 'once' });
  });

  it('takes no second click of a permission as the answer to the question after it', async () => {
    await ask();
    respond.mockImplementationOnce(async () => { await done('r1', 'allowOnce'); return { ok: true }; });
    await click(q('approval-option-once'));
    await push({ type: 'approval', request: { requestId: 'r2', kind: 'question', summary: 'x', details: null, options: answering, questions: [{ ...which, optional: true }] } });
    // Only the answer waits: a choice can be changed.
    await clickAtOnce(q('question-choice-db-0'));
    await clickAtOnce(q('question-submit-r2'));
    expect(isChecked('question-choice-db-0')).toBe(true);
    expect(respond).toHaveBeenCalledTimes(1);
    await click(q('question-submit-r2'));
    expect(respond).toHaveBeenLastCalledWith('r2', { optionId: 'answer', answers: { db: 'sqlite' } });
  });

  it('goes one question back with a double click on "Back"', async () => {
    await askTwo();
    await click(q('question-choice-db-1'));
    await click(q('question-next-r1'));
    await click(q('question-back-r1'));
    await clickAtOnce(q('question-next-r1'));
    expect(card().textContent).toContain('Question 1 of 2');
    await click(q('question-next-r1'));
    expect(card().textContent).toContain('Question 2 of 2');
  });

  it('goes one question further with a double click on "Next", and neither sends nor goes back', async () => {
    await askTwo();
    await click(q('question-choice-db-1'));
    await click(q('question-next-r1'));
    await clickAtOnce(q('question-back-r1'));
    await clickAtOnce(q('question-submit-r1'));
    await press(q('question-own-why'), 'Enter');
    expect(q('question-own-why')).not.toBeNull();
    expect(respond).not.toHaveBeenCalled();
    // An answer in between says that the next Enter is meant.
    await typeInto(q('question-own-why') as HTMLInputElement, 'no');
    await press(q('question-own-why'), 'Enter');
    expect(respond.mock.calls).toEqual([['r1', { optionId: 'answer', answers: { db: 'postgres', why: 'no' } }]]);
  });

  it('leaves nothing for the browser to do with a held Enter', async () => {
    await askTwo();
    await press(card(), '1');
    await press(card(), 'Enter');
    ahead += 1000;
    const held = (el: Element) => {
      const e = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
      el.dispatchEvent(e);
      return e.defaultPrevented;
    };
    // It would send the form from the field, and click the button.
    expect([held(q('question-own-why')), held(q('question-submit-r1'))]).toEqual([true, true]);
    await threadOf('claude');
    await ask({ requestId: 'r2' });
    await click(q('approval-why-r2'));
    expect(held(q('approval-reason-r2'))).toBe(false);
  });

  it('starts the next question with its text in view, and scrolls to a choice picked by its digit', async () => {
    await ask({ kind: 'question', summary: 'x', details: null, options: answering, questions: [which, { ...which, id: 'b', text: 'And here?' }] });
    const box = mounted!.container.querySelector('.chat-request__body')!;
    const tops = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return { top: this === box ? 100 : this.matches('.chat-question__step') ? 40 : 0 } as DOMRect;
    });
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    box.scrollTop = 260;
    await press(card(), '1');
    await press(card(), 'Enter');
    expect([box.scrollTop, focus.mock.lastCall]).toEqual([200, [{ preventScroll: true }]]);
    tops.mockRestore();
    focus.mockRestore();
    const scroll = vi.mocked(HTMLElement.prototype.scrollIntoView).mockClear();
    await press(card(), '2');
    expect(scroll.mock.contexts).toEqual([q('question-choice-b-1').closest('label')]);
  });

  it('says which MCP server asks and what for, and lets an optional choice be left out', async () => {
    const tags = { ...which, id: 'tags', text: 'Tags', multiSelect: true, allowOther: false, optional: true };
    const form = (requestId: string, questions: object[]) =>
      ask({ requestId, kind: 'question', summary: 'The shop needs some details.', details: { server: 'shop' }, options: answering, questions: questions as never });
    await form('r1', [{ ...which, allowOther: false }, tags]);
    expect(card().querySelector('.chat-request__title')!.textContent).toBe('Question from the MCP server shop');
    expect(card().textContent).toContain('The shop needs some details.');
    expect(card().textContent).not.toContain('You can skip this one.');
    expect((q('question-next-r1') as HTMLButtonElement).disabled).toBe(true);
    await click(q('question-choice-db-0'));
    await click(q('question-next-r1'));
    expect(card().textContent).toContain('You can skip this one.');
    expect(await axeViolations(mounted!.container)).toEqual([]);
    await click(q('question-submit-r1'));
    expect(respond.mock.calls).toEqual([['r1', { optionId: 'answer', answers: { db: 'sqlite' } }]]);
    await done('r1', 'answer');
    await form('r2', [tags]);
    await click(q('question-submit-r2'));
    expect(respond).toHaveBeenLastCalledWith('r2', { optionId: 'answer', answers: {} });
  });

  it('takes the answer to an optional question with one choice back', async () => {
    await askQuestion(which);
    await click(q('question-choice-db-0'));
    expect(q('question-clear-db')).toBeNull(); // it needs an answer
    await done('r1', 'deny');
    await askQuestion({ ...which, text: 'Which one?', optional: true }, 'r2');
    expect(q('question-clear-db')).toBeNull();
    await press(card('r2'), '1');
    expect(isChecked('question-choice-db-0')).toBe(true);
    expect(await axeViolations(mounted!.container)).toEqual([]);
    await click(q('question-clear-db'));
    expect([isChecked('question-choice-db-0'), q('question-clear-db')]).toEqual([false, null]);
    expect(document.activeElement).toBe(q('question-choice-db-0'));
    await typeInto(q('question-own-db') as HTMLInputElement, 'mysql');
    await click(q('question-clear-db'));
    expect((q('question-own-db') as HTMLInputElement).value).toBe('');
    // A choice can be picked again after it.
    await click(q('question-choice-db-0'));
    expect(isChecked('question-choice-db-0')).toBe(true);
    await click(q('question-clear-db'));
    await click(q('question-submit-r2'));
    expect(respond.mock.calls).toEqual([['r2', { optionId: 'answer', answers: {} }]]);
  });

  const open = (id: string, state: 'open' | 'answered' | 'closed' = 'open') => ({
    item: { id, turnId: 't', startedAt: 1, endedAt: state === 'open' ? null : 2, kind: 'question' as const, state, questions: [which] },
  });
  const drawRows = () => mounted!.rerender(React.createElement('div', null,
    rowsOf(chatWire().store(threadId).get()).map((row) => React.createElement(ChatRowView, { key: row.key, threadId, row }))));

  it('leaves a question open after its time, with what was typed, and sends the late answer', async () => {
    await askQuestion(which);
    await typeInto(q('question-own-db') as HTMLInputElement, 'late');
    await done('r1', 'deny', 'timeout');
    await push({ type: 'itemStarted', ...open('q1') });
    expect(card()).toBeNull();
    expect(card('q1').textContent).toContain('It gets your answer as your next message.');
    expect((q('question-own-db') as HTMLInputElement).value).toBe('late');
    expect(chatWire().store(threadId).get().working).toBe(false);
    expect(await axeViolations(mounted!.container)).toEqual([]);
    await push({ type: 'sessionEnded', reason: 'idle' } as never);
    await click(q('question-submit-q1'));
    expect(answerQuestion.mock.calls).toEqual([[threadId, 'q1', { db: 'late' }]]);
    expect(respond).not.toHaveBeenCalled();
    await push({ type: 'itemCompleted', ...open('q1', 'answered') });
    expect(card('q1')).toBeNull();
    await drawRows();
    expect([...mounted!.container.querySelectorAll('.chat-outcome')].map((el) => el.textContent)).toEqual(['No answer (timed out)x', 'AnsweredWhich database?']);
  });

  it('closes an open question without an answer', async () => {
    await push({ type: 'itemStarted', ...open('q1') });
    await click(q('question-dismiss-q1'));
    expect(answerQuestion.mock.calls).toEqual([[threadId, 'q1', null]]);
    await push({ type: 'itemCompleted', ...open('q1', 'closed') });
    await drawRows();
    expect(mounted!.container.querySelector('.chat-outcome')!.textContent).toBe('No answerWhich database?');
  });

  it('forgets what was typed for a question that is over', async () => {
    const own = () => (q('question-own-db') as HTMLInputElement).value;
    await push({ type: 'itemStarted', ...open('q1') });
    await typeInto(q('question-own-db') as HTMLInputElement, 'thrown away');
    await click(q('question-dismiss-q1'));
    await push({ type: 'itemCompleted', ...open('q1', 'closed') });
    await push({ type: 'itemStarted', ...open('q2') });
    expect(own()).toBe('');
    // An ordinary message closed it.
    await typeInto(q('question-own-db') as HTMLInputElement, 'thrown away');
    await push({ type: 'itemCompleted', ...open('q2', 'closed') });
    await push({ type: 'itemStarted', ...open('q3') });
    expect(own()).toBe('');
    // The agent asks the same again: the new card goes on with the words.
    await typeInto(q('question-own-db') as HTMLInputElement, 'half');
    await push(
      { type: 'approval', request: { requestId: 'r1', kind: 'question', summary: 'x', details: null, options: [...answering, { id: 'cancel', label: 'Anuluj', kind: 'cancel' }], questions: [which] } },
      { type: 'itemCompleted', ...open('q3', 'closed') },
    );
    expect([card('q3'), own()]).toEqual([null, 'half']);
    await click(q('approval-option-cancel'));
    await done('r1', 'deny');
    await askQuestion(which, 'r2');
    expect(own()).toBe('');
  });

  it('takes the focus for an open question only from the card it follows', async () => {
    composer.focus();
    await push({ type: 'itemStarted', ...open('q1') });
    expect(document.activeElement).toBe(composer);
    composer.blur();
    await push({ type: 'itemCompleted', ...open('q1', 'closed') });
    await push({ type: 'itemStarted', ...open('q2') });
    expect(document.activeElement).toBe(document.body);
    // A request the agent waits for does take it, also behind an open question.
    await askQuestion({ id: 'x', text: 'Go on?' }, 'r1');
    expect(document.activeElement).toBe(card());
    await done('r1', 'deny', 'timeout');
    await push({ type: 'itemStarted', item: { ...open('q3').item, questions: [{ id: 'x', text: 'Go on?' }] } });
    expect(document.activeElement).toBe(card('q3'));
  });

  it('asks about the folder before a late answer starts the agent there', async () => {
    const trustFolder = vi.fn(async () => ({ ok: true as const }));
    Object.assign(window.mc.chat, { trustFolder });
    const { ConfirmHost } = await import(/* @vite-ignore */ `${src}ui/ConfirmDialog`);
    const dialogs = await mount(React.createElement(ConfirmHost));
    const confirm = (testId: string) => click(document.querySelector(`[data-testid="${testId}"]`)!);
    const refused = { ok: false, code: 'folderUntrusted', message: 'x', folder: { path: 'C:\\p', files: [] } };
    await push({ type: 'itemStarted', ...open('q1') });
    await click(q('question-choice-db-0'));
    answerQuestion.mockResolvedValueOnce(refused);
    await click(q('question-submit-q1'));
    await confirm('confirm-cancel');
    expect(trustFolder).not.toHaveBeenCalled();
    expect(toastRows().at(-1).text).toBe('The answer could not be sent to the agent: This folder is not trusted yet');
    answerQuestion.mockReset().mockResolvedValueOnce(refused).mockResolvedValueOnce({ ok: true });
    await click(q('question-submit-q1'));
    await confirm('confirm-ok');
    expect(trustFolder.mock.calls).toEqual([['C:\\p']]);
    expect(answerQuestion.mock.calls).toEqual([[threadId, 'q1', { db: 'sqlite' }], [threadId, 'q1', { db: 'sqlite' }]]);
    await dialogs.unmount();
  });

  it('says in the language of the app why a late answer did not go out', async () => {
    answerQuestion.mockResolvedValueOnce({ ok: false, code: 'notInstalled', message: 'claude is not installed' });
    await push({ type: 'itemStarted', ...open('q1') });
    await click(q('question-choice-db-0'));
    await click(q('question-submit-q1'));
    expect(toastRows().at(-1).text).toBe('The answer could not be sent to the agent: The provider is not installed');
    expect(card('q1')).not.toBeNull();
  });

  it('says that a secret has to be asked for again', async () => {
    await askQuestion({ id: 'key', text: 'Which key?', secret: true });
    await done('r1', 'deny', 'timeout');
    await drawRows();
    expect(q('chat-missed').textContent).toBe('Nobody answered, so the agent did not do it.xAsk again');
  });

  it('names the agent that asks', async () => {
    await threadOf('codex');
    await askQuestion(which);
    expect(card().getAttribute('aria-label')).toMatch(/^Question from .*Codex/);
  });

  it('drops a request nobody can answer after its session ended', async () => {
    await ask();
    await push({ type: 'sessionEnded', reason: 'crashed' });
    expect(card()).toBeNull();
    const entry = chatWire().store(threadId).get().entries.get('approval:r1');
    expect(entry).toMatchObject({ outcome: { kind: 'deny', by: 'closed' } });
  });
});

describe('several requests at once', () => {
  const shown = () => mounted!.container.querySelector<HTMLElement>('.chat-pending__card:not([hidden]) > .chat-request');
  const shownId = () => shown()?.dataset.testid?.slice('approval-card-'.length);
  /** In the card on screen. */
  const own = (testId: string) => shown()!.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
  const place = () => q('approval-place')?.textContent;
  const askAll = async (...ids: string[]) => { for (const requestId of ids) await ask({ requestId, summary: requestId }); };
  /** The service settles a request before it says that the answer went out. */
  const settles = () => respond.mockImplementation(async (id: string) => { await done(id, 'allowOnce'); return { ok: true }; });
  const claude = () => act(async () => changeThreads({
    upserts: [{ id: threadId, agentRef: 'builtin:claude', projectId: 'p', cwd: 'C:\\p', title: 'T', provider: 'claude', status: 'needsYou', createdAt: 1, updatedAt: 1 }],
    removed: [],
  }));
  const which = { id: 'db', text: 'Which database?', choices: ['sqlite', 'postgres'] };
  const answering = [{ id: 'answer', label: 'Odpowiedz', kind: 'answer' as const }];
  const askQuestion = (requestId: string, question: object = which) => ask({ requestId, kind: 'question', summary: 'x', details: null, options: answering, questions: [question as never] });
  const openQuestion = (id: string, questions: object[] = [which]) =>
    push({ type: 'itemStarted', item: { id, turnId: 't', startedAt: 1, endedAt: null, kind: 'question', state: 'open', questions: questions as never } });

  it('shows one card, says which one it is, and brings the next one in its place', async () => {
    settles();
    composer.focus();
    await ask();
    expect([place(), card().getAttribute('aria-label')]).toEqual([undefined, 'The agent asks for permission']);
    await askAll('r2', 'r3');
    expect([shownId(), place(), document.activeElement === card()]).toEqual(['r1', '1 of 3', true]);
    expect(mounted!.container.querySelector('[role="status"]')!.textContent).toBe('Request 1 of 3');
    expect(await axeViolations(mounted!.container)).toEqual([]);
    await press(card(), 'Enter');
    expect([shownId(), place(), document.activeElement === card('r2')]).toEqual(['r2', '2 of 3', true]);
    expect(card('r2').getAttribute('aria-label')).toBe('The agent asks for permission, 2 of 3');
    await click(own('approval-option-no'));
    expect([shownId(), place(), q('approval-next')]).toEqual(['r3', '3 of 3', null]);
    ahead += 1000;
    await press(card('r3'), 'Enter');
    expect(respond.mock.calls.map(([id, { optionId }]) => [id, optionId])).toEqual([['r1', 'once'], ['r2', 'no'], ['r3', 'once']]);
    expect(document.activeElement).toBe(composer);
    await askAll('r4');
    expect([shownId(), place()]).toEqual(['r4', undefined]);
  });

  it('goes to a later one with the arrows, which keep the focus and answer nothing', async () => {
    await askAll('r1', 'r2', 'r3');
    q('approval-next').focus();
    await click(q('approval-next'));
    await clickAtOnce(q('approval-next'));
    expect([shownId(), place(), document.activeElement]).toEqual(['r3', '3 of 3', q('approval-next')]);
    // The buttons are those of another request now.
    await clickAtOnce(own('approval-option-once'));
    expect(respond).not.toHaveBeenCalled();
    await click(q('approval-next'));
    await click(q('approval-previous'));
    expect(shownId()).toBe('r3');
    // The arrows go with the other ones, from under the focus.
    q('approval-next').focus();
    await done('r1', 'deny', 'timeout');
    await done('r2', 'deny', 'timeout');
    expect([shownId(), place(), document.activeElement === card('r3')]).toEqual(['r3', '3 of 3', true]);
  });

  it.each(['Enter', 'Escape'])('takes no second and no held %s for the next card', async (key) => {
    settles();
    composer.focus();
    await askAll('r1', 'r2');
    await press(card(), key);
    expect(document.activeElement).toBe(card('r2'));
    await press(card('r2'), key);
    ahead += 1000;
    await press(card('r2'), key, { repeat: true });
    expect(respond).toHaveBeenCalledTimes(1);
    await press(card('r2'), key);
    expect(respond).toHaveBeenCalledTimes(2);
  });

  it('keeps a held Escape from the rest of the app', async () => {
    const heard = vi.fn();
    window.addEventListener('keydown', heard);
    await ask();
    await press(card(), 'Escape', { repeat: true });
    window.removeEventListener('keydown', heard);
    expect([heard.mock.calls.length, respond.mock.calls.length]).toEqual([0, 0]);
  });

  it('takes no digit pressed twice for the next question', async () => {
    composer.focus();
    await askQuestion('r1');
    await askQuestion('r2');
    const isPicked = () => (own('question-choice-db-1') as HTMLInputElement).checked;
    await press(card(), '2');
    await done('r1', 'answer');
    expect(document.activeElement).toBe(card('r2'));
    await press(card('r2'), '2');
    expect([isPicked(), document.activeElement === card('r2')]).toEqual([false, true]);
    ahead += 1000;
    await press(card('r2'), '2');
    expect(isPicked()).toBe(true);
  });

  it('leaves a digit that picks nothing on a new card to the message of the user', async () => {
    composer.focus();
    await askNow();
    expect(document.activeElement).toBe(card());
    await press(card(), '3');
    expect([document.activeElement, respond.mock.calls.length]).toEqual([composer, 0]);
    await done('r1', 'deny');
    // Two choices and an own answer: there is no fourth.
    await askNow({ requestId: 'r2', kind: 'question', summary: 'x', details: null, options: answering, questions: [which] });
    expect(document.activeElement).toBe(card('r2'));
    await press(card('r2'), '4');
    expect(document.activeElement).toBe(own('question-own-db'));
  });

  it('takes no double click for the next card', async () => {
    settles();
    await claude();
    await askAll('r1', 'r2');
    await click(own('approval-option-no'));
    expect(shownId()).toBe('r2');
    for (const id of ['approval-option-no', 'approval-option-once', 'approval-option-always', 'approval-why-r2']) await clickAtOnce(own(id));
    expect([respond.mock.calls.length, q('approval-reason-r2')]).toEqual([1, null]);
  });

  it('keeps what was typed and picked in the cards that are not on screen', async () => {
    await claude();
    await ask();
    await askQuestion('r2', { id: 'key', text: 'Which key?', secret: true });
    await askAll('r3');
    await click(q('approval-why-r1'));
    await typeInto(q('approval-reason-r1') as HTMLTextAreaElement, 'use pnpm');
    await click(q('approval-next'));
    await typeInto(own('question-own-key') as HTMLInputElement, 'hunter2');
    await done('r3', 'deny', 'timeout');
    await click(q('approval-next'));
    expect([shownId(), (own('approval-reason-r1') as HTMLTextAreaElement).value]).toEqual(['r1', 'use pnpm']);
    await done('r1', 'deny', 'timeout');
    expect([shownId(), (own('question-own-key') as HTMLInputElement).value]).toEqual(['r2', 'hunter2']);
  });

  it('opens the field for a reason with the keyboard, and Escape still leaves it first and denies then', async () => {
    await claude();
    await ask();
    q('approval-why-r1').focus();
    // Enter on a button is the button's: the card does not allow with it.
    await press(q('approval-why-r1'), 'Enter');
    expect(respond).not.toHaveBeenCalled();
    await click(q('approval-why-r1'));
    const why = q('approval-reason-r1') as HTMLTextAreaElement;
    await typeInto(why, 'use pnpm');
    await press(why, 'Enter');
    await press(why, 'Escape');
    expect([respond.mock.calls.length, document.activeElement === card()]).toEqual([0, true]);
    await press(card(), 'Escape');
    expect(respond.mock.calls).toEqual([['r1', { optionId: 'no', note: 'use pnpm' }]]);
  });

  it('gives the next card no focus while the user writes: in the composer, or a reason whose request is over', async () => {
    await claude();
    composer.focus();
    composer.value = 'half typed';
    await askAll('r1', 'r2', 'r3');
    await done('r1', 'deny', 'timeout');
    expect([shownId(), document.activeElement]).toEqual(['r2', composer]);
    composer.value = '';
    await click(q('approval-why-r2'));
    await typeInto(q('approval-reason-r2') as HTMLTextAreaElement, 'no, bec');
    await done('r2', 'deny', 'timeout');
    expect([shownId(), document.activeElement]).toEqual(['r3', document.body]);
  });

  it('shows a request before an open question, but takes none away that the user is at', async () => {
    composer.focus();
    await openQuestion('q1');
    expect([shownId(), place(), document.activeElement]).toEqual(['q1', undefined, composer]);
    await askAll('r1');
    expect([shownId(), place(), document.activeElement === card()]).toEqual(['r1', '1 of 2', true]);
    await done('r1', 'allowOnce');
    expect([shownId(), place(), document.activeElement === card('q1')]).toEqual(['q1', '2 of 2', false]);
    own('question-own-db').focus();
    await askAll('r2');
    expect([shownId(), place(), document.activeElement]).toEqual(['q1', '2 of 2', own('question-own-db')]);
    await typeInto(own('question-own-db') as HTMLInputElement, 'mysql');
    answerQuestion.mockImplementationOnce(async () => {
      await push({ type: 'itemCompleted', item: { id: 'q1', turnId: 't', startedAt: 1, endedAt: 2, kind: 'question', state: 'answered', questions: [which] } });
      return { ok: true };
    });
    await press(own('question-own-db'), 'Enter');
    expect([shownId(), document.activeElement === card('r2')]).toEqual(['r2', true]);
    await press(card('r2'), 'Enter');
    expect(respond).not.toHaveBeenCalled();
  });

  it('takes no Enter for the question that a request over its time turned into', async () => {
    composer.focus();
    await askQuestion('r1');
    await press(card(), '1');
    await done('r1', 'deny', 'timeout');
    await openQuestion('q1');
    expect(document.activeElement).toBe(card('q1'));
    await press(card('q1'), 'Enter');
    expect(answerQuestion).not.toHaveBeenCalled();
    ahead += 1000;
    await press(card('q1'), 'Enter');
    expect(answerQuestion.mock.calls).toEqual([[threadId, 'q1', { db: 'sqlite' }]]);
  });

  it('starts a batch of its own in another thread', async () => {
    await askAll('r1', 'r2');
    await done('r1', 'deny');
    expect(place()).toBe('2 of 2');
    await mounted!.rerender(React.createElement(PendingApprovals, { threadId: `other${threadId}` }));
    await mounted!.rerender(React.createElement(PendingApprovals, { threadId }));
    expect([shownId(), place()]).toEqual(['r2', undefined]);
  });
});

describe('the input of a tool', () => {
  let tools = 0;
  const tool = async (input: unknown) => {
    const requestId = `tool${++tools}`;
    await ask({ requestId, kind: 'tool', summary: 'unimux: help', details: { tool: 'mcp__unimux__help', input } });
    const lines = [...card(requestId).querySelectorAll('.chat-request__lines > div')].map((line) => line.textContent);
    return { lines, json: card(requestId).querySelector('pre')?.textContent };
  };

  it('is one line for each field while it is short and flat', async () => {
    const input = { topic: 'agents', page: 2, all: false, by: null, id: '7', empty: '', edge: ' x', flag: 'true' };
    expect(await tool({ topic: 'agents' })).toEqual({ lines: ['topic: agents'], json: undefined });
    expect(await axeViolations(mounted!.container)).toEqual([]);
    const { flag, edge, ...six } = input;
    expect((await tool(six)).lines).toEqual(['topic: agents', 'page: 2', 'all: false', 'by: null', 'id: "7"', 'empty: ""']);
    expect((await tool({ flag, edge, hidden: 'a\u200Bb' })).lines).toEqual(['flag: "true"', 'edge: " x"', 'hidden: a<U+200B>b']);
  });

  it.each([
    ['nested', { topic: { name: 'agents' } }],
    ['a list', ['agents']],
    ['of several lines', { text: 'a\nb' }],
    ['long', { text: 'x'.repeat(200) }],
    ['with spaces that could push its end to a line of its own', { path: `docs/tmp${' '.repeat(60)}recursive: false`, recursive: true }],
    ['with two spaces in a row', { text: 'a  b' }],
    ['with many fields', Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((n) => [`f${n}`, n]))],
    ['with a name that could pass for a line', { 'topic: agents\nx': 1 }],
  ])('stays whole when it is %s', async (_, input) => {
    expect(await tool(input)).toEqual({ lines: [], json: JSON.stringify(input, null, 2) });
  });
});
