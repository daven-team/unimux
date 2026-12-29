import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..', 'src', 'renderer', 'src');
const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  if (statSync(p).isDirectory()) return n === 'theme' ? [] : files(p);
  return p.endsWith('.css') ? [p] : [];
});
const css = files(root).map((p) => ({ file: relative(root, p).replace(/\\/g, '/'), lines: readFileSync(p, 'utf8').split('\n') }));
const hits = (re: RegExp) => css.flatMap(({ file, lines }) => lines.flatMap((l, i) => (re.test(l) ? [`${file}:${i + 1}`] : [])));

const IMPORTANT_ALLOWED: string[] = [
  // The engine of the living face writes the size of its canvas as inline styles.
  'agent/facePicture.css|width: var(--live-side) !important; height: var(--live-side) !important;',
  // xterm writes the place and the width of its scrollbar thumb as inline styles.
  'styles.css|.term-host .xterm-scrollable-element > .scrollbar.vertical > .slider',
  'styles.css|.term-host .xterm-scrollable-element > .scrollbar.vertical > .slider.active',
  // During a drag every element shows the drag cursor, whatever its own rule says.
  'styles.css|.panel-resizing, .panel-resizing *',
  'styles.css|body.cell-dragging, body.cell-dragging *',
  // Every animation pauses in a hidden window, whatever its own rule says (GPU cost).
  'styles.css|html[data-window-shown="false"] *, html[data-window-shown="false"] *::before, html[data-window-shown="false"] *::after',
];
/** Selectors of xterm and CodeMirror internals, and the message field of a chat: it has the focus nearly all the time, so its caret says it.
    The rows of the waiting messages and the table of a database draw the line inside: what scrolls would cut or cover the ring.
    The side of SFTP that Delete and F5 act on says so after a click of the mouse too. */
const FOCUS_ALLOWED = [
  '.xterm', '.cm-', '.chat-composer:has(.chat-composer__field:focus-visible)',
  '.chat-queue__row.ui-button:focus-visible', '.db-grid-box:has(> .db-grid:focus-visible)::after',
  ':where(.sftp-panes:not(.single)) .sftp-list:focus',
];

interface Rule { selector: string; body: string; line: number }
/** The innermost rules of a sheet: what stands before a block, its declarations and the line it starts on. */
function rules(text: string): Rule[] {
  const plain = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
  return [...plain.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1].trim(), body: m[2], line: plain.slice(0, m.index + m[1].search(/\S/)).split('\n').length,
  }));
}
/** A rule that draws the focus (an outline, a border or a shadow) in another way than the ring. A rule that only shows a button
    or the line of a drag handle while it has the focus draws nothing itself. */
function focusDrawnOtherwise({ selector, body }: Rule): boolean {
  if (!/:focus/.test(selector) || FOCUS_ALLOWED.some((a) => selector.includes(a))) return false;
  if (!/(^|[;\s])(outline|border|box-shadow)[a-z-]*\s*:/.test(body)) return false;
  return /:focus(?!-visible)/.test(selector) || !/outline:\s*1px solid var\(--focus-line\)/.test(body) || !/box-shadow:[^;]*var\(--focus-ring\)/.test(body);
}

describe('1.3.0 bug sweep: styles', () => {
  it('uses no undefined 1.2.8 variables', () => {
    expect(hits(/var\(--warn\b/)).toEqual([]);
    expect(hits(/var\(--mono\b/)).toEqual([]);
  });
  it('defines shared selectors once', () => {
    for (const sel of ['snippet', 'usage-head', 'preview']) {
      expect(hits(new RegExp(`^\\.${sel}\\s*[{,]`)).length, sel).toBeLessThanOrEqual(1);
    }
    expect(hits(/^\.preview\s*[{,]/)).toEqual([]);
  });
  it('keeps !important to the allow-list', () => {
    const found = css.flatMap(({ file, lines }) => lines.flatMap((l) => (l.includes('!important') ? [`${file}|${l.split('{')[0].trim()}`] : [])));
    expect(found.filter((f) => !IMPORTANT_ALLOWED.includes(f))).toEqual([]);
    expect(IMPORTANT_ALLOWED.filter((f) => !found.includes(f)), 'allowed but gone').toEqual([]);
  });
  it('draws focus one way', () => {
    const ring = 'outline: 1px solid var(--focus-line); box-shadow: var(--focus-ring);';
    const drawnOtherwise = (text: string) => rules(text).some(focusDrawnOtherwise);
    expect(drawnOtherwise(`.a:focus-visible,\n.b:focus-visible {\n  ${ring}\n}`)).toBe(false);
    expect(drawnOtherwise('.a:hover .b, .b:focus-visible { opacity: 1; }')).toBe(false);
    for (const bad of [`.a:focus { ${ring} }`, '.a:focus-visible { outline: none; }', '.a:focus-within { border-color: var(--focus-line); }', '@media print { .a:focus-visible { box-shadow: var(--focus-ring); } }']) {
      expect(drawnOtherwise(bad), bad).toBe(true);
    }
    expect(css.flatMap(({ file, lines }) => rules(lines.join('\n')).filter(focusDrawnOtherwise).map((r) => `${file}:${r.line} ${r.selector}`))).toEqual([]);
  });
});
