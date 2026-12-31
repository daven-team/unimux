// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, useState } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount } from './helpers/dom';
import { loadInOrder } from './helpers/load';

let ui: any; let h: any;
beforeAll(async () => {
  vi.stubGlobal('mc', { platform: 'win32' });
  const base = '../src/renderer/src/ui/';
  ui = Object.assign({}, ...await loadInOrder((file) => import(/* @vite-ignore */ `${base}${file}`), ['index', 'WorkHead', 'Problem', 'PictureChoice']));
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
  /** jsdom has no layout: every box is 69.97 px wide, and every text as wide as given. */
  const textIs = (width: number) => {
    const spies = [vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ width: 69.97 } as DOMRect), vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue({ width } as DOMRect)];
    return () => { for (const spy of spies) spy.mockRestore(); };
  };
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
    await act(async () => { more.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); });
    expect(document.querySelector('[role="menu"]')).toBeNull();
    await act(async () => { more.click(); });
    await act(async () => { document.querySelector<HTMLElement>('[role="menuitem"]')!.click(); });
    expect(refresh).toHaveBeenCalledTimes(1);
    await unmount();
  });
  it('WorkHead shows a filter that is set, and opens and closes one that is not with a button', async () => {
    const head = (isSet: boolean) => h(ui.WorkHead, { path: ['products'], filter: { label: 'Filtr', isSet, field: h('input', { 'aria-label': 'Warunek' }) } });
    const { container, rerender, unmount } = await mount(head(false));
    const isShown = () => container.querySelector('.ui-work-head')!.classList.contains('is-filtering');
    const button = container.querySelector<HTMLElement>('[aria-label="Filtr"]')!;
    expect([isShown(), button.getAttribute('aria-expanded')]).toEqual([false, 'false']);
    await act(async () => { button.click(); });
    expect([isShown(), button.getAttribute('aria-expanded')]).toEqual([true, 'true']);
    // The one who opens it types at once.
    await vi.waitFor(() => expect(document.activeElement).toBe(container.querySelector('input')));
    await act(async () => { button.click(); });
    expect(isShown()).toBe(false);
    await rerender(head(true));
    expect(isShown()).toBe(true);
    expect(await axeViolations(container)).toEqual([]);
    await unmount();
  });
  it('PictureChoice is one choice with the arrows in a form, and plain buttons where a press leads on', async () => {
    const chosen = vi.fn();
    const options = ['a', 'b', 'c'].map((value) => ({ value, label: value.toUpperCase(), picture: h('i') }));
    const choice = (value?: string) => h(ui.PictureChoice, { options, value, onChange: chosen, ariaLabel: 'Rodzaj bazy' });
    const { container, rerender, unmount } = await mount(choice('a'));
    expect(at(container, '[role="radio"]').map((b) => [b.getAttribute('aria-checked'), b.tabIndex])).toEqual([['true', 0], ['false', -1], ['false', -1]]);
    await act(async () => { at(container, 'button')[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
    await act(async () => { at(container, 'button')[0].click(); });
    expect(chosen.mock.calls).toEqual([['b']]);
    expect(await axeViolations(container)).toEqual([]);
    await rerender(choice());
    expect([container.querySelectorAll('[role]').length, at(container, 'button').map((b) => b.tabIndex)]).toEqual([1, [0, 0, 0]]);
    await act(async () => { at(container, 'button')[2].click(); });
    expect(chosen).toHaveBeenLastCalledWith('c');
    await unmount();
  });
  it('a cut text has the whole of it as its tooltip, one that fits has none', async () => {
    const name = 'rechnungspositionen_archiv_2026';
    const { container } = await mount(h(ui.WorkHead, { path: [name] }));
    const text = container.querySelector('h2 .ui-clip')!;
    // The ellipsis comes for a twentieth of a pixel, which scrollWidth and clientWidth round away.
    let restore = textIs(70.02);
    await enter(text);
    expect(text.getAttribute('title')).toBe(name);
    restore();
    restore = textIs(69.97);
    await enter(text);
    expect(text.getAttribute('title')).toBe('');
    restore();
  });
  it('an action keeps its name where only its icon is left', async () => {
    const { container } = await mount(h(ui.WorkHead, { path: ['products'], action: { label: 'Wiersz', icon: 'plus', onClick: () => undefined } }));
    const button = container.querySelector('button')!;
    expect(button.getAttribute('aria-label')).toBe('Wiersz');
    // offsetWidth is 0 in jsdom, as with the label out of sight.
    await enter(button);
    expect(button.title).toBe('Wiersz');
  });
  it('a long path keeps its first part and has those between in one "...", which leads back to each of them', async () => {
    const back = vi.fn();
    const field = h(ui.SearchField, { value: '', onChange: () => undefined, 'aria-label': 'Filtr' });
    const head = (path: unknown[], child?: unknown) => h('div', null, h(ui.WorkHead, { path }, child), h(ui.ContextMenuHost));
    const { container, rerender, unmount } = await mount(head(['production', { label: 'atlas', onClick: back }, 'public', 'products']));
    const folded = container.querySelector<HTMLElement>('h2 button[aria-haspopup="menu"]')!;
    expect(folded.getAttribute('aria-label')).toBe('atlas / public');
    // Whose it is stands before it, and is never folded.
    expect(folded.compareDocumentPosition(container.querySelector('.ui-work-head__step')!)).toBe(Node.DOCUMENT_POSITION_PRECEDING);
    await act(async () => { folded.click(); });
    const [atlas, schema] = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect([atlas.textContent, schema.textContent, schema.getAttribute('aria-disabled')]).toEqual(['atlas', 'public', 'true']);
    await act(async () => { atlas.click(); });
    expect(back).toHaveBeenCalledTimes(1);
    expect(await axeViolations(container)).toEqual([]);
    // Two parts have the room, but not beside a field.
    await rerender(head(['atlas', 'products']));
    expect(container.querySelector('h2 button')).toBeNull();
    // A filter is only a button in a narrow work.
    await rerender(h(ui.WorkHead, { path: ['atlas', 'products'], filter: { label: 'Filtr', isSet: false, field } }));
    expect(container.querySelector('h2 button')).toBeNull();
    await rerender(head(['atlas', 'products'], field));
    expect(container.querySelector('h2 button')!.getAttribute('aria-label')).toBe('atlas');
    await unmount();
  });
  it('"..." opens for a key after a press on it that ended elsewhere', async () => {
    const { container, unmount } = await mount(h('div', null, h(ui.WorkHead, { path: ['products'], more: [{ id: 'a', label: 'Odśwież' }] }), h(ui.ContextMenuHost)));
    const more = container.querySelector<HTMLElement>('button')!;
    const fire = (type: string, detail = 0) => act(async () => { more.dispatchEvent(new MouseEvent(type, { bubbles: true, detail })); });
    await fire('click', 1);
    await fire('pointerdown');
    await fire('mousedown');
    expect(document.querySelector('[role="menu"]')).toBeNull();
    // Enter and Space click without a press.
    await fire('click', 0);
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    await unmount();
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
    // The alert is the sentence alone: details that open in it would have all of it read out again.
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('Codex nie odpowiedział.');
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
    [page, art] = await loadInOrder((file) => import(/* @vite-ignore */ `${base}${file}`), ['PageFrame', 'PageArt']);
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
    const empty = await show({ state: { kind: 'empty', title: 'Nic tu nie ma', action: { label: 'Nowa umiejętność', onClick: onOpen }, art: h(art.PageArt, { name: 'skills' }) } });
    expect([empty.filled, empty.container.textContent!.includes('treść'), empty.axe]).toEqual([['Nowa umiejętność'], false, []]);
    const noProject = await show({ controls: h('i'), state: { kind: 'noProject', title: 'Wybierz folder', action: { label: 'Otwórz folder', onClick: onOpen } } });
    noProject.container.querySelector('button')!.click();
    expect([noProject.state, noProject.filled, noProject.container.querySelector('i'), onOpen.mock.calls.length]).toEqual(['noProject', ['Otwórz folder'], null, 1]);
    const signedOut = await show({ state: { kind: 'signedOut', title: 'Zaloguj się', action: { label: 'Połącz', onClick: onOpen } } });
    expect([signedOut.state, signedOut.filled]).toEqual(['signedOut', ['Połącz']]);
    // It may turn out to be empty, and the button would jump to the middle then.
    const loading = await show({ state: { kind: 'loading' } });
    expect([loading.filled, loading.container.querySelectorAll('[aria-busy="true"]').length, loading.axe]).toEqual([[], 3, []]);
    const onRetry = vi.fn();
    const error = await show({ state: { kind: 'error', onRetry } });
    [...error.container.querySelectorAll('button')].find((b) => b.textContent === 'Spróbuj ponownie')!.click();
    expect([error.filled, onRetry.mock.calls.length, error.axe]).toEqual([[], 1, []]);
  });
  it('a filter that finds nothing stays, with the focus on it', async () => {
    function Usage() {
      const [days, setDays] = useState('7');
      const controls = h(ui.SegmentedControl, { ariaLabel: 'Okres', value: days, onChange: setDays, options: [{ value: '7', label: '7 dni' }, { value: '30', label: '30 dni' }] });
      return h(page.PageFrame, { title: 'Użycie', primary, controls, state: days === '30' ? { kind: 'empty', title: 'Nic z tych dni' } : null });
    }
    const { container } = await mount(h(Usage));
    const month = container.querySelectorAll<HTMLElement>('[role="radio"]')[1];
    month.focus();
    await act(async () => { month.click(); });
    expect([container.querySelector('section')!.dataset.pageState, document.activeElement === month]).toEqual(['empty', true]);
    await act(async () => { container.querySelector<HTMLElement>('[role="radio"]')!.click(); });
    expect(container.querySelector('section')!.dataset.pageState).toBe('ready');
  });
  it('the keys walk the head in the order it is drawn in, also in a narrow page', () => {
    expect(readFileSync(join(__dirname, '../src/renderer/src/ui/PageFrame.css'), 'utf8')).not.toMatch(/[\s;{]order:/);
  });
  it('read only says so and has no button that would fail', async () => {
    const ready = await show({ readOnly: 'Zapisała to nowsza wersja.' });
    expect([ready.filled, ready.container.textContent!.includes('Zapisała to nowsza wersja.'), ready.container.textContent!.includes('treść')]).toEqual([[], true, true]);
    const empty = await show({ readOnly: 'Zapisała to nowsza wersja.', state: { kind: 'empty', title: 'Nic', action: primary, content: h('button', null, 'przykład') } });
    expect(empty.container.querySelector('button')).toBeNull();
    // A folder and a sign-in write nothing here: the way there stays.
    for (const kind of ['noProject', 'signedOut']) {
      const blocked = await show({ readOnly: 'Zapisała to nowsza wersja.', state: { kind, title: 'Najpierw to', action: { label: 'Otwórz folder', onClick: () => undefined } } });
      expect(blocked.filled, kind).toEqual(['Otwórz folder']);
    }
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
  // A rule that only sets variables for other rules draws nothing.
  it('every focusable primitive keeps an outline on focus-visible', () => {
    const dir = join(__dirname, '../src/renderer/src/ui');
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.css'))) {
      const css = readFileSync(join(dir, f), 'utf8');
      for (const m of css.matchAll(/([^{}]*:focus-visible[^{]*)\{([^}]*)\}/g)) if (/(^|;)\s*(?!--)[a-z]/.test(m[2])) expect(m[2], `${f} ${m[1].trim()}`).toMatch(/outline\s*:\s*1px solid var\(--focus-line\)/);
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
