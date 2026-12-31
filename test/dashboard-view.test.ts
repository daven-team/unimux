// @vitest-environment jsdom
// The Dashboard page (1.3.0, plan 11): the cards agents add, what the user may do with them, and the reading of the snapshot.
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeDashboard, emptyDashboard, type ApplyResult, type Card, type Dashboard, type Page, type UserChange } from '../src/shared/dashboard';
import { translate } from '../src/shared/i18n';
import { axeViolations, mount, press, type Mounted } from './helpers/dom';
import { loadInOrder } from './helpers/load';

// The terminals need a real layout; nothing here draws one.
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }),
}));

const rich = (): Dashboard => decodeDashboard(JSON.parse(readFileSync('test/fixtures/dashboard/dashboard-v1-rich.json', 'utf8')));
const en = (key: string, params?: Record<string, string>): string => translate('en', key as never, params);

const get = vi.fn<() => Promise<Dashboard>>();
const userChange = vi.fn<(change: UserChange) => Promise<ApplyResult>>();
const refreshNow = vi.fn<(cardId: string) => Promise<{ ok: boolean }>>();
const clipboardWrite = vi.fn();
const openExternal = vi.fn();
const listeners = new Set<(revision: number) => void>();
const mc: Record<string, unknown> = {
  platform: 'win32',
  dashboard: { get, userChange, refreshNow },
  chat: { list: async () => [] },
  clipboardWrite, openExternal,
  applyStateEdit: () => new Promise(() => undefined),
  loadSnapshot: () => new Promise(() => undefined),
  on: (channel: string, cb: (revision: number) => void) => {
    if (channel !== 'dashboard:changed') return () => undefined;
    listeners.add(cb);
    return () => { listeners.delete(cb); };
  },
};

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let view: any; let bodies: any; let store: any; let owners: any; let ui: any; let menus: any; let react: any; let server: any;
beforeAll(async () => {
  vi.stubGlobal('mc', mc);
  document.documentElement.lang = 'en';
  const load = (path: string) => import(/* @vite-ignore */ base + path);
  [view, bodies, store, owners, ui, menus] = await loadInOrder(load, [
    'dashboard/DashboardView', 'dashboard/cardBodies', 'dashboard/dashboardStore', 'dashboard/owners', 'ui/Toast', 'ui/ContextMenu',
  ]);
  react = await import('react');
  server = await import('react-dom/server');
}, 60000);

const html = (node: unknown): string => server.renderToStaticMarkup(node);
const h = (type: unknown, props: object) => react.createElement(type, props);
const cardHtml = (card: Card, props: object = {}): string => html(h(view.CardView, { card, ownerLabel: 'Builder', readOnly: false, ...props }));
const bodyHtml = (dashboard: Dashboard): string => html(h(view.DashboardBody, { dashboard }));
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const flush = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });
const click = (el: Element | null) => act(async () => { (el as HTMLElement).click(); });

let mounted: Mounted | null = null;
beforeEach(() => {
  for (const mock of [get, userChange, refreshNow, clipboardWrite, openExternal]) mock.mockReset();
  store.resetDashboard();
  ui.clearToasts();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  await act(async () => { menus.closeMenu(); });
});

describe('CardView', () => {
  it('renders every body kind with its test id and never HTML from a script', () => {
    const dashboard = rich();
    expect(dashboard.cards).toHaveLength(12);
    for (const card of dashboard.cards) {
      expect(cardHtml(card)).toContain(`data-testid="dashboard-card-${card.id}"`);
      expect(cardHtml(card)).not.toContain('ui-chart-error');
    }
    const scripted = { ...dashboard.cards[0], body: { kind: 'text', markdown: '[x](https://evil.example) <b>hi</b>' }, bodyFrom: 'script' } as Card;
    const m = cardHtml(scripted);
    expect(m).not.toContain('<a ');
    expect(m).not.toContain('<b>');
    expect(m).toContain('&lt;b&gt;hi&lt;/b&gt;');
  });
  it('shows the owner with its provider mark and when the card changed', () => {
    const card = { ...rich().cards[0], refresh: undefined, updatedAt: Date.now() - 3 * 60_000 };
    const m = cardHtml(card, { ownerProvider: 'claude' });
    expect(m).toContain('data-provider-icon="claude"');
    expect(m).toContain(en('Dodane przez {owner}', { owner: 'Builder' }));
    expect(m).toContain('Updated 3 minutes ago');
    expect(cardHtml(card)).not.toContain('data-testid="provider-icon"');
  });
  it('says how the refresh of the card goes', () => {
    const at = Date.now() - 5 * 60_000;
    const refresh = { argv: ['node', 'a.js'], everySeconds: 900, parse: 'auto' };
    const base = { ...rich().cards[0], refreshPaused: undefined, lastRefresh: undefined, bodyFrom: 'script' };
    const foot = (card: object, props?: object) => cardHtml({ ...base, updatedAt: at, refresh, ...card } as Card, props);
    const failed = (kind: string, message?: string) => foot({ lastRefresh: { at, ok: false, kind, message } });
    const lastFailed = (reason: string) => en('Ostatnie odświeżenie nie powiodło się: {reason}', { reason: en(reason) });

    expect(foot({})).toContain('Updated 5 minutes ago');
    expect(foot({ lastRefresh: { at, ok: true } })).toContain('Refreshed 5 minutes ago');
    expect(foot({ lastRefresh: { at: 1, ok: true }, bodyFrom: 'agent' })).toContain('Updated 5 minutes ago');
    // A result of a refresh that was taken away says nothing any more.
    expect(foot({ refresh: undefined, lastRefresh: { at, ok: false, kind: 'exit' } })).toContain('Updated 5 minutes ago');
    expect(failed('exit')).toContain(lastFailed('skrypt zakończył się błędem'));
    expect(failed('timeout')).toContain(lastFailed('limit czasu'));
    // Seen without a tooltip: the reason itself, which would be the part that is cut.
    expect(new DOMParser().parseFromString(failed('timeout'), 'text/html').querySelector('.dash-refresh-text')!.textContent).toBe(en('limit czasu'));
    expect(failed('start', 'node was not found')).toContain(lastFailed('nie udało się uruchomić'));
    expect(failed('start', 'node was not found')).toContain('node was not found');
    expect(failed('output', 'the script printed more than 64 KB')).toContain(lastFailed('za dużo danych'));
    expect(failed('output', 'the output is not valid JSON')).toContain(lastFailed('nieprawidłowy wynik skryptu'));

    const waits = { lastRefresh: { at, ok: false, kind: 'consent' } };
    expect(foot(waits)).toContain(en('Wymaga zgody'));
    expect(foot(waits)).toContain(en('Pokaż zgodę'));
    expect(foot(waits, { readOnly: true })).not.toContain(en('Pokaż zgodę'));
    const paused = foot({ ...waits, refreshPaused: true });
    expect(paused).toContain(en('Odświeżanie wstrzymane'));
    expect(paused).not.toContain(en('Wymaga zgody'));
  });
  it('gives up the name of the owner before the time on a narrow card', () => {
    const m = cardHtml({ ...rich().cards[0], refresh: undefined, updatedAt: Date.now() - 3 * 60_000 } as Card);
    // The mark is there also for an owner whose provider is not known, and names the owner in its tooltip.
    const page = new DOMParser().parseFromString(m, 'text/html');
    const owner = page.querySelector<HTMLElement>('.dash-owner')!;
    expect(owner.title).toBe(en('Dodane przez {owner}', { owner: 'Builder' }));
    expect(owner.firstElementChild!.tagName.toLowerCase()).toBe('svg');
    expect(page.querySelector('.dash-time-long')!.textContent).toBe('Updated 3 minutes ago');
    expect(page.querySelector('.dash-time-short')!.textContent).toBe('3 min. ago');

    const css = readFileSync('src/renderer/src/dashboard/dashboard.css', 'utf8');
    const narrow = (part: string) => {
      const block = [...css.matchAll(/@container dash-foot \(max-width: (\d+)px\) \{([\s\S]*?)\n\}/g)].find(([, , rules]) => rules.includes(part))!;
      return Number(block[1]);
    };
    expect(css).toMatch(/\.dash-card-foot \{[^}]*container: dash-foot \/ inline-size/);
    expect(narrow('.dash-owner-name')).toBeGreaterThan(narrow('.dash-time-short { display: inline; }'));
    // In between, a long name shrinks to nothing before the time loses a letter.
    const shrink = (name: string) => Number(new RegExp(`\\${name} \\{[^}]*flex: 0 (\\d+) auto`).exec(css)![1]);
    expect(shrink('.dash-owner')).toBeGreaterThanOrEqual(1000 * shrink('.dash-updated'));
  });
  it('writes numbers in the shown language and leaves years alone', () => {
    const body = { kind: 'table', columns: ['Year', 'Size'], rows: [[2026, 12345.5], ['x', null]] };
    const m = html(h(bodies.CardBodyView, { body, plain: false }));
    expect(m).toContain('>2026<');
    expect(m).toContain('>12,345.5<');
    expect(m).toContain('>-<');
  });
  it('asks before a link of an agent opens and never navigates the window', async () => {
    const body = { kind: 'text', markdown: '[docs](https://example.com/a) [file](notes.md)' };
    mounted = await mount(h(bodies.CardBodyView, { body, plain: false }));
    for (const link of mounted.container.querySelectorAll('a')) {
      for (const type of ['click', 'auxclick']) {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: type === 'click' ? 0 : 1 });
        await act(async () => { link.dispatchEvent(event); });
        expect(event.defaultPrevented).toBe(true);
      }
    }
    expect(openExternal).not.toHaveBeenCalled();
  });
});

describe('the grid', () => {
  it('gives a card its rows inline and its columns from the style sheet', () => {
    const cards = rich().cards.slice(0, 2).map((card, i) => ({ ...card, size: 'large', cols: 3, rows: i + 1 }) as Card);
    const page = new DOMParser().parseFromString(bodyHtml({ ...rich(), cards }), 'text/html');
    expect([...page.querySelectorAll<HTMLElement>('.dash-slot')].map((slot) => [slot.dataset.cols, slot.style.gridRow])).toEqual([['3', 'span 1'], ['3', 'span 2']]);
    const css = readFileSync('src/renderer/src/dashboard/dashboard.css', 'utf8');
    for (const cols of [2, 3, 4]) expect(css).toContain(`\n.dash-slot[data-cols='${cols}'] { grid-column: span ${cols}; }`);
  });
  it('uses container queries and the 136 px row', () => {
    const css = readFileSync('src/renderer/src/dashboard/dashboard.css', 'utf8');
    expect(readFileSync('src/renderer/src/ui/PageFrame.css', 'utf8')).toMatch(/container-type:\s*inline-size/);
    expect(css).toMatch(/@container[^{]*\(max-width:\s*720px\)/);
    expect(css).toMatch(/@container[^{]*\(max-width:\s*420px\)/);
    expect(css).toContain('grid-auto-rows: 136px');
    expect(css).toContain('grid-auto-flow: dense');
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    // Tighter lines cut off the lower part of letters.
    for (const [, value] of css.matchAll(/line-height:\s*([\d.]+)/g)) expect(Number(value)).toBeGreaterThanOrEqual(1.3);
  });
});

describe('DashboardBody', () => {
  it('shows a read-only line and no card menus for a newer file', () => {
    const newer = 'Ten pulpit zapisała nowsza wersja unimux. Pokazujemy go tylko do odczytu.';
    const more = `aria-label="${en('Więcej akcji')}"`;
    expect(bodyHtml(rich())).toContain(more);
    const m = bodyHtml({ ...rich(), readOnly: true, readOnlyCause: 'newerVersion' });
    expect(m).toContain(en(newer));
    expect(m).not.toContain(more);
    expect(m).not.toContain('is-movable');
    expect(m).not.toContain('dashboard-grip-');
  });
  it('names the real cause of a read-only dashboard, or none', () => {
    const readOnly = (cause?: Dashboard['readOnlyCause'], damaged?: boolean) => bodyHtml({ ...emptyDashboard(), readOnly: true, readOnlyCause: cause, damaged });
    const newer = en('Ten pulpit zapisała nowsza wersja unimux. Pokazujemy go tylko do odczytu.');
    const all = [readOnly('newerVersion'), readOnly('unreadable'), readOnly('noBackup', true), readOnly('off'), readOnly()];
    expect(all.map((m) => m.includes(newer))).toEqual([true, false, false, false, false]);
    expect(all[1]).toContain(en('Nie udało się odczytać pliku pulpitu, więc niczego w nim nie zmieniamy.'));
    expect(all[2]).toContain(en('Plik pulpitu jest uszkodzony i nie udało się zrobić jego kopii, więc niczego w nim nie zmieniamy.'));
    expect(all[4]).toContain(en('Pulpit jest teraz tylko do odczytu.'));
    // Agents cannot add cards either, and no copy was made.
    for (const m of all) expect(m).not.toContain('dashboard-example');
    expect(all[2]).not.toContain(en('Plik pulpitu był uszkodzony. Kopia jest obok, zaczynamy od pustego pulpitu.'));
  });
  it('says once that the file was damaged', async () => {
    mounted = await mount(h(view.DashboardBody, { dashboard: { ...emptyDashboard(), damaged: true } }));
    const note = find('dashboard-damaged')!;
    expect(note.textContent).toContain(en('Plik pulpitu był uszkodzony. Kopia jest obok, zaczynamy od pustego pulpitu.'));
    await click(note.querySelector('button'));
    expect(find('dashboard-damaged')).toBeNull();
  });
  it('has no accessibility violations', async () => {
    mounted = await mount(h(view.DashboardBody, { dashboard: rich() }));
    expect(await axeViolations(mounted.container)).toEqual([]);
  });
  it('offers only what the user may do in the card menu', async () => {
    const dashboard = rich();
    userChange.mockResolvedValue({ ok: true, dashboard });
    mounted = await mount(react.createElement(react.Fragment, null, h(view.DashboardBody, { dashboard }), h(menus.ContextMenuHost, {})));
    await click(find('dashboard-card-open-prs')!.querySelector('[aria-haspopup="menu"]'));
    expect(find('dashboard-card-earlier')!.getAttribute('aria-disabled')).toBe('true');
    await click(find('dashboard-card-later'));
    expect(userChange).toHaveBeenLastCalledWith({ kind: 'move', id: 'open-prs', position: 1 });
  });
  it('refreshes, pauses and resumes a card, and shows its consent', async () => {
    const dashboard = rich();
    const card = (id: string, more: Partial<Card>): Card => ({ ...dashboard.cards[0], refreshPaused: undefined, id, ...more });
    const cards = [card('on', {}), card('paused', { refreshPaused: true }), card('plain', { refresh: undefined, lastRefresh: undefined }), card('waits', { lastRefresh: { at: 1, ok: false, kind: 'consent' } })];
    userChange.mockResolvedValue({ ok: true, dashboard });
    refreshNow.mockResolvedValue({ ok: false });
    mounted = await mount(react.createElement(react.Fragment, null, h(view.DashboardBody, { dashboard: { ...dashboard, cards } }), h(menus.ContextMenuHost, {})));
    const open = (id: string) => click(find(`dashboard-card-${id}`)!.querySelector('[aria-haspopup="menu"]'));

    await open('on');
    expect(find('dashboard-card-pause')!.textContent).toBe(en('Wstrzymaj odświeżanie'));
    await click(find('dashboard-card-refresh'));
    expect(refreshNow).toHaveBeenLastCalledWith('on');
    await open('on');
    await click(find('dashboard-card-pause'));
    expect(userChange).toHaveBeenLastCalledWith({ kind: 'pauseRefresh', id: 'on', paused: true });

    await open('paused');
    expect(find('dashboard-card-refresh')!.getAttribute('aria-disabled')).toBe('true');
    await click(find('dashboard-card-pause'));
    expect(userChange).toHaveBeenLastCalledWith({ kind: 'pauseRefresh', id: 'paused', paused: false });

    await open('plain');
    expect(find('dashboard-card-refresh')).toBeNull();
    expect(find('dashboard-card-pause')).toBeNull();

    refreshNow.mockRejectedValue(new Error('gone'));
    await click(find('dashboard-show-consent'));
    expect(refreshNow).toHaveBeenLastCalledWith('waits');
    expect(ui.toastRows().map((row: { text: string }) => row.text)).toEqual([en('Nie udało się zmienić pulpitu.')]);
  });
  it.each(['the pause', 'the one the scripts had in earlier builds'])('refreshes a card and shows its consent also during %s', async (which) => {
    const { useStore } = await import(/* @vite-ignore */ base + 'store') as any;
    const pauseAll = (paused = false) => useStore.setState((st: any) => ({
      s: which === 'the pause' ? { ...st.s, automation: { ...st.s.automation, paused } } : { ...st.s, settings: { ...st.s.settings, dashboardScriptsPaused: paused || undefined } },
    }));
    const dashboard = rich();
    const card = { ...dashboard.cards[0], refreshPaused: undefined, id: 'waits', lastRefresh: { at: 1, ok: false, kind: 'consent' } } as Card;
    pauseAll(true);
    try {
      mounted = await mount(react.createElement(react.Fragment, null, h(view.DashboardBody, { dashboard: { ...dashboard, cards: [card] } }), h(menus.ContextMenuHost, {})));
      expect(find('dashboard-show-consent')).not.toBeNull();
      await click(find('dashboard-card-waits')!.querySelector('[aria-haspopup="menu"]'));
      expect(find('dashboard-card-refresh')!.getAttribute('aria-disabled')).not.toBe('true');
      expect(find('dashboard-card-pause')!.textContent).toBe(en('Wstrzymaj odświeżanie'));
      await mounted.unmount();
      // What refreshes by itself stands still.
      const went = { ...card, lastRefresh: { at: 1, ok: true } };
      mounted = await mount(h(view.DashboardBody, { dashboard: { ...dashboard, cards: [went] } }));
      expect(find('dashboard-card-waits')!.textContent).toContain(en('Odświeżanie wstrzymane'));
      await mounted.unmount();
      mounted = await mount(h(view.DashboardBody, { dashboard: { ...dashboard, cards: [{ ...card, refreshPaused: true }] } }));
      expect(find('dashboard-show-consent')).toBeNull();
    } finally {
      await act(async () => { pauseAll(); });
    }
  });
});

describe('resizing and moving a card by hand', () => {
  const card = (id: string, body: Card['body'], more: Partial<Card> = {}): Card => ({ ...rich().cards[0], refresh: undefined, id, title: id, size: 'small', body, ...more });
  const text = { kind: 'text', markdown: 'x' } as const;
  const chart = { kind: 'chart', source: 'type: line\nday,n\nmon,1\ntue,2' } as const;
  const placed = (cards: Card[]): Dashboard => ({ ...emptyDashboard(), revision: 1, cards: cards.map((c, position) => ({ ...c, position })) });
  const slot = (id: string) => document.querySelector<HTMLElement>(`[data-card="${id}"]`)!;
  const grip = (id: string) => find(`dashboard-grip-${id}`)!;
  const spanOf = (id: string) => [Number(slot(id).dataset.cols), Number(slot(id).style.gridRow.replace('span ', ''))];
  const order = () => [...document.querySelectorAll<HTMLElement>('[data-card]')].sort((a, b) => Number(a.style.order) - Number(b.style.order)).map((el) => el.dataset.card);
  const wait = (ms: number) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
  const pointer = (el: Element | Window, type: string, x: number, y: number, buttons = 1) => act(async () => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, buttons });
    Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true } });
    el.dispatchEvent(event);
  });
  /** One frame takes the place, the next one sees what is under the pointer then. An act of its own for each: only its end draws. */
  const move = async (x: number, y: number, frames = 4) => {
    await pointer(window, 'pointermove', x, y);
    for (let i = 0; i < frames; i++) await act(async () => { await new Promise((done) => requestAnimationFrame(done)); });
  };

  // jsdom has no layout: a page of 4 x 250 px (the steps are 266 and 152 px), where the cards stand in rows by their order.
  let columns = 4;
  const layout = () => {
    const at = new Map<Element, { left: number; top: number; width: number; height: number }>();
    let [col, row, tallest] = [0, 0, 0];
    const slots = [...document.querySelectorAll<HTMLElement>('[data-card]')].sort((a, b) => Number(a.style.order) - Number(b.style.order));
    for (const el of slots) {
      const [cols, rows] = spanOf(el.dataset.card!);
      const wide = Math.min(cols, columns);
      if (col + wide > columns) { col = 0; row += tallest; tallest = 0; }
      at.set(el, { left: col * 266, top: row * 152, width: wide * 266 - 16, height: rows * 152 - 16 });
      col += wide;
      tallest = Math.max(tallest, rows);
    }
    return at;
  };
  const restore: (() => void)[] = [];
  beforeEach(() => {
    columns = 4;
    const keys = { offsetLeft: 'left', offsetTop: 'top', offsetWidth: 'width', offsetHeight: 'height' } as const;
    for (const [name, key] of Object.entries(keys)) {
      const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)!;
      Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get(this: HTMLElement) { return layout().get(this)?.[key] ?? 0; } });
      restore.push(() => Object.defineProperty(HTMLElement.prototype, name, own));
    }
    const rect = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const box = layout().get(this);
      return box ? new DOMRect(box.left, box.top, box.width, box.height) : rect.call(this);
    };
    restore.push(() => { Element.prototype.getBoundingClientRect = rect; });
    const width = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth')!;
    Object.defineProperty(Element.prototype, 'clientWidth', { configurable: true, get(this: Element) { return this.matches('.dash-grid') ? columns * 266 - 16 : 0; } });
    restore.push(() => Object.defineProperty(Element.prototype, 'clientWidth', width));
    const real = window.getComputedStyle;
    window.getComputedStyle = ((el: Element, pseudo?: string) => (el.matches('.dash-grid')
      ? { gridTemplateColumns: Array(columns).fill('250px').join(' ') } : real.call(window, el, pseudo))) as typeof window.getComputedStyle;
    restore.push(() => { window.getComputedStyle = real; });
  });
  afterEach(() => { for (const undo of restore.splice(0)) undo(); });

  /** The page over a store that takes every change, like the one of the app. */
  const open = async (cards: Card[]) => {
    const { applyChange, userChangeToChange } = await import('../src/shared/dashboard');
    let dashboard = placed(cards);
    get.mockImplementation(async () => dashboard);
    userChange.mockImplementation(async (change) => {
      const result = applyChange(dashboard, userChangeToChange(change), { ownerKind: 'cell', ownerId: '', user: true }, 5);
      if (result.ok) dashboard = result.dashboard;
      return result;
    });
    mounted = await mount(h(view.default, {}));
    await flush();
  };

  it('follows the pointer in pixels, snaps the slot and stores one change after the card has settled', async () => {
    await open([card('a', text), card('b', text)]);
    await pointer(grip('a'), 'pointerdown', 250, 136);
    await move(330, 140);
    // Less than half a column: the card grows, its slot does not.
    expect(slot('a').querySelector<HTMLElement>('.dash-card')!.style.width).toBe('330px');
    expect(spanOf('a')).toEqual([1, 1]);
    await move(780, 280);
    expect(spanOf('a')).toEqual([3, 2]);
    expect(slot('a').dataset.held).toBe('size');
    expect(userChange).not.toHaveBeenCalled();
    await pointer(window, 'pointerup', 780, 280, 0);
    await wait(30);
    expect(userChange.mock.calls).toEqual([[{ kind: 'resize', id: 'a', cols: 3, rows: 2 }]]);
    expect(spanOf('a')).toEqual([3, 2]);
    expect(slot('a').dataset.held).toBeUndefined();
    expect(slot('a').querySelector<HTMLElement>('.dash-card')!.getAttribute('style') ?? '').toBe('');
  });
  it('waits for the glide of the card before it stores, and stores at once when the page closes', async () => {
    const animate = vi.fn();
    (Element.prototype as { animate?: unknown }).animate = animate;
    try {
      await open([card('a', text), card('b', text)]);
      await pointer(grip('a'), 'pointerdown', 250, 136);
      await move(520, 136);
      // The other card glides from where it stood.
      expect(animate.mock.contexts).toEqual([slot('b')]);
      expect(animate.mock.calls[0]).toEqual([[{ transform: 'translate(-266px, 0px)' }, { transform: 'none' }], expect.objectContaining({ duration: 160 })]);
      await pointer(window, 'pointerup', 520, 136, 0);
      expect(userChange).not.toHaveBeenCalled();
      await mounted!.unmount();
      mounted = null;
      expect(userChange.mock.calls).toEqual([[{ kind: 'resize', id: 'a', cols: 2, rows: 1 }]]);
    } finally {
      delete (Element.prototype as { animate?: unknown }).animate;
    }
  });
  it('takes no other place while the cards glide', async () => {
    (Element.prototype as { animate?: unknown }).animate = () => undefined;
    try {
      await open([card('a', text), card('b', text)]);
      await pointer(grip('a'), 'pointerdown', 250, 136);
      await move(520, 136, 1);
      await move(780, 136, 1);
      expect(spanOf('a')).toEqual([2, 1]);
      await wait(200);
      expect(spanOf('a')).toEqual([3, 1]);
    } finally {
      delete (Element.prototype as { animate?: unknown }).animate;
    }
  });
  it('scrolls only for a pointer that goes nearer to the edge than where it was pressed', async () => {
    await open([card('a', text), card('b', text)]);
    const page = document.querySelector<HTMLElement>('.dash-grid')!.parentElement!;
    page.style.overflowY = 'auto';
    Object.defineProperties(page, { scrollHeight: { value: 2000 }, clientHeight: { value: 150 } });
    page.getBoundingClientRect = () => new DOMRect(0, 0, 1048, 150);
    await pointer(grip('a'), 'pointerdown', 250, 136);
    await move(520, 136);
    expect([page.scrollTop, spanOf('a')]).toEqual([0, [2, 1]]);
    await move(520, 148);
    expect(page.scrollTop).toBeGreaterThan(0);
    await pointer(window, 'pointerup', 520, 148, 0);
  });
  it('gives the old size back on Escape', async () => {
    await open([card('a', text), card('b', text)]);
    await pointer(grip('a'), 'pointerdown', 250, 136);
    await move(520, 280);
    expect(spanOf('a')).toEqual([2, 2]);
    await press(document.body, 'Escape');
    expect(spanOf('a')).toEqual([1, 1]);
    await pointer(window, 'pointerup', 520, 280, 0);
    await wait(30);
    expect(userChange).not.toHaveBeenCalled();
  });
  it('resizes with the arrow keys on the grip and says the new size', async () => {
    await open([card('a', text), card('b', text)]);
    await press(grip('a'), 'ArrowRight');
    await press(grip('a'), 'ArrowRight');
    await press(grip('a'), 'ArrowDown');
    await press(grip('a'), 'ArrowUp');
    await press(grip('a'), 'ArrowUp');
    await flush();
    expect(userChange.mock.calls.map(([change]) => change)).toEqual([[2, 1], [3, 1], [3, 2], [3, 1]].map(([cols, rows]) => ({ kind: 'resize', id: 'a', cols, rows })));
    expect(spanOf('a')).toEqual([3, 1]);
    expect(find('dashboard-status')!.textContent).toBe(en('Rozmiar karty: {cols} na {rows}', { cols: '3', rows: '1' }));
  });
  it('makes no card too small for what it shows', async () => {
    const numbers = (n: number) => ({ kind: 'numbers' as const, items: Array.from({ length: n }, (_, i) => ({ label: `${i}`, value: i })) });
    const { fitSpan } = await import(/* @vite-ignore */ base + 'dashboard/cardGrid') as any;
    const one = { cols: 1, rows: 1 };
    const least = (body: object, now: object) => Object.values(fitSpan(body, one, now));
    const wide = { cols: 2, rows: 1 };
    expect([text, { kind: 'stat', value: 1 }, numbers(2), { ...chart, source: 'type: donut\na,b\nx,1' }].map((body) => least(body, wide))).toEqual([[1, 1], [1, 1], [1, 1], [1, 1]]);
    expect([numbers(3), chart].map((body) => [least(body, wide), least(body, { cols: 1, rows: 2 })])).toEqual([[[2, 1], [1, 2]], [[2, 1], [1, 2]]]);
    expect(least({ kind: 'table', columns: ['a'], rows: [] }, { cols: 2, rows: 3 })).toEqual([1, 2]);
    // One an agent made smaller can still be made larger, one step at a time.
    expect(Object.values(fitSpan({ kind: 'table', columns: ['a'], rows: [] }, { cols: 2, rows: 1 }, one))).toEqual([2, 1]);
    await open([card('a', chart, { size: 'wide' })]);
    await press(grip('a'), 'ArrowLeft');
    expect(userChange).not.toHaveBeenCalled();
  });
  it('moves a card dragged by its head to the place of the one under the pointer', async () => {
    await open([card('a', text), card('b', text), card('c', text), card('d', text)]);
    const head = (id: string) => slot(id).querySelector('.dash-card-title')!;
    await pointer(head('a'), 'pointerdown', 20, 20);
    await move(600, 20);
    // Shown at once by the CSS order; the nodes stay where they are, or the pointer would be lost.
    expect(order()).toEqual(['b', 'c', 'a', 'd']);
    expect([...document.querySelectorAll<HTMLElement>('[data-card]')].map((el) => el.dataset.card)).toEqual(['a', 'b', 'c', 'd']);
    // Past the last card.
    await move(600, 400);
    expect(order()).toEqual(['b', 'c', 'd', 'a']);
    await move(20, 20);
    expect(order()).toEqual(['a', 'b', 'c', 'd']);
    await move(300, 20);
    await pointer(window, 'pointerup', 300, 20, 0);
    await act(async () => { await vi.waitFor(() => expect(userChange.mock.calls).toEqual([[{ kind: 'move', id: 'a', position: 1 }]])); });
    expect(order()).toEqual(['b', 'a', 'c', 'd']);
  });
  it('does not take a press on the menu button or a small shake for a drag', async () => {
    await open([card('a', text), card('b', text)]);
    await pointer(slot('a').querySelector('[aria-haspopup="menu"]')!, 'pointerdown', 240, 20);
    await move(520, 20);
    await pointer(window, 'pointerup', 520, 20, 0);
    await pointer(grip('a'), 'pointerdown', 250, 136);
    await move(252, 137);
    await pointer(window, 'pointerup', 252, 137, 0);
    await wait(30);
    expect(slot('a').dataset.held).toBeUndefined();
    expect(userChange).not.toHaveBeenCalled();
  });
  it('keeps the columns a narrow page cannot show', async () => {
    columns = 2;
    await open([card('a', text, { size: 'full' }), card('b', text)]);
    await press(grip('a'), 'ArrowDown');
    expect(userChange).toHaveBeenLastCalledWith({ kind: 'resize', id: 'a', cols: 4, rows: 3 });
    await press(grip('a'), 'ArrowLeft');
    expect(userChange).toHaveBeenLastCalledWith({ kind: 'resize', id: 'a', cols: 1, rows: 3 });
  });
  it('goes back to the stored size when the change is refused', async () => {
    await open([card('a', text), card('b', text)]);
    userChange.mockResolvedValue({ ok: false, refusal: { code: 'readOnly', detail: 'x' } });
    await press(grip('a'), 'ArrowRight');
    await flush();
    expect(spanOf('a')).toEqual([1, 1]);
    expect(ui.toastRows()).toHaveLength(1);
  });
});

describe('owners', () => {
  const state = {
    projects: [{ id: 'p', tabs: [{ id: 't', cells: [{ id: 'c1', profileId: 'codex', name: 'Builder' }] }] }],
    profiles: [{ id: 'claude', name: 'Claude', cli: 'claude' }, { id: 'codex', name: 'Codex', cli: 'codex' }],
    settings: { shell: 'powershell' },
  };
  const thread = { id: 't1', title: 'Weekly report', agentRef: 'unimux:reporter', provider: 'gemini', updatedAt: 1 };
  const ownerOf = (ownerKind: string, ownerId: string) => owners.cardOwner({ ownerKind, ownerId }, state, {}, [thread], (key: string) => en(key), (ref: string) => `name of ${ref}`);

  it('names cells, conversations and agents, and says when they are gone', () => {
    expect(ownerOf('cell', 'c1')).toEqual({ label: 'Builder', provider: 'codex' });
    expect(ownerOf('cell', 'gone')).toEqual({ label: en('Zamknięta komórka'), provider: null });
    expect(ownerOf('thread', 't1')).toEqual({ label: 'Weekly report', provider: 'gemini' });
    expect(ownerOf('thread', 'gone')).toEqual({ label: en('Nieznana rozmowa'), provider: null });
    expect(ownerOf('agent', 'unimux:reporter')).toEqual({ label: 'name of unimux:reporter', provider: 'gemini' });
    expect(ownerOf('agent', 'project:p:docs')).toEqual({ label: 'name of project:p:docs', provider: null });
    expect(ownerOf('agent', 'builtin:claude')).toEqual({ label: 'Claude Code', provider: 'claude' });
  });
  it('names a conversation by what it is about, not by the words unimux sent its agent', () => {
    const of = (titleSource: string) => owners.cardOwner({ ownerKind: 'thread', ownerId: 't1' }, state, {}, [{ ...thread, title: 'unimux: wait "CI"...', titleSource }], (key: string) => en(key), String).label;
    expect([of('auto'), of('user')]).toEqual(['CI', 'unimux: wait "CI"...']);
  });
  it('calls a routine by its name, whichever of its threads added the card', () => {
    const run = (id: string, routineId: string, updatedAt: number, provider: string) =>
      ({ id, title: `Report ${id}`, agentRef: 'builtin:claude', provider, updatedAt, automation: { kind: 'routine', routineId, runId: id } });
    const threads = [run('mon', 'r', 1, 'claude'), run('tue', 'r', 2, 'codex'), run('wed', 'q', 3, 'gemini')];
    const nameOf = (routineId: string, routines: object[]) =>
      owners.cardOwner({ ownerKind: 'thread', ownerId: `routine:${routineId}` }, state, {}, threads, (key: string) => en(key), (ref: string) => ref, routines);
    expect(nameOf('r', [{ id: 'q', name: 'Other' }, { id: 'r', name: 'Daily report' }])).toEqual({ label: 'Daily report', provider: 'codex' });
    expect(nameOf('r', [])).toEqual({ label: 'Report tue', provider: 'codex' });
    expect(nameOf('gone', [])).toEqual({ label: en('Usunięta automatyzacja'), provider: null });
    // In cells it has no threads: the profile tells the provider.
    const inCells = { id: 'cells', name: 'Daily report', target: { kind: 'cell', projectId: 'p', profileId: 'codex', cellMode: 'new' } };
    expect(nameOf('cells', [inCells])).toEqual({ label: 'Daily report', provider: 'codex' });
  });
  it('reads the routines only while one of them owns a card, and again when they change', async () => {
    const list = vi.fn(async () => [{ id: 'r', name: list.mock.calls.length > 1 ? 'Renamed' : 'Daily report' }]);
    let changed = () => {};
    const [before, on] = [mc.routines, mc.on as (channel: string, cb: () => void) => () => void];
    mc.routines = { list };
    mc.on = (channel: string, cb: () => void) => { if (channel === 'routines:changed') changed = cb; return on(channel, cb); };
    const Probe = ({ ownerId }: { ownerId: string }) =>
      react.createElement('output', null, owners.useOwnerRoutines([{ ownerKind: 'thread', ownerId }]).map((r: { name: string }) => r.name).join());
    mounted = await mount(h(Probe, { ownerId: 't1' }));
    expect(list).not.toHaveBeenCalled();
    await mounted.rerender(h(Probe, { ownerId: 'routine:r' }));
    expect(mounted.container.textContent).toBe('Daily report');
    await act(async () => { changed(); });
    expect(mounted.container.textContent).toBe('Renamed');
    Object.assign(mc, { routines: before, on });
  });
});

describe('the project of a card', () => {
  const projects = [{ id: 'p', name: 'Shop' }, { id: 'q', name: 'Blog' }, { id: 'z', name: 'Empty' }];
  const cardOf = (id: string, projectId?: string) => ({ ...rich().cards[0], id, projectId, refresh: undefined }) as Card;
  const pageOf = (id: string, projectId: string, main = false): Page =>
    ({ id, ownerKind: 'cell', ownerId: 'gone', title: id, kind: 'markdown', content: 'x', projectId, main, rev: 1, updatedAt: 1 });
  const shown = async (cards: Card[], pages: Page[] = []) => {
    const { useStore } = await import(/* @vite-ignore */ base + 'store');
    const before = useStore.getState().s;
    await act(async () => { useStore.setState({ s: { ...before, projects: projects.map((p) => ({ ...p, path: '/', tabs: [] })) } }); });
    mounted = await mount(h(view.DashboardBody, { dashboard: { ...emptyDashboard(), cards, pages } }));
    const names = [...mounted.container.querySelectorAll('.dash-slot, .dash-page-meta')].map((slot) => slot.querySelector('.dash-project')?.textContent ?? null);
    await act(async () => { useStore.setState({ s: before }); });
    return names;
  };
  it('is named while cards of more than one project are there', async () => {
    expect(await shown([cardOf('a', 'p'), cardOf('b', 'q'), cardOf('c'), cardOf('d', 'removed')])).toEqual(['Shop', 'Blog', null, null]);
  });
  it('is not named when there is only one', async () => {
    expect(await shown([cardOf('a', 'p'), cardOf('b', 'p'), cardOf('c')])).toEqual([null, null, null]);
  });
  it('is named in the head of a page too', async () => {
    // The main page opens first.
    expect(await shown([], [pageOf('a', 'p'), pageOf('b', 'q', true)])).toEqual(['Blog']);
    await mounted!.unmount();
    expect(await shown([], [pageOf('a', 'q'), pageOf('b', 'q', true)])).toEqual([null]);
  });
  it('gives way before the owner of a page, whose whole name is in a tooltip', () => {
    const m = new DOMParser().parseFromString(html(h(view.PageView, { page: pageOf('a', 'p'), projectName: 'Shop' })), 'text/html');
    expect(m.querySelector<HTMLElement>('.dash-page-meta > .dash-owner')!.title).toBe(en('Dodane przez {owner}', { owner: en('Zamknięta komórka') }));
    const css = readFileSync('src/renderer/src/dashboard/dashboard.css', 'utf8');
    const shrink = (name: string) => Number(new RegExp(`\\.dash-page-meta > \\${name} \\{ flex-shrink: (\\d+)`).exec(css)![1]);
    expect(shrink('.dash-project')).toBeGreaterThan(20 * shrink('.dash-owner'));
    // So does the time, which is shorter on a narrow page.
    expect(shrink('.dash-updated')).toBeGreaterThan(20 * shrink('.dash-owner'));
    expect([...m.querySelectorAll('.dash-page-meta .dash-updated > span')].map((e) => e.className)).toEqual(['dash-time-long', 'dash-time-short']);
    expect(css).toMatch(/@container \(max-width: 420px\) \{\n {2}\.dash-page-meta \.dash-time-long \{ display: none; \}/);
    expect(css).toMatch(/\n\.dash-html-bar > \.ui-button \{ flex: none; \}/);
  });
});

describe('dashboardStore', () => {
  const Probe = () => react.createElement('output', null, String(store.useDashboard()?.revision ?? 'none'));
  const shown = () => mounted!.container.textContent;
  const at = (revision: number): Dashboard => ({ ...emptyDashboard(), revision });

  it('reads on the first subscriber, follows newer revisions and lets the event go with the last one', async () => {
    get.mockResolvedValue(at(1));
    mounted = await mount(h(Probe, {}));
    expect(listeners.size).toBe(1);
    expect(shown()).toBe('1');
    get.mockResolvedValue(at(3));
    await act(async () => { for (const cb of listeners) cb(1); });
    expect(get).toHaveBeenCalledTimes(1);
    await act(async () => { for (const cb of listeners) cb(3); });
    expect(shown()).toBe('3');
    await mounted.unmount();
    mounted = null;
    expect(listeners.size).toBe(0);
    // What changed while nobody listened is unknown: the next opening starts from a new read.
    get.mockImplementation(() => new Promise(() => undefined));
    mounted = await mount(h(Probe, {}));
    expect(shown()).toBe('none');
  });
  it('reads again when a change comes during a read, and never goes back', async () => {
    const answers: ((d: Dashboard) => void)[] = [];
    get.mockImplementation(() => new Promise((done) => { answers.push(done); }));
    mounted = await mount(h(Probe, {}));
    await act(async () => { for (const cb of listeners) cb(5); });
    await act(async () => { answers[0](at(4)); });
    expect(answers).toHaveLength(2);
    userChange.mockResolvedValue({ ok: true, dashboard: at(7) });
    await act(async () => { await store.userChange({ kind: 'remove', id: 'a' }); });
    await act(async () => { answers[1](at(5)); });
    expect(shown()).toBe('7');
  });
  it('tells the user why a change was refused, in their language', async () => {
    userChange.mockResolvedValue({ ok: false, refusal: { code: 'unknownCard', detail: 'card a not found' } });
    await store.userChange({ kind: 'remove', id: 'a' });
    userChange.mockRejectedValue(new Error('gone'));
    await store.userChange({ kind: 'remove', id: 'a' });
    expect(ui.toastRows().map((row: { text: string }) => row.text)).toEqual([en('Tej karty już nie ma na pulpicie.'), en('Nie udało się zmienić pulpitu.')]);
    const codes = ['limit', 'unknownCard', 'size', 'chart', 'content', 'refresh', 'notOwner', 'readOnly'];
    const texts = codes.map((code) => view.refusalText({ code, detail: 'english only' }));
    expect(new Set(texts).size).toBe(codes.length);
    expect(texts[0]).toBe(en('Pulpit ma już 60 kart.'));
  });
});

describe('DashboardView', () => {
  it('offers another try when the dashboard cannot be read', async () => {
    get.mockRejectedValue(new Error('no'));
    mounted = await mount(h(view.default, {}));
    await flush();
    expect(find('dashboard-view')).not.toBeNull();
    get.mockResolvedValue(rich());
    await click([...find('dashboard-view')!.querySelectorAll('button')].find((button) => button.textContent === en('Spróbuj ponownie'))!);
    await flush();
    expect(document.querySelectorAll('[data-testid^="dashboard-card-"]')).toHaveLength(12);
  });
});
