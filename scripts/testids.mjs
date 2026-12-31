// Test id helpers for the real-app scripts, plus the scanner behind
// test/testid-selectors.test.ts (scripts select elements by data-testid,
// never by our own CSS classes).
//
//   node scripts/testids.mjs --report    prints "<count>\t<file>" of class selectors per script
//   node scripts/testids.mjs --baseline  rewrites test/fixtures/class-selectors-baseline.json
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = 'test/fixtures/class-selectors-baseline.json';

/**
 * 1.2.8 rendered no test ids. The scripts that measure it next to a current build (scripts/perf-baseline.mjs sets
 * MC_APP_DOM=1.2.8 for them) find the same elements by the classes it had; other ids match nothing there.
 */
const SELECTORS_1_2_8 = {
  sidebar: '.sidebar',
  'project-name': '.name',
  'workspace-tabs': '.app .workspace-tabs',
  'workspace-tabs-all': '.tabs-all',
  'start-screen': '.empty > .welcome',
  'titlebar-settings': '.tb-btn[aria-label="Settings"]',
  'settings-close': '.settings-tab .x',
  'titlebar-right-panel': '.team-toggle',
  'git-log': '.git-log',
  'panel-resize-sidebar': '.panel-resize.edge-sidebar',
  'grid-divider': '.grid-divider',
  'ssh-card': '.ssh-card',
};
const PREFIXES_1_2_8 = {
  'cell-': '.cell',
  'workspace-tab-': '.tab.grid-tab',
  'project-item-': '.project',
  'settings-section-': '.settings-nav [role=tab]',
  'git-commit-': '.git-commit',
  'right-tab-': '.rail-tile',
};
/** The app under test is 1.2.8. */
export const isApp128 = () => process.env.MC_APP_DOM === '1.2.8';

function selector128(id) {
  if (Object.hasOwn(SELECTORS_1_2_8, id)) return SELECTORS_1_2_8[id];
  // The tools were tiles of the rail.
  const tool = /^right-tab-(.+)$/.exec(id)?.[1];
  if (tool) return `#${tool}-view`;
  const grid = /^workspace-tab-(.+)$/.exec(id)?.[1];
  return grid && `.tab.grid-tab[data-workspace-id="grid:${grid}"]`;
}

/** `[data-testid="<id>"]` */
export const tid = (id) => (isApp128() && selector128(id)) || `[data-testid="${id}"]`;

/** `[data-testid^="<prefix>"]` */
export const tidStart = (prefix) => (isApp128() && PREFIXES_1_2_8[prefix]) || `[data-testid^="${prefix}"]`;

/**
 * Call names whose first string argument is a CSS selector. A script that adds
 * a helper taking a selector adds its name here.
 */
export const SELECTOR_SINKS = Object.freeze([
  'querySelector', 'querySelectorAll', 'closest', 'matches', 'getElementsByClassName',
  'click', 'setValue', 'textOf', 'TEXT', 'clickText', 'box', 'text', 'center', 'centerOf',
  'count', 'typeInto', 'type', 'contextMenu', 'submit', 'choose', 'hover',
]);

/** xterm.js and CodeMirror classes stay allowed in selectors. */
export const THIRD_PARTY_CLASS = /^(xterm|cm-)/;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SINK_CALL = new RegExp(`\\b(?:${[...SELECTOR_SINKS].sort((a, b) => b.length - a.length).map(escapeRe).join('|')})\\(\\s*(\\\\?)(['"\`])`, 'g');
const CLASS_TOKEN = /\.([A-Za-z_][\w-]*)/g;

/**
 * Reads a string or template literal whose opening quote ends right before
 * `start`. Returns the raw text between the quotes (escapes and `${...}` kept
 * verbatim), or null when the literal does not close.
 */
function readLiteral(source, start, quote, escapedOpen) {
  if (escapedOpen) {
    // A quote written as \' or \` inside an outer literal ends at the next \<quote>.
    const end = source.indexOf(`\\${quote}`, start);
    return end < 0 ? null : source.slice(start, end);
  }
  let i = start;
  while (i < source.length) {
    const c = source[i];
    if (c === '\\') { i += 2; continue; }
    if (c === quote) return source.slice(start, i);
    if (quote !== '`' && c === '\n') return null;
    if (quote === '`' && c === '$' && source[i + 1] === '{') {
      let depth = 1;
      i += 2;
      while (i < source.length && depth > 0) {
        if (source[i] === '{') depth++;
        else if (source[i] === '}') depth--;
        i++;
      }
      continue;
    }
    i++;
  }
  return null;
}

/** Drops `${...}` parts and attribute brackets, which hold no class selector of ours. */
function selectorSkeleton(literal) {
  let out = '';
  let i = 0;
  while (i < literal.length) {
    if (literal[i] === '$' && literal[i + 1] === '{') {
      let depth = 1;
      i += 2;
      while (i < literal.length && depth > 0) {
        if (literal[i] === '{') depth++;
        else if (literal[i] === '}') depth--;
        i++;
      }
      out += ' ';
      continue;
    }
    if (literal[i] === '[') {
      const end = literal.indexOf(']', i);
      if (end >= 0) { out += ' '; i = end + 1; continue; }
    }
    out += literal[i++];
  }
  return out;
}

const hasOwnClass = (literal) => [...selectorSkeleton(literal).matchAll(CLASS_TOKEN)].some((m) => !THIRD_PARTY_CLASS.test(m[1]));

/**
 * Every first-argument string or template literal of a selector sink call
 * that holds a class selector of our own (not xterm.js or CodeMirror), in
 * source order.
 */
export function classSelectorsIn(source) {
  const found = [];
  for (const m of source.matchAll(SINK_CALL)) {
    const literal = readLiteral(source, m.index + m[0].length, m[2], m[1] === '\\');
    if (literal !== null && hasOwnClass(literal)) found.push(literal);
  }
  return found;
}

const sortedUnique = (list) => [...new Set(list.filter((s) => s.length > 0))].sort();

/** Splits a raw id at its first `${`: [text before it, whether it was cut]. */
const cutAtTemplate = (raw) => {
  const at = raw.indexOf('${');
  return at < 0 ? [raw, false] : [raw.slice(0, at), true];
};

/** The test ids (exact) and test id prefixes a script uses. */
export function testIdsIn(source) {
  const exact = [];
  const prefixes = [];
  const add = (raw, prefix) => {
    const [text, cut] = cutAtTemplate(raw);
    (prefix || cut ? prefixes : exact).push(text);
  };
  for (const m of source.matchAll(/\btid\(\s*(['"`])((?:(?!\1)[^\\]|\\.)*)\1\s*\)/g)) add(m[2], false);
  for (const m of source.matchAll(/\btidStart\(\s*(['"`])((?:(?!\1)[^\\]|\\.)*)\1\s*\)/g)) add(m[2], true);
  for (const m of source.matchAll(/\[data-testid(\^?)=\\?(['"])((?:(?!\\?\2)[^\]])*)\\?\2\]/g)) add(m[3], m[1] === '^');
  return { exact: sortedUnique(exact), prefixes: sortedUnique(prefixes) };
}

/**
 * Skips a string or template literal whose opening quote is at `i`; returns
 * the index after its closing quote, or -1. A template's `${...}` may hold
 * further literals and braces.
 */
function skipLiteral(s, i) {
  const quote = s[i++];
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') { i += 2; continue; }
    if (c === quote) return i + 1;
    if (quote === '`' && c === '$' && s[i + 1] === '{') {
      i = skipCode(s, i + 2);
      if (i < 0) return -1;
      continue;
    }
    i++;
  }
  return -1;
}

/** Skips code after an opening brace; returns the index after its matching brace, or -1. */
function skipCode(s, i) {
  let depth = 1;
  while (i < s.length) {
    const c = s[i];
    if (c === "'" || c === '"' || c === '`') {
      i = skipLiteral(s, i);
      if (i < 0) return -1;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i + 1;
    i++;
  }
  return -1;
}

/** The expressions of `data-testid={...}` and `testId={...}` attributes, up to their matching brace. */
function attributeExpressions(source) {
  const out = [];
  for (const m of source.matchAll(/(?:\bdata-testid|\btestId)=\{/g)) {
    const start = m.index + m[0].length;
    const end = skipCode(source, start);
    if (end > 0) out.push(source.slice(start, end - 1));
  }
  return out;
}

/**
 * The literals of an expression that are its possible results: the whole
 * expression, or those right after `?`, `??`, `||` or `:` outside any
 * bracket, call or template `${...}`
 * (so `fn({ k: 'v' })` and `x-${c ? 'a' : 'b'}` add nothing of their own).
 */
function resultLiterals(expr) {
  const out = [];
  let depth = 0;
  let i = 0;
  while (i < expr.length) {
    const c = expr[i];
    if (c === "'" || c === '"' || c === '`') {
      const end = skipLiteral(expr, i);
      if (end < 0) break;
      const before = expr.slice(0, i);
      const whole = !before.trim() && !expr.slice(end).trim();
      if (depth === 0 && (whole || /(?:\?|:|\|\|)\s*$/.test(before))) out.push(expr.slice(i + 1, end - 1));
      i = end;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    i++;
  }
  return out;
}

/** The ids and id prefixes rendered by the given renderer source files. */
export function renderedTestIds(files) {
  const exact = new Set();
  const prefixes = new Set();
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    for (const m of source.matchAll(/(?:\bdata-testid|\b\w*[tT]estId)=(?:"([^"]*)"|\{\s*(['"`])((?:(?!\2)[^\\]|\\.)*)\2\s*\})/g)) {
      const [text, cut] = cutAtTemplate(m[1] ?? m[3]);
      if (text) (cut ? prefixes : exact).add(text);
    }
    // A ui Dialog names its parts after its own id (ui/Dialog.tsx).
    for (const m of source.matchAll(/\btestId="(dialog-[^"]*)"/g)) for (const part of ['title', 'close', 'body', 'foot']) exact.add(`${m[1]}-${part}`);
    // The pause of a page names its parts after the page (pause.tsx).
    for (const m of source.matchAll(/(?:\busePagePause(?:<\w+>)?\(\{\s*place:\s*'|<PausedLine place=")([\w-]+)/g)) for (const part of ['paused', 'resume', 'pause-all']) exact.add(`${m[1]}-${part}`);
    // A menu item's own id (ContextMenu's `testId: '...'` property).
    for (const m of source.matchAll(/\btestId:\s*(['"`])((?:(?!\1)[^\\]|\\.)*)\1/g)) {
      const [text, cut] = cutAtTemplate(m[2]);
      if (text) (cut ? prefixes : exact).add(text);
    }
    // Shared props spread onto an element (`{ 'data-testid': '...' }`, ProviderIcons.tsx).
    for (const m of source.matchAll(/'data-testid':\s*(['"`])((?:(?!\1)[^\\]|\\.)*)\1/g)) {
      const [text, cut] = cutAtTemplate(m[2]);
      if (text) (cut ? prefixes : exact).add(text);
    }
    // The pages of the desktop windows are plain DOM (desk/dock.ts).
    for (const m of source.matchAll(/setAttribute\('data-testid',\s*'([^'\\]+)'\)/g)) exact.add(m[1]);
    // An expression (`cond ? 'a' : `b-${id}``, chained conditions, `testId ?? 'a'`): every literal in a result position counts.
    for (const expr of attributeExpressions(source)) {
      for (const literal of resultLiterals(expr)) {
        const [text, cut] = cutAtTemplate(literal);
        if (text) (cut ? prefixes : exact).add(text);
      }
    }
  }
  return { exact, prefixes };
}

const listMjs = (dir) => {
  try {
    return readdirSync(join(ROOT, dir), { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.mjs'))
      .map((e) => `${dir}/${e.name}`);
  } catch {
    return [];
  }
};

/** The real-app scripts the guard scans, relative to the repository root. */
export function scriptFiles() {
  return ['scripts', 'scripts/chat-checks', 'scripts/restart-checks', 'scripts/screens']
    .flatMap(listMjs)
    .filter((f) => f !== 'scripts/testids.mjs')
    .sort();
}

function classSelectorCounts() {
  return scriptFiles()
    .map((f) => [f, classSelectorsIn(readFileSync(join(ROOT, f), 'utf8')).length])
    .filter(([, n]) => n > 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  if (mode === '--report') {
    const rows = classSelectorCounts().sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    for (const [f, n] of rows) process.stdout.write(`${n}\t${f}\n`);
    process.stdout.write(`${rows.reduce((s, [, n]) => s + n, 0)}\ttotal (${rows.length} files)\n`);
  } else if (mode === '--baseline') {
    const counts = Object.fromEntries(classSelectorCounts().sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
    writeFileSync(join(ROOT, BASELINE), `${JSON.stringify(counts, null, 2)}\n`);
    process.stdout.write(`wrote ${BASELINE} (${Object.keys(counts).length} files)\n`);
  } else {
    process.stderr.write('usage: node scripts/testids.mjs --report | --baseline\n');
    process.exitCode = 2;
  }
}
