// Style budget of the renderer: counts raw style values per file under src/renderer/src (theme/ and *.d.ts excluded)
// and compares them with scripts/ui-check-budget.json. Budgets only go down; a file missing from the budget has zero
// for every counter, so new files start clean. Raw values are one half; the other half are rules that draw by hand what a
// shared part draws (RULE_COUNTERS, `rules` in the budget; docs/design/UI.md says which part to use instead).
//
//   node scripts/ui-check.mjs            exit 1 when any file is over its budget
//   node scripts/ui-check.mjs --write    lower the budget to the current counts (refuses when anything is over)
//   node scripts/ui-check.mjs --init     write the first budget (only when the file does not exist)
//   node scripts/ui-check.mjs --release  also check the release targets (colour total, justified colour literals, no dead
//                                        classes); since 1.3.0 `release.enforced` makes every run do it
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const RENDERER_ROOT = join(HERE, '..', 'src', 'renderer', 'src');
export const BUDGET_FILE = join(HERE, 'ui-check-budget.json');

export const COUNTERS = ['color', 'fontSize', 'radius', 'transition', 'shadow', 'zIndex', 'modalMarkup', 'roleOutsideUi', 'nativeButton'];
/** Counters that must be zero in migrated files at release (spec 3.2), apart from allow entries. */
export const RELEASE_ZERO = ['color', 'radius', 'fontSize', 'modalMarkup'];

/**
 * What makes the look drift apart although every value is a token. Outside `ui/` (theme/ is never counted):
 * - uiOverride: a rule whose last part is a `.ui-*` class and that sets its size, font, line, fill or colour;
 * - accentFill: `--accent-soft` as a fill, but for drop targets (blue means "needs you", unread, a link or a place to drop);
 * - ownLine: a 1px line of its own; ownRow: a hover fill of its own.
 * Everywhere: cardNoEdge, the card surface without its line in the same rule; themeOnly, black or white by value.
 */
export const RULE_COUNTERS = ['uiOverride', 'accentFill', 'ownLine', 'ownRow', 'cardNoEdge', 'themeOnly'];

const SCRIPT_EXT = /\.(?:ts|tsx|js|jsx|mjs)$/;
const NAMED_COLORS = 'white|black|red|green|blue|gray|grey|orange|yellow|purple|pink|silver|gold|navy|teal|maroon';
const HEX_RE = /(?<![\w&])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![\w-])/g;
const COLOR_FN_RE = /(?<![\w-])(?:rgba?|hsla?)\(/gi;
const NAMED_RE = new RegExp(`(?<![\\w-])(?:${NAMED_COLORS})(?![\\w-])`, 'gi');
const RADIUS_PROPS = ['border-radius', 'border-top-left-radius', 'border-top-right-radius', 'border-bottom-left-radius', 'border-bottom-right-radius'];
const ROLE_WORDS = 'dialog|alertdialog|menu|listbox';

/** A zeroed Counts record. */
export function emptyCounts() {
  return Object.fromEntries(COUNTERS.map((c) => [c, 0]));
}

const matches = (text, re) => (text.match(re) ?? []).length;

/** Colour literals in a piece of CSS value or string text; named colours only when `named`. */
function colorLiterals(text, named) {
  return matches(text, HEX_RE) + matches(text, COLOR_FN_RE) + (named ? matches(text, NAMED_RE) : 0);
}

/** The counter a style property feeds, and whether a raw value of it counts; null for other properties. */
function styleCounter(prop) {
  if (prop === 'font-size') return 'fontSize';
  if (RADIUS_PROPS.includes(prop)) return 'radius';
  if (prop === 'transition' || prop === 'transition-duration') return 'transition';
  if (prop === 'box-shadow') return 'shadow';
  if (prop === 'z-index') return 'zIndex';
  return null;
}

const EXEMPT = {
  fontSize: [],
  radius: ['0', '50%', 'inherit'],
  transition: ['none'],
  shadow: ['none'],
  zIndex: ['0', '1', '-1', 'auto'],
};

/** Whether a raw (not var()) value of the given counter counts. */
function rawValueCounts(counter, value) {
  const v = value.trim().replace(/\s*!important$/i, '').trim();
  if (!v || v.includes('var(')) return false;
  return !EXEMPT[counter].includes(v.toLowerCase());
}

// ---------------------------------------------------------------------------------------------------------- CSS

function stripCssComments(text) {
  return text.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ' ');
}

/** Declarations (`prop: value`) of a stylesheet; selectors and at-rule preludes (text before `{`) are skipped. */
function cssDeclarations(css) {
  const out = [];
  let buf = '';
  let depth = 0;
  let quote = '';
  const flush = (isPrelude) => {
    if (!isPrelude) {
      const m = /^\s*(-{0,2}[a-zA-Z][\w-]*)\s*:([\s\S]*)$/.exec(buf);
      if (m) out.push([m[1].toLowerCase(), m[2]]);
    }
    buf = '';
  };
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (quote) {
      buf += ch;
      if (ch === '\\') { buf += css[i + 1] ?? ''; i++; } else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; buf += ch; continue; }
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && ch === '{') { flush(true); continue; }
    if (depth === 0 && (ch === ';' || ch === '}')) { flush(false); continue; }
    buf += ch;
  }
  flush(false);
  return out;
}

function countCss(text, counts) {
  for (const [prop, value] of cssDeclarations(stripCssComments(text))) {
    counts.color += colorLiterals(value, true);
    const counter = styleCounter(prop);
    if (counter && rawValueCounts(counter, value)) counts[counter]++;
  }
}

/** The rules of a stylesheet, those inside at-rules too: `{ selector, declarations }`; a keyframe has its step as the selector. */
function cssRules(css) {
  const out = [];
  const bare = stripCssComments(css).replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
  for (const [, prelude, body] of bare.matchAll(/([^{};]*)\{([^{}]*)\}/g)) out.push({ selector: prelude.trim(), declarations: cssDeclarations(body) });
  return out;
}

/** The parts of a list of selectors, split where `separator` stands outside brackets. */
function splitOutside(text, separator) {
  const parts = [''];
  let depth = 0;
  for (const ch of text) {
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (depth === 0 && separator.test(ch)) parts.push('');
    else parts[parts.length - 1] += ch;
  }
  return parts.map((part) => part.trim()).filter(Boolean);
}

const UI_LOOK_RE = /^(?:(?:min-|max-)?height|padding(?:-.+)?|font(?:-.+)?|border(?:-.+)?|background(?:-color)?|box-shadow|color)$/;
const LINE_RE = /^border(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?$/;
const FILL_RE = /^background(?:-color)?$/;
const DROP_RE = /drop|drag|\bover\b/;
const BLACK_WHITE_RE = /(?<![\w&])#(?:0{3,4}|f{3,4}|0{6}|f{6}|(?:0{6}|f{6})[0-9a-f]{2})(?![\w-])|(?<![\w-])rgba?\(\s*(?:255[\s,]+255[\s,]+255|0[\s,]+0[\s,]+0)(?!\d)/gi;

/** Counts of the rules of one file (RULE_COUNTERS); `relPath` as in countText. */
export function countRules(relPath, text) {
  const counts = Object.fromEntries(RULE_COUNTERS.map((c) => [c, 0]));
  const outside = !relPath.startsWith('ui/');
  if (!relPath.endsWith('.css')) {
    const { code, strings } = lexScript(text);
    for (const s of strings) counts.themeOnly += matches(s, BLACK_WHITE_RE);
    if (outside) counts.accentFill += matches(code, /background(?:Color|-color)?['"]?\s*:\s*['"`]var\(--accent-soft\)/g);
    return counts;
  }
  for (const { selector, declarations } of cssRules(text)) {
    const fills = declarations.filter(([prop]) => FILL_RE.test(prop)).map(([, value]) => value);
    const fillsWith = (token) => fills.some((value) => value.includes(`var(${token})`));
    for (const [, value] of declarations) counts.themeOnly += matches(value, BLACK_WHITE_RE) + matches(value, /(?<![\w-])(?:black|white)(?![\w-])/gi);
    if (fillsWith('--surface-card') && !declarations.some(([prop]) => prop.startsWith('border') && !prop.includes('radius'))) counts.cardNoEdge++;
    if (!outside) continue;
    const isUi = splitOutside(selector, /,/).some((one) => /\.ui-/.test((splitOutside(one, /[\s>+~]/).at(-1) ?? '').replace(/\(.*\)/, '')));
    if (isUi && declarations.some(([prop]) => UI_LOOK_RE.test(prop))) counts.uiOverride++;
    if (fillsWith('--accent-soft') && !DROP_RE.test(selector)) counts.accentFill++;
    if (selector.includes(':hover') && fillsWith('--surface-hover')) counts.ownRow++;
    counts.ownLine += declarations.filter(([prop, value]) => LINE_RE.test(prop) && /^\s*1px\b/.test(value)).length;
  }
  return counts;
}

// ----------------------------------------------------------------------------------------------------- TS / TSX

/**
 * Splits script text into code without comments (string literals kept in place) and the contents of its string
 * literals (template literals contribute their text parts). Quoted strings end at a line break, so a stray
 * apostrophe in JSX text spoils at most one line.
 */
export function lexScript(text) {
  let code = '';
  const strings = [];
  const templateDepth = []; // brace depth inside each open `${ ... }`
  let i = 0;
  const n = text.length;
  const readTemplate = () => {
    // i points just after an opening backtick or the `}` closing a `${`
    let part = '';
    while (i < n) {
      const ch = text[i];
      if (ch === '\\') { part += ch + (text[i + 1] ?? ''); code += ch + (text[i + 1] ?? ''); i += 2; continue; }
      if (ch === '`') { code += ch; i++; strings.push(part); return; }
      if (ch === '$' && text[i + 1] === '{') { code += '${'; i += 2; strings.push(part); templateDepth.push(0); return; }
      part += ch;
      code += ch;
      i++;
    }
    strings.push(part);
  };
  while (i < n) {
    const ch = text[i];
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
      code += ' ';
      continue;
    }
    if (ch === '/' && text[i + 1] === '/' && (i === 0 || /\s/.test(text[i - 1]))) {
      const end = text.indexOf('\n', i);
      i = end < 0 ? n : end;
      continue;
    }
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      let part = '';
      while (j < n && text[j] !== ch && text[j] !== '\n') {
        if (text[j] === '\\') { part += text[j] + (text[j + 1] ?? ''); j += 2; continue; }
        part += text[j];
        j++;
      }
      const end = j < n && text[j] === ch ? j + 1 : j;
      strings.push(part);
      code += text.slice(i, end);
      i = end;
      continue;
    }
    if (ch === '`') { code += ch; i++; readTemplate(); continue; }
    if (templateDepth.length) {
      const top = templateDepth.length - 1;
      if (ch === '{') templateDepth[top]++;
      else if (ch === '}') {
        if (templateDepth[top] === 0) { templateDepth.pop(); code += ch; i++; readTemplate(); continue; }
        templateDepth[top]--;
      }
    }
    code += ch;
    i++;
  }
  return { code, strings };
}

const TS_STYLE_KEYS = {
  fontSize: 'fontSize',
  borderRadius: 'radius',
  borderTopLeftRadius: 'radius',
  borderTopRightRadius: 'radius',
  borderBottomLeftRadius: 'radius',
  borderBottomRightRadius: 'radius',
  transition: 'transition',
  transitionDuration: 'transition',
  boxShadow: 'shadow',
  zIndex: 'zIndex',
};
const TS_STYLE_RE = new RegExp(`(?<![\\w$.])(${Object.keys(TS_STYLE_KEYS).join('|')})\\s*:\\s*`, 'g');

/** The literal (number or string) at `pos`, or null when the value is an expression. */
function literalAt(code, pos) {
  const num = /^-?(?:\d+\.?\d*|\.\d+)(?![\w.])/.exec(code.slice(pos, pos + 32));
  if (num) return num[0];
  const q = code[pos];
  if (q === "'" || q === '"' || q === '`') {
    let j = pos + 1;
    while (j < code.length && code[j] !== q) j += code[j] === '\\' ? 2 : 1;
    return code.slice(pos + 1, j);
  }
  return null;
}

/** The text of an attribute or property value at `pos`: a quoted string, a template or a `{ ... }` expression. */
function valueAt(code, pos) {
  const q = code[pos];
  if (q === "'" || q === '"' || q === '`') {
    let j = pos + 1;
    while (j < code.length && code[j] !== q) j += code[j] === '\\' ? 2 : 1;
    return code.slice(pos + 1, j);
  }
  if (q === '{') {
    let depth = 0;
    for (let j = pos; j < code.length; j++) {
      if (code[j] === '{') depth++;
      else if (code[j] === '}' && --depth === 0) return code.slice(pos + 1, j);
    }
  }
  return null;
}

/** String literal contents inside an expression's text. */
function quotedParts(expr) {
  return [...expr.matchAll(/'([^'\n]*)'|"([^"\n]*)"|`([^`]*)`/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

/** End index (exclusive) of the tag starting at `start`: the first `>` outside braces and quotes. */
function tagEnd(code, start) {
  let depth = 0;
  let quote = '';
  for (let j = start; j < code.length; j++) {
    const ch = code[j];
    if (quote) { if (ch === '\\') j++; else if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === '>' && depth === 0) return j + 1;
  }
  return code.length;
}

function countScript(relPath, text, counts) {
  const inUi = relPath.startsWith('ui/');
  const { code, strings } = lexScript(text);
  for (const s of strings) counts.color += colorLiterals(s, false);

  for (const m of code.matchAll(TS_STYLE_RE)) {
    const counter = TS_STYLE_KEYS[m[1]];
    const literal = literalAt(code, m.index + m[0].length);
    if (literal !== null && rawValueCounts(counter, literal)) counts[counter]++;
  }

  for (const m of code.matchAll(/(?<![\w$.-])className\s*[=:]\s*/g)) {
    const value = valueAt(code, m.index + m[0].length);
    if (value === null) continue;
    const parts = code[m.index + m[0].length] === '{' ? quotedParts(value) : [value];
    if (parts.some((p) => /(?<![\w])(?:overlay|modal)(?![\w])/.test(p))) counts.modalMarkup++;
  }

  if (!inUi) {
    const roleRe = new RegExp(`(?<![\\w$.-])role\\s*(?:=\\s*\\{?\\s*|:\\s*)(['"\`])(?:${ROLE_WORDS})\\1`, 'g');
    counts.roleOutsideUi += matches(code, roleRe);
    for (const m of code.matchAll(/<button(?=[\s>/])/g)) {
      const tag = code.slice(m.index, tagEnd(code, m.index + 7));
      if (/(?<![\w$.-])className\s*=/.test(tag)) counts.nativeButton++;
    }
  }
}

/** Counts of one file; `relPath` is relative to src/renderer/src with forward slashes. */
export function countText(relPath, text) {
  const counts = emptyCounts();
  if (relPath.endsWith('.css')) countCss(text, counts);
  else if (SCRIPT_EXT.test(relPath)) countScript(relPath, text, counts);
  return counts;
}

/** Whether a renderer file is counted (theme/ and *.d.ts are not). */
export function isCounted(relPath) {
  if (relPath.startsWith('theme/') || relPath.endsWith('.d.ts')) return false;
  return relPath.endsWith('.css') || SCRIPT_EXT.test(relPath);
}

/** Counts of every counted file under `root`, keyed by path relative to it with forward slashes. */
export function scanRenderer(root = RENDERER_ROOT) {
  const out = {};
  for (const entry of readdirSync(root, { recursive: true })) {
    const rel = String(entry).replace(/\\/g, '/');
    if (!isCounted(rel)) continue;
    out[rel] = countText(rel, readFileSync(join(root, rel), 'utf8'));
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/** Rule counts of every counted file under `root`: only the counters above zero, keyed like scanRenderer. */
export function scanRules(root = RENDERER_ROOT) {
  const out = {};
  for (const entry of readdirSync(root, { recursive: true })) {
    const rel = String(entry).replace(/\\/g, '/');
    if (!isCounted(rel)) continue;
    const counts = Object.entries(countRules(rel, readFileSync(join(root, rel), 'utf8'))).filter(([, n]) => n > 0);
    if (counts.length) out[rel] = Object.fromEntries(counts);
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/** Files and rule counters above `budget.rules` (nothing there means zero), plus the totals. */
export function checkRules(scan, budget) {
  const over = [];
  const totals = Object.fromEntries(RULE_COUNTERS.map((c) => [c, 0]));
  for (const [file, counts] of Object.entries(scan)) {
    for (const [counter, count] of Object.entries(counts)) {
      totals[counter] += count;
      const limit = budget.rules?.[file]?.[counter] ?? 0;
      if (count > limit) over.push({ file, counter, count, budget: limit });
    }
  }
  return { over, totals };
}

/** Allowed maximum from the allow entries of a file and counter (entries for the same pair add up). */
function allowMax(budget, file, counter) {
  return (budget.allow ?? []).filter((a) => a.file === file && a.counter === counter).reduce((sum, a) => sum + a.max, 0);
}

/** The limit of one file and counter: migrated files are held at their allow entries, others at their budget. */
export function limitOf(budget, file, counter) {
  const allowed = allowMax(budget, file, counter);
  if ((budget.migrated ?? []).includes(file)) return allowed;
  return Math.max(budget.files?.[file]?.[counter] ?? 0, allowed);
}

/** Files and counters above their budget, plus the totals over all scanned files. */
export function checkBudget(scan, budget) {
  const over = [];
  const totals = emptyCounts();
  for (const [file, counts] of Object.entries(scan)) {
    for (const counter of COUNTERS) {
      const count = counts[counter] ?? 0;
      totals[counter] += count;
      const limit = limitOf(budget, file, counter);
      if (count > limit) over.push({ file, counter, count, budget: limit });
    }
  }
  return { over, totals };
}

/** Classes a library sets on its own elements: xterm, CodeMirror and its highlighter. */
const LIBRARY_CLASS_RE = /^(?:xterm|cm|tok)(?:-|$)/;

/** Class names used in the selectors of a stylesheet (strings, comments, preludes of at-rules and values do not count). */
function cssClasses(css) {
  const out = new Set();
  const bare = stripCssComments(css).replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
  for (const [, prelude] of bare.matchAll(/([^{};]*)\{/g)) {
    if (prelude.trim().startsWith('@')) continue;
    for (const [, name] of prelude.matchAll(/\.(-?[a-zA-Z_][\w-]*)/g)) out.add(name);
  }
  return out;
}

/** The `dynamicClasses` of the budget file (none without a file). */
function budgetDynamicClasses() {
  return existsSync(BUDGET_FILE) ? JSON.parse(readFileSync(BUDGET_FILE, 'utf8')).dynamicClasses ?? [] : [];
}

/**
 * Classes defined in the CSS under `root` that no script there (or in the shared code beside the renderer) has as a word of a
 * string: `file .class`, sorted. Left out: the classes of xterm and CodeMirror, and the `dynamic` ones ({ class, reason }):
 * a name, or `prefix-*` for names built in a template, which holds only while a script still has a string with that prefix.
 */
export function deadClasses(root = RENDERER_ROOT, dynamic = budgetDynamicClasses()) {
  const list = (dir, ext) => (existsSync(dir) ? readdirSync(dir, { recursive: true }) : [])
    .map((entry) => String(entry).replace(/\\/g, '/')).filter((rel) => ext.test(rel)).sort();
  const words = new Set();
  for (const dir of root === RENDERER_ROOT ? [root, join(root, '..', '..', 'shared')] : [root]) {
    for (const rel of list(dir, SCRIPT_EXT)) {
      for (const part of lexScript(readFileSync(join(dir, rel), 'utf8')).strings) {
        for (const word of part.split(/[^\w-]+/)) words.add(word);
      }
    }
  }
  const isDynamic = (name) => dynamic.some(({ class: d }) => (d.endsWith('*') ? words.has(d.slice(0, -1)) && name.startsWith(d.slice(0, -1)) : name === d));
  return list(root, /\.css$/).flatMap((rel) => [...cssClasses(readFileSync(join(root, rel), 'utf8'))]
    .filter((name) => !LIBRARY_CLASS_RE.test(name) && !words.has(name) && !isDynamic(name)).sort().map((name) => `${rel} .${name}`));
}

/** Release targets (spec 3.2): colour total under the target, every colour literal justified, migrated files clean. */
export function checkRelease(scan, budget) {
  const problems = [];
  const { totals } = checkBudget(scan, budget);
  const below = budget.release?.colorTotalBelow ?? 40;
  if (totals.color >= below) problems.push(`colour literals total ${totals.color}, target below ${below}`);
  for (const [file, counts] of Object.entries(scan)) {
    if (counts.color > allowMax(budget, file, 'color')) problems.push(`${file}: ${counts.color} colour literals without an allow entry`);
    if ((budget.migrated ?? []).includes(file)) {
      for (const counter of RELEASE_ZERO) {
        if (counts[counter] > allowMax(budget, file, counter)) problems.push(`${file}: ${counter}=${counts[counter]} in a migrated file`);
      }
    }
  }
  return problems;
}

/** The budget's `files` section for a scan: only files with a non-zero count, every counter listed. */
export function filesSection(scan) {
  return Object.fromEntries(Object.entries(scan).filter(([, counts]) => COUNTERS.some((c) => counts[c] > 0)));
}

function writeBudget(budget) {
  writeFileSync(BUDGET_FILE, `${JSON.stringify(budget, null, 2)}\n`);
}

function formatTotals(totals) {
  return Object.entries(totals).map(([c, n]) => `${c} ${n}`).join(', ');
}

function main(argv) {
  const scan = scanRenderer();
  if (argv.includes('--init')) {
    if (existsSync(BUDGET_FILE)) {
      console.error(`ui-check: ${relative(process.cwd(), BUDGET_FILE)} exists; use --write to lower it`);
      return 1;
    }
    writeBudget({ version: 1, files: filesSection(scan), rules: scanRules(), migrated: [], allow: [], dynamicClasses: [], release: { enforced: false, colorTotalBelow: 40 } });
    console.log(`ui-check: budget written for ${Object.keys(filesSection(scan)).length} files`);
    return 0;
  }
  if (!existsSync(BUDGET_FILE)) {
    console.error('ui-check: no budget file; run node scripts/ui-check.mjs --init');
    return 1;
  }
  const budget = JSON.parse(readFileSync(BUDGET_FILE, 'utf8'));
  const rules = scanRules();
  const { over: rawOver, totals } = checkBudget(scan, budget);
  const { over: rulesOver, totals: ruleTotals } = checkRules(rules, budget);
  const over = [...rawOver, ...rulesOver];
  console.log(`ui-check totals: ${formatTotals(totals)}`);
  console.log(`ui-check rules: ${formatTotals(ruleTotals)}`);
  for (const o of over) console.error(`over budget: ${o.file} ${o.counter} ${o.count} > ${o.budget}`);
  if (argv.includes('--write')) {
    if (over.length) {
      console.error('ui-check: refusing to write while files are over budget');
      return 1;
    }
    writeBudget({ ...budget, files: filesSection(scan), rules });
    console.log('ui-check: budgets lowered');
    return 0;
  }
  let failed = over.length > 0;
  if (argv.includes('--release') || budget.release?.enforced) {
    const problems = [...checkRelease(scan, budget), ...deadClasses().map((c) => `dead class: ${c}`)];
    for (const p of problems) console.error(`release target: ${p}`);
    if (problems.length) failed = true;
    else console.log(`ui-check: release targets met (colour literals ${totals.color} < ${budget.release?.colorTotalBelow ?? 40})`);
  }
  if (failed) return 1;
  console.log('ui-check: within budget');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
