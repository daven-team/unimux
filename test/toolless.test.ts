// @vitest-environment jsdom
// The toast about agents that started while the tool server did not run (src/renderer/src/toolless.ts), with the real toasts.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const restartCell = vi.fn();
const statuses: Record<string, string> = {};
let ofOtherWindow: string[] = [];
let info: { running: boolean; startedWithoutTools?: string[] } = { running: false };
vi.mock('../src/renderer/src/actions', () => ({ restartCell }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: { status: (id: string) => statuses[id] ?? 'idle' } }));
vi.mock('../src/renderer/src/windowRole', () => ({ cellShownHere: (id: string) => !ofOtherWindow.includes(id) }));
vi.mock('../src/renderer/src/store', () => ({
  getS: () => ({ settings: { language: 'en' }, projects: [{ id: 'p', tabs: [{ id: 't', cells: [{ id: 'a', session: { cli: 'claude', id: 's' } }, { id: 'b' }, { id: 'c' }] }] }] }),
}));
vi.mock('../src/renderer/src/i18n', () => ({ tr: (key: string, params?: { count: number }) => key.replace('{count}', String(params?.count)) }));

// The renderer is not part of the node tsconfig: loaded through a variable, so tsc does not follow the import.
const base = '../src/renderer/src/';
type Row = { id: number; text: string; action: { onClick(): void } };

/** A window of its own: the modules start over. */
async function page() {
  vi.resetModules();
  const ui = await import(/* @vite-ignore */ `${base}ui/Toast`);
  const { tellOfToolless } = await import(/* @vite-ignore */ `${base}toolless`);
  const tell = (...cells: string[]) => tellOfToolless(info = { running: true, ...(cells.length > 0 ? { startedWithoutTools: cells } : {}) });
  const rows = () => ui.toastRows() as Row[];
  return { tell, rows, count: () => rows().map((row) => row.text.match(/\((\d+)\)/)?.[1]), close: () => ui.dismissToast(rows()[0]!.id) };
}

describe('agents that started without the tool server', () => {
  beforeEach(() => {
    restartCell.mockClear();
    ofOtherWindow = [];
    for (const id of Object.keys(statuses)) delete statuses[id];
    Object.assign(window, { mc: { getMcpInfo: async () => info } });
  });

  it('says it once and goes when they have the tools', async () => {
    const { tell, rows, count } = await page();
    tell();
    expect(rows()).toEqual([]);
    tell('a', 'b');
    tell('a', 'b');
    expect(count()).toEqual(['2']);
    tell('b');
    expect(count()).toEqual(['1']);
    tell();
    expect(rows()).toEqual([]);
  });

  it('comes back after the user closed it only for another agent', async () => {
    const { tell, rows, count, close } = await page();
    tell('a', 'b');
    close();
    tell('a', 'b');
    tell('b');
    expect(rows()).toEqual([]);
    tell('b', 'c');
    expect(count()).toEqual(['2']);
  });

  it('restarts those that do not work, on their conversations, and only the ones of this window', async () => {
    const { tell, rows, count } = await page();
    ofOtherWindow = ['c'];
    statuses.b = 'working';
    tell('a', 'b', 'c', 'gone');
    expect(count()).toEqual(['2']);
    rows()[0]!.action.onClick();
    await vi.waitFor(() => expect(restartCell).toHaveBeenCalled());
    expect(restartCell.mock.calls).toEqual([['a', 'resume']]);
  });
});
