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
let threads = 0;
let seq = 0;
const frames: Array<() => void> = [];
const respond = vi.fn();

beforeAll(async () => {
  Object.assign(window, { mc: { platform: 'win32', chat: { respond, visible: vi.fn(), read: vi.fn() } } });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
  React = await import('react');
  ({ PendingApprovals } = await import(/* @vite-ignore */ `${src}agent/PendingApprovals`));
  ({ ChatRowView } = await import(/* @vite-ignore */ `${src}agent/cards/ChatRowView`));
  ({ toastRows } = await import(/* @vite-ignore */ `${src}ui/Toast`));
});
beforeEach(async () => {
  respond.mockReset().mockResolvedValue({ ok: true });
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
const ask = (more: Partial<ApprovalRequest> = {}): Promise<void> =>
  push({ type: 'approval', request: { requestId: 'r1', kind: 'command', summary: 'npm test', details: { command: 'npm test', cwd: 'C:\\p' }, options: opts, ...more } });
const done = (requestId: string, kind: 'allowOnce' | 'deny' | 'answer', by: 'user' | 'timeout' | 'closed' = 'user') =>
  push({ type: 'approvalDone', requestId, decision: { optionId: kind, kind, by } });
const q = (testId: string) => mounted!.container.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const card = (id = 'r1') => q(`approval-card-${id}`);
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });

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
    expect(toastRows().at(-1)).toMatchObject({ tone: 'danger', text: 'The answer could not be sent to the agent: gone' });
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

  it('sends the answers of a question once every choice is made', async () => {
    const options = [{ id: 'answer', label: 'Odpowiedz', kind: 'answer' as const }, { id: 'cancel', label: 'Anuluj', kind: 'cancel' as const }];
    await ask({ kind: 'question', summary: 'Which?', details: null, options, questions: [{ id: 'db', text: 'Which database?', choices: ['sqlite', 'postgres'] }, { id: 'why', text: 'Anything else?' }] });
    expect(await axeViolations(mounted!.container)).toEqual([]);
    const submit = q('question-submit-r1') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    await press(card(), 'Enter');
    await click(q('question-choice-db-1'));
    expect(submit.disabled).toBe(false);
    await click(submit);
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
    expect([...mounted!.container.querySelectorAll('.chat-outcome')].map((el) => el.textContent)).toEqual([
      'Allowednpm test', 'Denied (timed out)rm -rf build', 'AnsweredWhich?', 'Denied (thread closed)curl',
    ]);
  });

  it('drops a request nobody can answer after its session ended', async () => {
    await ask();
    await push({ type: 'sessionEnded', reason: 'crashed' });
    expect(card()).toBeNull();
    const entry = chatWire().store(threadId).get().entries.get('approval:r1');
    expect(entry).toMatchObject({ outcome: { kind: 'deny', by: 'closed' } });
  });
});
