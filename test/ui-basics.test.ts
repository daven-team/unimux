// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount } from './helpers/dom';

let ui: any; let reg: any; let legacy: any; let h: any;
beforeAll(async () => {
  vi.stubGlobal('mc', { platform: 'win32' });
  const base = '../src/renderer/src/ui/';
  [ui, reg, legacy] = await Promise.all([import(/* @vite-ignore */ `${base}index`), import(/* @vite-ignore */ `${base}icons/registry`), import(/* @vite-ignore */ `${base}icons/legacyNames`)]);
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
  it('maps every legacy icon export to a registry name', () => {
    const dir = join(__dirname, '../src/renderer/src/components');
    const names = ['icons.tsx', 'menuIcons.tsx', 'notesIcons.tsx', 'detachIcons.tsx']
      .flatMap((f) => [...readFileSync(join(dir, f), 'utf8').matchAll(/export const ([IT][A-Za-z0-9]+)/g)].map((m) => m[1]));
    expect(names.filter((n) => !(legacy.LEGACY_ICON_NAMES[n] in reg.ICONS))).toEqual([]);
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
