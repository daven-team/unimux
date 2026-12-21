// 1.3.0 Library (LB-2.2): the one card of the Library, the same for notes and prompts, drawn with no DOM (server rendering as
// in test/panel-empty.test.ts) over the real renderer store with the window stubs of test/library-ui.test.ts.
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { libraryFields, type LibraryItem } from '../src/shared/library';

vi.mock('../src/renderer/src/features', () => ({ featureOn: (id: string) => id === 'library', useFeature: (id: string) => id === 'library' }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: { xterm: () => null, paste: vi.fn() } }));
vi.mock('../src/renderer/src/terminals/terminalFind', () => ({ focusedTerminalCell: () => null }));
vi.mock('../src/renderer/src/errorReport', () => ({ reportError: vi.fn() }));

let mod: any;
let react: any;
let server: any;
beforeAll(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal('navigator', { languages: ['en-US'], language: 'en-US' });
  vi.stubGlobal('window', {
    mc: {
      platform: 'linux',
      applyStateEdit: () => new Promise(() => undefined),
      loadSnapshot: () => new Promise(() => undefined),
      on: () => () => undefined,
    },
    setTimeout, clearTimeout,
    getSelection: () => null,
  });
  // The renderer is not part of the node tsconfig: loaded through a variable, so tsc does not follow the imports.
  const modulePath = '../src/renderer/src/library/LibraryCard';
  mod = await import(/* @vite-ignore */ modulePath);
  react = await import('react');
  server = await import('react-dom/server');
});

const html = (node: unknown): string => server.renderToStaticMarkup(node);

const card = (item: LibraryItem, extra: Record<string, unknown> = {}) => html(react.createElement(mod.LibraryCard, {
  item, fields: libraryFields(item), terms: [], activeTags: [], dragging: false, drop: null, now: 10_000,
  onActivate() {}, onEdit() {}, onTogglePin() {}, onTag() {}, onMenu() {}, drag: { draggable: true }, ...extra,
}));

describe('LibraryCard', () => {
  it('draws a prompt with its kind, tags, project badge, pin state and colour', () => {
    const out = card({ kind: 'prompt', snippet: { id: 'p1', name: 'Deploy', text: 'npm run {{env}}', autoSend: true, tags: ['ops'], pinned: true, projectId: 'p', color: '#22c55e' } });
    expect(out).toContain('data-testid="library-card-p1"');
    expect(out).toContain('data-kind="prompt"');
    expect(out).toContain('Deploy');
    expect(out).toContain('#ops');
    expect(out).toMatch(/aria-pressed="true"/);
    expect(out).toContain('--lib-color:#22c55e');
    expect(out).toContain('lib-card-project');
    expect(out).toContain('lib-var');
  });

  it('draws a note with an excerpt, at most 4 tags and its task progress', () => {
    const out = card({ kind: 'note', note: { id: 'n1', name: 'Plan', text: '#a #b #c #d #e\n- [x] one\n- [ ] two', updatedAt: 1 } });
    expect(out).toContain('data-kind="note"');
    expect(out.match(/lib-card-tag/g)).toHaveLength(4);
    expect(out).toContain('1/2');
    expect(out).not.toContain('lib-card-edit');
  });

  it('marks search hits in the title', () => {
    expect(card({ kind: 'prompt', snippet: { id: 'p', name: 'Deploy', text: 'x', autoSend: false } }, { terms: ['dep'] })).toContain('<mark>Dep</mark>loy');
  });

  it('is a keyboard button with the markup the panel and the scripts rely on', () => {
    const out = card({ kind: 'prompt', snippet: { id: 'p2', name: 'Build', text: 'npm run build', autoSend: false } }, { dragging: true, drop: 'before' });
    expect(out).toMatch(/^<div[^>]*class="lib-card[^"]*\bdragging\b[^"]*\bdrop-before\b/);
    expect(out).toContain('role="button"');
    expect(out).toContain('tabindex="0"');
    expect(out).toContain('data-pinned="false"');
    expect(out).toContain('draggable="true"');
    expect(out).toContain('aria-label="Edit prompt Build"');
    expect(out).toContain('lib-card-edit');
    expect(out).not.toContain('--lib-color');
    // Only the first 3 lines of a prompt, each cut at 200 characters.
    const long = card({ kind: 'prompt', snippet: { id: 'p3', name: '', text: `1\n2\n3\n4\n${'x'.repeat(300)}`, autoSend: false } });
    expect(long).toContain('Untitled prompt');
    expect(long).not.toContain('>1\n2\n3\n4');
    const wide = card({ kind: 'prompt', snippet: { id: 'p4', name: 'w', text: 'y'.repeat(300), autoSend: false } });
    expect(wide).toContain('y'.repeat(200));
    expect(wide).not.toContain('y'.repeat(201));
    expect(card({ kind: 'prompt', snippet: { id: 'p5', name: 'e', text: '', autoSend: false } })).toContain('Empty prompt');
  });

  it('activates on Enter or Space with Shift passed on, and leaves other keys and inner buttons alone', () => {
    const calls: boolean[] = [];
    const el = mod.cardKeyDown((e: { shift: boolean }) => calls.push(e.shift));
    const press = (key: string, shiftKey = false, inner = false) => {
      let prevented = false;
      const target = {};
      el({ key, shiftKey, target: inner ? {} : target, currentTarget: target, preventDefault: () => { prevented = true; } });
      return prevented;
    };
    expect(press('Enter')).toBe(true);
    expect(press(' ', true)).toBe(true);
    expect(press('Tab')).toBe(false);
    expect(press('Enter', false, true)).toBe(false);
    expect(calls).toEqual([false, true]);
  });

  it('keeps its styles in library.css with the lib- prefix and the design tokens', () => {
    const css = readFileSync('src/renderer/src/library/library.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(/backdrop-filter/);
    for (const [, sel] of css.matchAll(/(?:^|\})\s*([^{}@]+)\{/g)) {
      for (const cls of sel.match(/\.[a-z][\w-]*/g) ?? []) expect(cls, sel).toMatch(/^\.(?:lib-|drop-|dragging|is-|code-hl)/);
    }
    for (const [, ms] of css.matchAll(/transition:[^;]*?(\d+)ms/g)) expect(Number(ms)).toBeLessThanOrEqual(160);
    expect(css).toMatch(/\.lib-card\.drop-before/);
    expect(css).toMatch(/\.lib-card\.drop-after/);
    expect(css).toContain('var(--lib-color)');
    expect(css).toContain('var(--focus-ring)');
    expect(css).not.toMatch(/\u2014|\u2013/);
  });
});
