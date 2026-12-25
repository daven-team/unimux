// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount } from './helpers/dom';

let ui: any; let h: any;
beforeAll(async () => {
  vi.stubGlobal('mc', { platform: 'win32' });
  const base = '../src/renderer/src/ui/';
  ui = Object.assign({}, ...await Promise.all(['index', 'WorkHead', 'Problem'].map((file) => import(/* @vite-ignore */ `${base}${file}`))));
  h = (await import('react')).createElement;
});

describe('Icon', () => {
  it('draws the named icon at the size with stroke 1.5, hidden unless titled', async () => {
    const { container } = await mount(h(ui.Icon, { name: 'check', size: 14 }));
    const svg = container.querySelector('svg')!;
    expect([svg.getAttribute('width'), svg.getAttribute('stroke-width'), svg.getAttribute('aria-hidden')]).toEqual(['14', '1.5', 'true']);
    const titled = (await mount(h(ui.Icon, { name: 'check', title: 'OK' }))).container.querySelector('svg')!;
    expect([titled.getAttribute('role'), titled.querySelector('title')?.textContent]).toEqual(['img', 'OK']);
  });
  it('IconButton turns the arrow of a refresh button while it spins', async () => {
    const icon = async (spinning?: boolean) => {
      const { container } = await mount(h(ui.IconButton, { icon: 'refresh', label: 'Odśwież', spinning }));
      return container.querySelector<HTMLElement>('button > [data-testid="refresh-icon"]')?.dataset.state ?? !!container.querySelector('button > svg, button > span > svg');
    };
    expect([await icon(true), await icon(false), await icon()]).toEqual(['spinning', true, true]);
  });
  it('no legacy icon module is left', () => {
    const root = join(__dirname, '../src/renderer/src');
    const files = (readdirSync(root, { recursive: true }) as string[]).map((f) => f.replace(/\\/g, '/'));
    expect(files.filter((f) => /(^|\/)(icons|menuIcons|notesIcons|detachIcons|sshIcons|legacyNames)\.tsx?$/.test(f))).toEqual([]);
  });
});

describe('Button and IconButton', () => {
  it('renders variant, size, loading and test id', async () => {
    const onClick = vi.fn();
    const { container } = await mount(h(ui.Button, { variant: 'primary', size: 'lg', loading: true, testId: 'save', onClick }, 'Zapisz'));
    const b = container.querySelector('button')!;
    expect(b.className).toContain('ui-button--primary');
    expect(b.className).toContain('ui-button--lg');
    expect([b.getAttribute('type'), b.getAttribute('aria-busy'), b.getAttribute('data-testid'), b.disabled]).toEqual(['button', 'true', 'save', true]);
    b.click();
    expect(onClick).not.toHaveBeenCalled();
  });
  it('names an icon button by its label and reports pressed', async () => {
    const { container } = await mount(h(ui.IconButton, { icon: 'close', label: 'Zamknij', pressed: true }));
    const b = container.querySelector('button')!;
    expect([b.getAttribute('aria-label'), b.getAttribute('title'), b.getAttribute('aria-pressed')]).toEqual(['Zamknij', 'Zamknij', 'true']);
    expect(await axeViolations(container)).toEqual([]);
  });
  it('puts string tooltips on the title and rich ones on a registered id', async () => {
    const plain = await mount(h(ui.Tooltip, { content: 'Hej' }, h('span', null, 'x')));
    expect(plain.container.querySelector('span')!.getAttribute('title')).toBe('Hej');
    const rich = await mount(h(ui.Tooltip, { content: h('b', null, 'B') }, h('span', null, 'x')));
    expect(rich.container.querySelector('span')!.getAttribute('data-ui-tooltip')).toMatch(/\S/);
  });
});

describe('the rows around the work', () => {
  const at = (container: HTMLElement, selector: string) => [...container.querySelectorAll<HTMLElement>(selector)];
  /** jsdom has no layout: every element is as wide as its text would be against 40 px. */
  const isCut = (cut: boolean) => vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(cut ? 400 : 40);
  const enter = async (el: Element) => { await act(async () => { el.dispatchEvent(new MouseEvent('pointerover', { bubbles: true, relatedTarget: document.body })); }); };

  it('WorkHead says where I am, leads back, and has "..." only with items', async () => {
    const back = vi.fn(); const run = vi.fn(); const refresh = vi.fn();
    const head = (more: unknown[]) => h('div', null, h(ui.WorkHead, { mark: { dot: 'red' }, path: [{ label: 'atlas', onClick: back }, 'products'], state: 'Tylko odczyt', action: { label: 'Uruchom', icon: 'play', primary: true, onClick: run }, more }), h(ui.ContextMenuHost));
    const { container, rerender, unmount } = await mount(head([]));
    expect(container.querySelector('h2')!.textContent).toBe('atlasproducts');
    expect(at(container, 'button').map((b) => b.textContent)).toEqual(['atlas', 'Uruchom']);
    for (const b of at(container, 'button')) b.click();
    expect([back.mock.calls.length, run.mock.calls.length]).toEqual([1, 1]);
    expect(await axeViolations(container)).toEqual([]);
    await rerender(head([{ id: 'refresh', label: 'Odśwież', onSelect: refresh }]));
    const more = container.querySelector<HTMLElement>('button[aria-haspopup="menu"]')!;
    expect([more.getAttribute('aria-label'), more.getAttribute('aria-expanded')]).toEqual(['Więcej', 'false']);
    await act(async () => { more.click(); });
    expect(more.getAttribute('aria-expanded')).toBe('true');
    // The second press: the menu closes at the press and the click after it does not open it again.
    await act(async () => { more.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
    await act(async () => { more.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
    await act(async () => { more.click(); });
    expect(document.querySelector('[role="menu"]')).toBeNull();
    await act(async () => { more.click(); });
    await act(async () => { document.querySelector<HTMLElement>('[role="menuitem"]')!.click(); });
    expect(refresh).toHaveBeenCalledTimes(1);
    await unmount();
  });
  it('a cut text has the whole of it as its tooltip, one that fits has none', async () => {
    const name = 'rechnungspositionen_archiv_2026';
    const { container } = await mount(h(ui.WorkHead, { path: [name] }));
    const text = container.querySelector('h2 .ui-clip')!;
    const spy = isCut(true);
    await enter(text);
    expect(text.getAttribute('title')).toBe(name);
    spy.mockRestore();
    const wide = isCut(false);
    Object.defineProperty(text, 'clientWidth', { value: 40 });
    await enter(text);
    expect(text.getAttribute('title')).toBe('');
    wide.mockRestore();
  });
  it('an action keeps its name where only its icon is left', async () => {
    const { container } = await mount(h(ui.WorkHead, { path: ['products'], action: { label: 'Wiersz', icon: 'plus', onClick: () => undefined } }));
    const button = container.querySelector('button')!;
    expect(button.getAttribute('aria-label')).toBe('Wiersz');
    // offsetWidth is 0 in jsdom, as with the label out of sight.
    await enter(button);
    expect(button.title).toBe('Wiersz');
  });
  it('Problem: one sentence, one button that is not filled, the raw words only when asked for', async () => {
    const again = vi.fn(); const copy = vi.fn();
    const { container } = await mount(h(ui.Problem, { action: { label: 'Spróbuj ponownie', onClick: again }, raw: 'ECONNREFUSED', onCopyDiagnostics: copy }, 'Codex nie odpowiedział.'));
    expect(container.querySelector('[role="alert"]')!.textContent).not.toContain('ECONNREFUSED');
    expect(container.querySelector('.ui-button--primary')).toBeNull();
    const [action, details] = at(container, 'button');
    action.click();
    expect([again.mock.calls.length, details.textContent, details.getAttribute('aria-expanded')]).toEqual([1, 'Szczegóły', 'false']);
    await act(async () => { details.click(); });
    expect([details.getAttribute('aria-expanded'), container.querySelector('pre')!.textContent]).toEqual(['true', 'ECONNREFUSED']);
    at(container, 'button').find((b) => b.textContent === 'Kopiuj diagnostykę')!.click();
    expect(copy).toHaveBeenCalledTimes(1);
    expect(await axeViolations(container)).toEqual([]);
    const bare = await mount(h(ui.Problem, { raw: '  ', announce: false }, 'Nie wyszło.'));
    expect([bare.container.querySelector('button'), bare.container.querySelector('[role="alert"]')]).toEqual([null, null]);
  });
});

describe('pages', () => {
  let page: any; let art: any;
  beforeAll(async () => {
    const base = '../src/renderer/src/ui/';
    [page, art] = await Promise.all([import(/* @vite-ignore */ `${base}PageFrame`), import(/* @vite-ignore */ `${base}PageArt`)]);
  });
  const primary = { label: 'Dodaj', onClick: () => undefined };
  const show = async (props: object) => {
    const { container } = await mount(h(page.PageFrame, { title: 'Pulpit', primary, ...props }, h('p', null, 'treść')));
    const filled = [...container.querySelectorAll<HTMLElement>('.ui-button--primary')].map((b) => b.textContent);
    return { container, filled, state: container.querySelector('section')!.dataset.pageState, axe: await axeViolations(container) };
  };

  it('has one filled button in every state, and shows its content only when it is there', async () => {
    const onOpen = vi.fn();
    const ready = await show({ tabs: { value: 'a', onChange: () => undefined, ariaLabel: 'Strony', tabs: [{ id: 'a', label: 'Karty' }] } });
    expect([ready.state, ready.filled, ready.container.querySelector('p')!.textContent, ready.axe]).toEqual(['ready', ['Dodaj'], 'treść', []]);
    expect(ready.container.querySelector('[role="tablist"]')).toBeNull();
    const empty = await show({ controls: h('i'), state: { kind: 'empty', title: 'Nic tu nie ma', action: { label: 'Nowa umiejętność', onClick: onOpen }, art: h(art.PageArt, { name: 'skills' }) } });
    expect([empty.filled, empty.container.querySelector('i'), empty.container.textContent!.includes('treść'), empty.axe]).toEqual([['Nowa umiejętność'], null, false, []]);
    const noProject = await show({ state: { kind: 'noProject', title: 'Wybierz folder', action: { label: 'Otwórz folder', onClick: onOpen } } });
    noProject.container.querySelector('button')!.click();
    expect([noProject.state, noProject.filled, onOpen.mock.calls.length]).toEqual(['noProject', ['Otwórz folder'], 1]);
    const signedOut = await show({ state: { kind: 'signedOut', title: 'Zaloguj się', action: { label: 'Połącz', onClick: onOpen } } });
    expect([signedOut.state, signedOut.filled]).toEqual(['signedOut', ['Połącz']]);
    const loading = await show({ state: { kind: 'loading' } });
    expect([loading.filled, loading.container.querySelectorAll('[aria-busy="true"]').length, loading.axe]).toEqual([['Dodaj'], 3, []]);
    const onRetry = vi.fn();
    const error = await show({ state: { kind: 'error', onRetry } });
    [...error.container.querySelectorAll('button')].find((b) => b.textContent === 'Spróbuj ponownie')!.click();
    expect([error.filled, onRetry.mock.calls.length, error.axe]).toEqual([[], 1, []]);
  });
  it('read only says so and has no button that would fail', async () => {
    const ready = await show({ readOnly: 'Zapisała to nowsza wersja.' });
    expect([ready.filled, ready.container.textContent!.includes('Zapisała to nowsza wersja.'), ready.container.textContent!.includes('treść')]).toEqual([[], true, true]);
    const empty = await show({ readOnly: 'Zapisała to nowsza wersja.', state: { kind: 'empty', title: 'Nic', action: primary, content: h('button', null, 'przykład') } });
    expect(empty.container.querySelector('button')).toBeNull();
  });
  it('the drawings are small, for the eye only, and colour themselves from tokens', async () => {
    for (const name of ['dashboard', 'skills', 'usage']) {
      const { container } = await mount(h(art.PageArt, { name }));
      const svg = container.querySelector('svg')!;
      expect(svg.getAttribute('aria-hidden')).toBe('true');
      expect(svg.outerHTML.length, name).toBeLessThan(2048);
      expect(svg.outerHTML).not.toMatch(/#[0-9a-f]{3}|rgb|fill=|stroke=/i);
    }
    const css = readFileSync(join(__dirname, '../src/renderer/src/ui/PageArt.css'), 'utf8');
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{ \.ui-page-art \{ animation: none/);
    expect(css).not.toContain('infinite');
  });
});

describe('primitive CSS', () => {
  it('every focusable primitive keeps an outline on focus-visible', () => {
    const dir = join(__dirname, '../src/renderer/src/ui');
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.css'))) {
      const css = readFileSync(join(dir, f), 'utf8');
      for (const m of css.matchAll(/([^{}]*:focus-visible[^{]*)\{([^}]*)\}/g)) expect(m[2], `${f} ${m[1].trim()}`).toMatch(/outline\s*:\s*1px solid var\(--accent\)/);
    }
  });
  it('no renderer layer sits above the tooltip (--z-tooltip: 500) except the native caption strip', () => {
    const root = join(__dirname, '../src/renderer/src');
    const files = (readdirSync(root, { recursive: true }) as string[]).map((f) => f.replace(/\\/g, '/')).filter((f) => /\.(css|tsx?)$/.test(f));
    const above = files.flatMap((f) => readFileSync(join(root, f), 'utf8').split('\n')
      .filter((line) => [...line.matchAll(/(?:z-index|zIndex)\s*:\s*['"]?(\d+)/g)].some((m) => Number(m[1]) > 500))
      .filter((line) => !(f === 'styles.css' && /^\.mc-caption(-tip)? \{/.test(line)))
      .map((line) => `${f}: ${line.trim()}`));
    expect(above).toEqual([]);
  });
});
