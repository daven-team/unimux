// @vitest-environment jsdom
// "Poproś agenta o zmianę" (1.3.0, plan 11): the request of the user reaches the owner of a card and waits there to be sent.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AskAgentResult, Card, Page } from '../src/shared/dashboard';
import { translate } from '../src/shared/i18n';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

const m = vi.hoisted(() => ({
  askAgent: vi.fn(), clipboardWrite: vi.fn(), paste: vi.fn(), bracketedPaste: vi.fn(), openAgentDraft: vi.fn(),
  showCellAnywhere: vi.fn(), cellShownHere: vi.fn(), cellRefusesPaths: vi.fn(),
}));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: { paste: m.paste, bracketedPaste: m.bracketedPaste } }));
vi.mock('../src/renderer/src/agent/threadStore', () => ({ openAgentDraft: m.openAgentDraft }));
vi.mock('../src/renderer/src/waiting', () => ({ showCellAnywhere: m.showCellAnywhere }));
vi.mock('../src/renderer/src/windowRole', () => ({ cellShownHere: m.cellShownHere, detachedId: null }));
vi.mock('../src/renderer/src/pathDrop', () => ({ cellRefusesPaths: m.cellRefusesPaths }));

const card: Card = {
  id: 'a', ownerKind: 'cell', ownerId: 'c1', title: 'PRs', request: '', size: 'small', position: 0, updatedAt: 1,
  body: { kind: 'text', markdown: 'x' },
};
const PROMPT = 'Please change the card. My request: one\ntwo';
const toCell: AskAgentResult = { ok: true, target: { kind: 'cell', cellId: 'c1' }, prompt: PROMPT };
const en = (key: string): string => translate('en', key as never);

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let askAgent: (item: Card | Page, text: string) => Promise<void>; let CardView: any; let PageView: any; let ui: any; let menus: any; let react: any;
beforeAll(async () => {
  vi.stubGlobal('mc', {
    platform: 'win32', dashboard: { askAgent: m.askAgent }, clipboardWrite: m.clipboardWrite, on: () => () => undefined,
    applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined),
  });
  document.documentElement.lang = 'en';
  const load = (path: string) => import(/* @vite-ignore */ base + path);
  ({ askAgent } = await load('dashboard/askAgent'));
  ({ CardView } = await load('dashboard/CardView'));
  ({ PageView } = await load('dashboard/PageView'));
  [ui, menus, react] = [await load('ui/Toast'), await load('ui/ContextMenu'), await import('react')];
}, 60000);

beforeEach(() => {
  for (const mock of Object.values(m)) mock.mockReset();
  m.askAgent.mockResolvedValue(toCell);
  m.bracketedPaste.mockReturnValue(true);
  m.cellShownHere.mockReturnValue(true);
  m.cellRefusesPaths.mockReturnValue(false);
  ui.clearToasts();
});

describe('askAgent', () => {
  it('pastes into the owner cell without pressing Enter', async () => {
    await askAgent(card, 'one\ntwo');
    expect(m.askAgent).toHaveBeenCalledWith('a', 'one\ntwo');
    expect(m.showCellAnywhere).toHaveBeenCalledWith('c1');
    expect(m.paste.mock.calls).toEqual([['c1', PROMPT, false, { focus: true }]]);
    expect(m.clipboardWrite).not.toHaveBeenCalled();
  });
  it('sends no line break to a program that would take it as Enter', async () => {
    m.bracketedPaste.mockReturnValue(false);
    await askAgent(card, 'one\ntwo');
    expect(m.paste).toHaveBeenCalledWith('c1', 'Please change the card. My request: one two', false, { focus: true });
  });
  it.each([['of another window', () => m.cellShownHere.mockReturnValue(false)], ['that does not run', () => m.cellRefusesPaths.mockReturnValue(true)]])(
    'keeps the request in the clipboard for a cell %s', async (_, given) => {
      given();
      await askAgent(card, 'one\ntwo');
      expect(m.showCellAnywhere).toHaveBeenCalledWith('c1');
      expect(m.paste).not.toHaveBeenCalled();
      expect(m.clipboardWrite).toHaveBeenCalledWith(PROMPT);
    },
  );
  it('opens a draft in the owner thread', async () => {
    m.askAgent.mockResolvedValue({ ok: true, target: { kind: 'thread', threadId: 't1' }, prompt: PROMPT });
    await askAgent(card, 'x');
    expect(m.openAgentDraft.mock.calls).toEqual([[{ threadId: 't1' }, PROMPT]]);
    expect(m.paste).not.toHaveBeenCalled();
  });
  it('opens a draft with the owner agent in the project of the card', async () => {
    m.askAgent.mockResolvedValue({ ok: true, target: { kind: 'agent', agentRef: 'unimux:reporter', projectId: 'p' }, prompt: PROMPT });
    await askAgent(card, 'x');
    expect(m.openAgentDraft.mock.calls).toEqual([[{ agentRef: 'unimux:reporter', projectId: 'p' }, PROMPT]]);
  });
});

describe('asking about a page', () => {
  const page: Page = { id: 'w', ownerKind: 'cell', ownerId: 'c1', title: 'Plan', kind: 'markdown', content: '# Plan', rev: 1, updatedAt: 1 };
  let mounted: Mounted | undefined;
  const find = <T extends HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);
  const click = (el: Element | null) => act(async () => { (el as HTMLElement).click(); });
  const open = async () => {
    mounted = await mount(react.createElement(react.Fragment, null, react.createElement(PageView, { page }), react.createElement(ui.ToastHost)));
    await click(find('dashboard-page-ask'));
    return find<HTMLTextAreaElement>('dashboard-ask-text')!;
  };
  afterEach(() => mounted?.unmount());

  it('passes the request on from the head of the page', async () => {
    const field = await open();
    expect(find('dashboard-page-ask')!.getAttribute('aria-expanded')).toBe('true');
    expect(await axeViolations(document.body)).toEqual([]);
    await typeInto(field, 'shorter');
    await press(field, 'Enter', { ctrlKey: true });
    expect(m.askAgent.mock.calls).toEqual([['w', 'shorter']]);
    expect(m.paste).toHaveBeenCalledWith('c1', PROMPT, false, { focus: true });
    expect(find('dashboard-ask')).toBeNull();
  });
  it('gives the focus back to its button when the user cancels', async () => {
    await press(await open(), 'Escape');
    expect(find('dashboard-ask')).toBeNull();
    expect(document.activeElement).toBe(find('dashboard-page-ask'));
  });
  it.each([
    ['ownerGone', 'Agent, który dodał tę stronę, już nie istnieje. Możesz ją usunąć.'],
    ['agentModeOff', 'Tę stronę dodał agent z trybu Agent, a ten tryb jest wyłączony. Włącz go, aby poprosić o zmianę.'],
    ['unknownCard', 'Tej strony już nie ma na pulpicie.'],
  ])('speaks of a page when it is refused with %s', async (reason, text) => {
    m.askAgent.mockResolvedValue({ ok: false, reason });
    await typeInto(await open(), 'shorter');
    await click(find('dashboard-ask-send'));
    expect(document.body.textContent).toContain(en(text));
  });
  it('is not offered while the dashboard is read-only', async () => {
    mounted = await mount(react.createElement(PageView, { page, readOnly: true }));
    expect(find('dashboard-page-ask')).toBeNull();
  });
});

describe('the request popover', () => {
  let mounted: Mounted | undefined;
  const find = <T extends HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);
  const click = (el: Element | null) => act(async () => { (el as HTMLElement).click(); });
  const open = async () => {
    mounted = await mount(react.createElement(react.Fragment, null,
      react.createElement(CardView, { card, ownerLabel: 'B', readOnly: false }), react.createElement(menus.ContextMenuHost), react.createElement(ui.ToastHost)));
    await click(document.querySelector('[aria-haspopup="menu"]'));
    await click(find('dashboard-card-ask'));
    return find<HTMLTextAreaElement>('dashboard-ask-text')!;
  };
  afterEach(() => mounted?.unmount());

  it('sends with Ctrl+Enter and closes', async () => {
    const field = await open();
    expect(field.maxLength).toBe(2000);
    expect(find<HTMLButtonElement>('dashboard-ask-send')!.disabled).toBe(true);
    expect(await axeViolations(find('dashboard-ask')!)).toEqual([]);
    await typeInto(field, 'weekly');
    await press(field, 'Enter');
    expect(m.askAgent).not.toHaveBeenCalled();
    await press(field, 'Enter', { ctrlKey: true });
    expect(m.askAgent.mock.calls).toEqual([['a', 'weekly']]);
    expect(find('dashboard-ask')).toBeNull();
  });
  it('says that the owner is gone', async () => {
    m.askAgent.mockResolvedValue({ ok: false, reason: 'ownerGone' });
    await typeInto(await open(), 'weekly');
    await click(find('dashboard-ask-send'));
    expect(document.body.textContent).toContain(en('Agent, który dodał tę kartę, już nie istnieje. Możesz ją usunąć.'));
    expect(find('dashboard-ask')).toBeNull();
  });
  it('says that Agent mode is off, not that the owner is gone', async () => {
    m.askAgent.mockResolvedValue({ ok: false, reason: 'agentModeOff' });
    await typeInto(await open(), 'weekly');
    await click(find('dashboard-ask-send'));
    expect(document.body.textContent).toContain(en('Tę kartę dodał agent z trybu Agent, a ten tryb jest wyłączony. Włącz go, aby poprosić o zmianę.'));
    expect(document.body.textContent).not.toContain(en('Agent, który dodał tę kartę, już nie istnieje. Możesz ją usunąć.'));
  });
  it('says so too when the thread goes before its draft opens', async () => {
    m.askAgent.mockResolvedValue({ ok: true, target: { kind: 'thread', threadId: 't1' }, prompt: PROMPT });
    m.openAgentDraft.mockRejectedValueOnce(new Error('unknown thread'));
    await typeInto(await open(), 'weekly');
    await click(find('dashboard-ask-send'));
    expect(document.body.textContent).toContain(en('Agent, który dodał tę kartę, już nie istnieje. Możesz ją usunąć.'));
    expect(find('dashboard-ask')).toBeNull();
  });
  it('keeps the text when the request could not be passed on', async () => {
    m.askAgent.mockRejectedValue(new Error('closing'));
    await typeInto(await open(), 'weekly');
    await click(find('dashboard-ask-send'));
    expect(document.body.textContent).toContain(en('Nie udało się przekazać prośby agentowi.'));
    expect(find<HTMLTextAreaElement>('dashboard-ask-text')!.value).toBe('weekly');
  });
});
