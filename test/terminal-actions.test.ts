// @vitest-environment jsdom
// Copying the last answer of an agent or the last output of a shell, and going back to the cell used before.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ copied: [] as string[], toasts: [] as string[], focused: [] as string[], output: null as string | null, exported: null as unknown, state: null as any, ui: { focusedCellId: null as string | null }, listeners: [] as Array<(now: any, before: any) => void> }));
vi.mock('../src/renderer/src/store', () => ({
  getS: () => h.state, toast: (text: string) => h.toasts.push(text),
  useStore: { getState: () => ({ s: h.state, ui: h.ui }), subscribe: (l: (now: any, before: any) => void) => h.listeners.push(l) },
}));
vi.mock('../src/renderer/src/i18n', () => ({ tr: (key: string) => key }));
vi.mock('../src/renderer/src/actions', () => ({ focusCell: (id: string) => h.focused.push(id) }));
vi.mock('../src/renderer/src/convExport', () => ({ cellExportSource: () => ({ cli: 'claude', id: 'x' }) }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: { commands: () => ({ lastOutput: () => h.output, jump: () => false }) } }));

const load = async () => ({ ...(await import(/* @vite-ignore */ '../src/renderer/src/terminals/' + 'terminalActions')), ...(await import(/* @vite-ignore */ '../src/renderer/src/' + 'previousCell')) }) as any;
const cell = (id: string, profileId: string) => ({ id, profileId });

beforeEach(() => {
  h.copied = []; h.toasts = []; h.focused = []; h.output = null;
  h.state = { profiles: [{ id: 'shell', cli: 'shell' }, { id: 'claude', cli: 'claude' }], projects: [{ id: 'p', tabs: [{ id: 't', cells: [cell('sh', 'shell'), cell('ai', 'claude'), cell('b', 'shell')] }] }] };
  vi.stubGlobal('mc', { clipboardWrite: (text: string) => h.copied.push(text), conversations: { exportData: async () => h.exported } });
});

describe('copy the last answer or output', () => {
  it('takes the output of the last command of a shell, or says that there is none', async () => {
    const { copyLastOutput } = await load();
    await copyLastOutput('sh');
    expect([h.copied, h.toasts]).toEqual([[], ['Nie widać tu wyniku żadnego polecenia.']]);
    h.output = 'done';
    await copyLastOutput('sh');
    expect(h.copied).toEqual(['done']);
  });

  it('takes the last message of an agent, not its tools and not the prompt after it', async () => {
    const { copyLastOutput } = await load();
    const msg = (role: string, text: string) => ({ kind: 'msg', role, text, ts: 0 });
    h.exported = { ok: true, capped: false, items: [msg('assistant', 'first'), msg('assistant', 'last'), { kind: 'tool', name: 'Bash', detail: 'ls', ts: 0 }, msg('user', 'next')] };
    await copyLastOutput('ai');
    expect(h.copied).toEqual(['last']);
    // Only the beginning of a very long one was read: its last message is not the last.
    h.exported = { ok: true, capped: true, items: [msg('assistant', 'old')] };
    await copyLastOutput('ai');
    h.exported = { ok: false, capped: false, items: [] };
    await copyLastOutput('ai');
    expect(h.copied).toEqual(['last']);
    expect(h.toasts.slice(-2)).toEqual(['Ta rozmowa jest za długa, żeby odczytać z niej ostatnią odpowiedź.', 'Ten agent nie ma jeszcze żadnej odpowiedzi.']);
  });
});

it('goes to and fro between two cells and leaves out one that is closed', async () => {
  const { trackUsedCells, goToPreviousCell, previousCell } = await load();
  trackUsedCells();
  const use = (id: string) => { const before = { ui: { ...h.ui } }; h.ui.focusedCellId = id; for (const l of h.listeners) l({ ui: { focusedCellId: id } }, before); };
  goToPreviousCell();
  use('sh'); use('b'); use('ai');
  goToPreviousCell();
  expect(h.focused).toEqual(['b']);
  use('b');
  expect(previousCell()).toBe('ai');
  h.state.projects[0].tabs[0].cells.splice(1, 1);
  expect(previousCell()).toBe('sh');
});
