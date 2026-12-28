// The Dashboard ("Pulpit", 1.3.0): cards and pages that agents build. Pure model: types, limits, the lenient decoder of
// `<data>/dashboard/dashboard-v1.json` and the one function every change goes through. The Rust crate `unimux-dashboard`
// mirrors it. Refusal details stay English: agents read them through MCP.
import { parseChart } from './chartFormat';

export type OwnerKind = 'thread' | 'cell' | 'agent';
/**
 * A routine owns as a `thread` with this before its id: a run may be in a new thread or cell, and all of them go on with the
 * same cards and pages.
 */
export const ROUTINE_OWNER = 'routine:';
export type CardSize = 'small' | 'wide' | 'tall' | 'large' | 'full' | 'fullTall';

export const CARD_SIZES: readonly CardSize[] = ['small', 'wide', 'tall', 'large', 'full', 'fullTall'];
export const CARD_SPANS: Readonly<Record<CardSize, { cols: 1 | 2 | 4; rows: 1 | 2 | 4 }>> = {
  small: { cols: 1, rows: 1 },
  wide: { cols: 2, rows: 1 },
  tall: { cols: 1, rows: 2 },
  large: { cols: 2, rows: 2 },
  full: { cols: 4, rows: 2 },
  fullTall: { cols: 4, rows: 4 },
};
/** The most columns and rows of a card. */
export const CARD_SPAN_MAX = 4;
/** The columns and rows a card takes, 1 to 4 each. */
export type CardSpan = { cols: number; rows: number };

/** Character limits count Unicode code points, `pageBytes` counts UTF-8 bytes (the same on the Rust side). */
export const DASHBOARD_LIMITS = {
  cards: 60,
  pages: 30,
  title: 80,
  request: 500,
  chartSource: 20_000,
  markdown: 2_000,
  tableRows: 50,
  tableColumns: 12,
  tableCell: 200,
  statValue: 40,
  caption: 120,
  changeText: 40,
  label: 40,
  trendMin: 2,
  trendMax: 60,
  numbersMin: 2,
  numbersMax: 4,
  pageBytes: 524_288,
  argvItems: 32,
  argvItem: 4_096,
  minEverySeconds: 60,
  maxEverySeconds: 86_400,
} as const;

export type Scalar = string | number;
export type StatChange = { text: string; direction: 'up' | 'down' | 'flat'; tone: 'ok' | 'warning' | 'danger' | 'neutral' };
export type StatProgress = { value: number; max: number; shape: 'bar' | 'ring' };
export type NumberItem = { label: string; value: Scalar; caption?: string };

export type CardBody =
  | { kind: 'stat'; value: Scalar; caption?: string; change?: StatChange; trend?: number[]; progress?: StatProgress }
  | { kind: 'numbers'; items: NumberItem[] }
  | { kind: 'chart'; source: string }
  | { kind: 'table'; columns: string[]; rows: (Scalar | null)[][] }
  | { kind: 'text'; markdown: string };

export type RefreshSpec = { argv: string[]; everySeconds: number; parse: 'auto' | 'json' | 'text' };
export type RefreshFailKind = 'exit' | 'timeout' | 'output' | 'start' | 'consent';
export type LastRefresh = { at: number; ok: boolean; kind?: RefreshFailKind; message?: string };

export type Card = {
  id: string;
  ownerKind: OwnerKind;
  ownerId: string;
  projectId?: string;
  title: string;
  /** The user's words that asked for the card. */
  request: string;
  /** The named size closest to the card: all that a build without `cols` and `rows` knows. */
  size: CardSize;
  /** The columns and rows (1 to 4), both or none: only when no named size is the same. Read them with `cardSpan`. */
  cols?: number;
  rows?: number;
  /** 0-based order, equal to the index in `cards`. */
  position: number;
  body: CardBody;
  refresh?: RefreshSpec;
  refreshPaused?: boolean;
  failures?: number;
  updatedAt: number;
  lastRefresh?: LastRefresh;
  bodyFrom?: 'agent' | 'script';
};

export type PageKind = 'markdown' | 'html';
export type Page = {
  id: string;
  ownerKind: OwnerKind;
  ownerId: string;
  projectId?: string;
  title: string;
  kind: PageKind;
  content: string;
  main?: boolean;
  /** The dashboard revision that last changed `content`. */
  rev: number;
  updatedAt: number;
};

/** Why the dashboard is read-only; absent when only the fact is known. */
export type ReadOnlyCause = 'off' | 'newerVersion' | 'unreadable' | 'noBackup' | 'marked';

/** `readOnly`, `readOnlyCause` and `damaged` exist on the wire only, never in the file. */
export type Dashboard = { version: 1; revision: number; cards: Card[]; pages: Page[]; readOnly?: boolean; readOnlyCause?: ReadOnlyCause; damaged?: boolean };

export type RefusalCode = 'limit' | 'unknownCard' | 'size' | 'chart' | 'content' | 'refresh' | 'notOwner' | 'readOnly';
export type Refusal = { code: RefusalCode; detail: string };

export type Actor = { ownerKind: OwnerKind; ownerId: string; user: boolean; runner?: boolean };

/** A size by its name, by columns and rows, or both (columns and rows win). What is left out stays as it is. */
export type AskedSize = { size?: CardSize; cols?: number; rows?: number };

export type Change =
  | { kind: 'add'; id: string; projectId?: string; title: string; request: string; body: CardBody; position?: number } & AskedSize
  | { kind: 'update'; id: string; title?: string; request?: string; body?: CardBody } & AskedSize
  | { kind: 'move'; id: string; position: number }
  | { kind: 'resize'; id: string } & AskedSize
  | { kind: 'remove'; id: string }
  | { kind: 'setRefresh'; id: string; refresh: RefreshSpec | null }
  | { kind: 'pauseRefresh'; id: string; paused: boolean }
  | {
      kind: 'refreshResult';
      id: string;
      at: number;
      result: { ok: true; body: CardBody } | { ok: false; failKind: RefreshFailKind; message: string };
    }
  | { kind: 'pageCreate'; id: string; projectId?: string; title: string; pageKind: PageKind; content: string; main?: boolean }
  | { kind: 'pageUpdate'; id: string; title?: string; content?: string; main?: boolean }
  | { kind: 'pageRemove'; id: string };

/** What the window may ask for. */
export type UserChange =
  | { kind: 'move'; id: string; position: number }
  | { kind: 'resize'; id: string; cols: number; rows: number }
  | { kind: 'remove'; id: string }
  | { kind: 'pauseRefresh'; id: string; paused: boolean }
  | { kind: 'pageRemove'; id: string };

export type ApplyResult = { ok: true; dashboard: Dashboard } | { ok: false; refusal: Refusal };

/** The longest request of the user about a card or page, in characters. */
export const ASK_AGENT_MAX = 2000;
/** Where the owner of a card or page reads a request about it. */
export type AskTarget = { kind: 'cell'; cellId: string } | { kind: 'thread'; threadId: string } | { kind: 'agent'; agentRef: string; projectId: string };
/**
 * `prompt` is in the user's language and never holds the content of the card or page. `unknownCard` is also a page that is
 * gone, `empty` a request that is too long.
 */
export type AskAgentResult = { ok: true; target: AskTarget; prompt: string } | { ok: false; reason: 'unknownCard' | 'ownerGone' | 'agentModeOff' | 'empty' };

/** A file of a script as the consent dialog shows it: its text (only the start when `truncated`), nothing when it is no text. */
export type ConsentFile = { path: string; text: string; bytes: number; truncated: boolean; binary: boolean };

/** The message of an `output` failure whose script printed too much; any other one is an output the card cannot show. */
export const OUTPUT_TOO_LARGE = 'the script printed more than 64 KB';

/** A script of a routine or a workflow step; it needs the user's consent like the ones of the cards. */
export type ScriptRef = { argv: string[]; projectId: string };
/** What came of a `ScriptRef`. `message` says why it failed. */
export type ScriptOutcomeView = { ok: boolean; fail?: RefreshFailKind; stdout: string; message?: string; atMs: number };

/** The question before a script may run (`dashboard:consent`), or `done` when it no longer matters (the dialog drops it). */
export type ConsentRequest =
  | { id: string; done: true }
  | {
      id: string;
      done?: undefined;
      /** `card:<id>`, `routine:<id>` or `workflow:<workflowId>:<stepId>`. */
      subject: string;
      /** `changed`: the user allowed another content before. */
      reason: 'new' | 'changed';
      ownerLabel: string;
      cardId?: string;
      cardTitle?: string;
      everySeconds?: number;
      argv: string[];
      /** The absolute path of the program. */
      interpreter: string;
      projectRoot: string;
      files: ConsentFile[];
      /** The folders the command names, as it writes them, without any file that the consent covers. */
      uncoveredFolders: string[];
    };

/** One refresh script in the dialog of the Dashboard. */
export type ScriptInfo = {
  cardId: string;
  cardTitle: string;
  ownerKind: OwnerKind;
  ownerId: string;
  ownerLabel: string;
  /** Empty for a card without a project. */
  projectId: string;
  argv: string[];
  everySeconds: number;
  /** The refresh of this card, without the pause of everything. */
  paused: boolean;
  /** `pending`: never allowed, the question is open. `missing`: never allowed, nobody asks. `changed`: another content was allowed. */
  consent: 'allowed' | 'pending' | 'changed' | 'missing';
  lastRefresh?: LastRefresh;
  /** Null while nothing runs by itself: paused, or not allowed. */
  nextRunAt: number | null;
  /** The failed refreshes in a row. */
  failures: number;
};

/** "30 min", "1 godz.", "90 s" in the UI language. */
export function intervalText(seconds: number, language: string): string {
  const [value, unit] = seconds % 3600 === 0 ? [seconds / 3600, 'hour'] : seconds % 60 === 0 ? [seconds / 60, 'minute'] : [seconds, 'second'];
  return new Intl.NumberFormat(language, { style: 'unit', unit, unitDisplay: 'short' }).format(value);
}

/** window.mc.dashboard (contract 7.7). */
export interface DashboardApi {
  /** The whole dashboard; with the `dashboard` switch off an empty read-only one. */
  get(): Promise<Dashboard>;
  /** What the user may do with a card or a page; everything else is refused with `notOwner`. */
  userChange(change: UserChange): Promise<ApplyResult>;
  /**
   * Refreshes a card now. `ok` is false when nothing was started: the card or all scripts are paused, there is no refresh, it
   * cannot run, or the user has to allow the script first (then `dashboard:consent` asks).
   */
  refreshNow(cardId: string): Promise<{ ok: boolean }>;
  /** Every card with a refresh script, in the order of the dashboard. */
  scripts(): Promise<ScriptInfo[]>;
  /** Makes the prompt that asks the owner of a card or page to change it as `text` says; it sends nothing. */
  askAgent(id: string, text: string): Promise<AskAgentResult>;
  /** Answers a `dashboard:consent` question. Rejects when the consent could not be saved; the question is then still open. */
  answerConsent(id: string, allow: boolean): Promise<void>;
  /**
   * The address of an HTML page for a sandboxed frame; null for any other page or with the `htmlPages` switch off. `run`
   * (only after the user's click) gives a new address under which the page's scripts run, and ends the previous one.
   */
  pageUrl(pageId: string, run: boolean): Promise<string | null>;
}

export const emptyDashboard = (): Dashboard => ({ version: 1, revision: 0, cards: [], pages: [] });

export const cardSpan = (card: Pick<Card, 'size' | 'cols' | 'rows'>): CardSpan =>
  ({ cols: card.cols ?? CARD_SPANS[card.size].cols, rows: card.rows ?? CARD_SPANS[card.size].rows });

/** The named size with the fewest columns and rows of difference; of two equally close ones the first. */
export function nearestSize({ cols, rows }: CardSpan): CardSize {
  const away = (size: CardSize) => Math.abs(CARD_SPANS[size].cols - cols) + Math.abs(CARD_SPANS[size].rows - rows);
  return CARD_SIZES.reduce((best, size) => (away(size) < away(best) ? size : best));
}

/** Gives a card its size: the closest name, with the columns and rows beside it when the name does not say them. */
function setSpan(card: Card, span: CardSpan): void {
  card.size = nearestSize(span);
  delete card.cols;
  delete card.rows;
  const named = CARD_SPANS[card.size];
  if (named.cols !== span.cols || named.rows !== span.rows) Object.assign(card, { cols: span.cols, rows: span.rows });
}

export function userChangeToChange(c: UserChange): Change {
  switch (c.kind) {
    case 'move': return { kind: 'move', id: c.id, position: c.position };
    case 'resize': return { kind: 'resize', id: c.id, cols: c.cols, rows: c.rows };
    case 'remove': return { kind: 'remove', id: c.id };
    case 'pauseRefresh': return { kind: 'pauseRefresh', id: c.id, paused: c.paused };
    case 'pageRemove': return { kind: 'pageRemove', id: c.id };
  }
}

export const codePoints = (s: string): number => Array.from(s).length;
export const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length;

// ---- field checks -------------------------------------------------------------------------------------------------
// Shared by the decoder and `applyChange`. Each takes an untrusted value and returns a clean copy with known keys only,
// or throws `Refused`. An optional field that is null counts as absent.

class Refused extends Error {
  readonly code: RefusalCode;
  constructor(code: RefusalCode, detail: string) {
    super(detail);
    this.code = code;
  }
}

const L = DASHBOARD_LIMITS;
const OWNER_KINDS: readonly OwnerKind[] = ['thread', 'cell', 'agent'];
const DIRECTIONS: readonly StatChange['direction'][] = ['up', 'down', 'flat'];
const TONES: readonly StatChange['tone'][] = ['ok', 'warning', 'danger', 'neutral'];
const SHAPES: readonly StatProgress['shape'][] = ['bar', 'ring'];
const PARSE_MODES: readonly RefreshSpec['parse'][] = ['auto', 'json', 'text'];
const FAIL_KINDS: readonly RefreshFailKind[] = ['exit', 'timeout', 'output', 'start', 'consent'];
const BODY_FROM: readonly NonNullable<Card['bodyFrom']>[] = ['agent', 'script'];
const PAGE_KINDS: readonly PageKind[] = ['markdown', 'html'];

type Raw = Record<string, unknown>;
const isRecord = (v: unknown): v is Raw => !!v && typeof v === 'object' && !Array.isArray(v);
const absent = (v: unknown): v is null | undefined => v === undefined || v === null;

function record(v: unknown, name: string, code: RefusalCode = 'content'): Raw {
  if (!isRecord(v)) throw new Refused(code, `${name} must be an object`);
  return v;
}

function text(v: unknown, name: string, max: number, code: RefusalCode = 'content'): string {
  if (typeof v !== 'string') throw new Refused(code, `${name} must be text`);
  // A string never has more code points than UTF-16 units, so a short one needs no counting.
  if (v.length > max && codePoints(v) > max) throw new Refused(code, `${name} is longer than ${max} characters`);
  return v;
}

function oneOf<T extends string>(v: unknown, name: string, allowed: readonly T[], code: RefusalCode = 'content'): T {
  if (!(allowed as readonly unknown[]).includes(v)) throw new Refused(code, `${name} must be one of ${allowed.join(', ')}`);
  return v as T;
}

function finite(v: unknown, name: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Refused('content', `${name} must be a finite number`);
  return v;
}

function whole(v: unknown, name: string): number {
  if (!Number.isSafeInteger(v)) throw new Refused('content', `${name} must be a whole number`);
  return v as number;
}

function count(v: unknown, name: string): number {
  const n = whole(v, name);
  if (n < 0) throw new Refused('content', `${name} must not be negative`);
  return n;
}

function flag(v: unknown, name: string): boolean {
  if (typeof v !== 'boolean') throw new Refused('content', `${name} must be true or false`);
  return v;
}

function idText(v: unknown, name: string): string {
  if (typeof v !== 'string' || v === '') throw new Refused('content', `${name} must be a non-empty text`);
  return v;
}

function titleText(v: unknown): string {
  if (typeof v !== 'string') throw new Refused('content', 'title must be text');
  const title = v.trim();
  if (title === '') throw new Refused('content', 'title is empty');
  return text(title, 'title', L.title);
}

const scalar = (v: unknown, name: string, max: number): Scalar => (typeof v === 'string' ? text(v, name, max) : finite(v, name));
const requestText = (v: unknown): string => text(v, 'request', L.request);
const cardSize = (v: unknown): CardSize => oneOf(v, 'size', CARD_SIZES, 'size');
const isSpan = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= CARD_SPAN_MAX;

/** The span a change asks for; `now` is the one of the card, which a new card does not have. */
function askedSpan(change: AskedSize, now?: CardSpan): CardSpan {
  const base = absent(change.size) ? now : CARD_SPANS[cardSize(change.size)];
  const side = (key: 'cols' | 'rows'): number => {
    const v = absent(change[key]) ? base?.[key] : change[key];
    if (v === undefined) throw new Refused('size', 'give a size, or cols and rows');
    if (!isSpan(v)) throw new Refused('size', `${key} must be a whole number from 1 to ${CARD_SPAN_MAX}`);
    return v;
  };
  return { cols: side('cols'), rows: side('rows') };
}

function pageContent(v: unknown): string {
  if (typeof v !== 'string') throw new Refused('content', 'content must be text');
  if (v.length > L.pageBytes || utf8Bytes(v) > L.pageBytes) throw new Refused('content', `content is larger than ${L.pageBytes} bytes`);
  return v;
}

function statBody(raw: Raw): CardBody {
  const body: Extract<CardBody, { kind: 'stat' }> = { kind: 'stat', value: scalar(raw.value, 'value', L.statValue) };
  if (!absent(raw.caption)) body.caption = text(raw.caption, 'caption', L.caption);
  if (!absent(raw.change)) {
    const change = record(raw.change, 'change');
    body.change = {
      text: text(change.text, 'change.text', L.changeText),
      direction: oneOf(change.direction, 'change.direction', DIRECTIONS),
      tone: oneOf(change.tone, 'change.tone', TONES),
    };
  }
  if (!absent(raw.trend)) {
    if (!Array.isArray(raw.trend) || raw.trend.length < L.trendMin || raw.trend.length > L.trendMax) {
      throw new Refused('content', `trend must have ${L.trendMin} to ${L.trendMax} numbers`);
    }
    body.trend = raw.trend.map((v) => finite(v, 'trend value'));
  }
  if (!absent(raw.progress)) {
    const progress = record(raw.progress, 'progress');
    const value = finite(progress.value, 'progress.value');
    const max = finite(progress.max, 'progress.max');
    if (max <= 0) throw new Refused('content', 'progress.max must be above 0');
    if (value < 0 || value > max) throw new Refused('content', 'progress.value must be between 0 and progress.max');
    body.progress = { value, max, shape: oneOf(progress.shape, 'progress.shape', SHAPES) };
  }
  return body;
}

function numbersBody(raw: Raw): CardBody {
  if (!Array.isArray(raw.items) || raw.items.length < L.numbersMin || raw.items.length > L.numbersMax) {
    throw new Refused('content', `items must have ${L.numbersMin} to ${L.numbersMax} entries`);
  }
  const items = raw.items.map((entry): NumberItem => {
    const source = record(entry, 'item');
    const item: NumberItem = { label: text(source.label, 'item label', L.label), value: scalar(source.value, 'item value', L.statValue) };
    if (!absent(source.caption)) item.caption = text(source.caption, 'item caption', L.caption);
    return item;
  });
  return { kind: 'numbers', items };
}

function chartBody(raw: Raw): CardBody {
  const source = text(raw.source, 'chart source', L.chartSource, 'chart');
  const parsed = parseChart(source);
  if (!parsed.ok) throw new Refused('chart', parsed.error);
  return { kind: 'chart', source };
}

function tableBody(raw: Raw): CardBody {
  if (!Array.isArray(raw.columns) || raw.columns.length < 1 || raw.columns.length > L.tableColumns) {
    throw new Refused('content', `columns must have 1 to ${L.tableColumns} entries`);
  }
  const columns = raw.columns.map((name) => text(name, 'column name', L.tableCell));
  if (!Array.isArray(raw.rows) || raw.rows.length > L.tableRows) throw new Refused('content', `rows must be a list of at most ${L.tableRows} rows`);
  const rows = raw.rows.map((row: unknown) => {
    if (!Array.isArray(row) || row.length !== columns.length) throw new Refused('content', `every table row must have ${columns.length} cells`);
    return row.map((cell: unknown) => (cell === null ? null : scalar(cell, 'table cell', L.tableCell)));
  });
  return { kind: 'table', columns, rows };
}

function cardBody(v: unknown): CardBody {
  const raw = record(v, 'body');
  switch (raw.kind) {
    case 'stat': return statBody(raw);
    case 'numbers': return numbersBody(raw);
    case 'chart': return chartBody(raw);
    case 'table': return tableBody(raw);
    case 'text': return { kind: 'text', markdown: text(raw.markdown, 'markdown', L.markdown) };
    default: throw new Refused('content', 'body.kind must be one of stat, numbers, chart, table, text');
  }
}

function refreshSpec(v: unknown): RefreshSpec {
  const raw = record(v, 'refresh', 'refresh');
  if (!Array.isArray(raw.argv) || raw.argv.length < 1 || raw.argv.length > L.argvItems) {
    throw new Refused('refresh', `argv must have 1 to ${L.argvItems} entries`);
  }
  const argv = raw.argv.map((item) => text(item, 'argv entry', L.argvItem, 'refresh'));
  if (argv[0].trim() === '') throw new Refused('refresh', 'argv must start with a program');
  const everySeconds = raw.everySeconds;
  if (!Number.isInteger(everySeconds) || (everySeconds as number) < L.minEverySeconds || (everySeconds as number) > L.maxEverySeconds) {
    throw new Refused('refresh', `everySeconds must be a whole number from ${L.minEverySeconds} to ${L.maxEverySeconds}`);
  }
  return { argv, everySeconds: everySeconds as number, parse: oneOf(raw.parse, 'parse', PARSE_MODES, 'refresh') };
}

// ---- decoder ------------------------------------------------------------------------------------------------------

function lastRefresh(v: unknown): LastRefresh {
  const raw = record(v, 'lastRefresh');
  const last: LastRefresh = { at: whole(raw.at, 'lastRefresh.at'), ok: flag(raw.ok, 'lastRefresh.ok') };
  if (!absent(raw.kind)) last.kind = oneOf(raw.kind, 'lastRefresh.kind', FAIL_KINDS);
  if (!absent(raw.message)) last.message = text(raw.message, 'lastRefresh.message', Infinity);
  return last;
}

function decodeCard(v: unknown): Card {
  const raw = record(v, 'card');
  const card: Card = {
    id: idText(raw.id, 'id'),
    ownerKind: oneOf(raw.ownerKind, 'ownerKind', OWNER_KINDS),
    ownerId: idText(raw.ownerId, 'ownerId'),
    title: titleText(raw.title),
    request: requestText(raw.request),
    size: cardSize(raw.size),
    position: count(raw.position, 'position'),
    body: cardBody(raw.body),
    updatedAt: whole(raw.updatedAt, 'updatedAt'),
  };
  // Anything but two numbers from 1 to 4 leaves the named size.
  if (isSpan(raw.cols) && isSpan(raw.rows)) setSpan(card, { cols: raw.cols, rows: raw.rows });
  if (!absent(raw.projectId)) card.projectId = idText(raw.projectId, 'projectId');
  if (!absent(raw.refresh)) {
    card.refresh = refreshSpec(raw.refresh);
    if (card.projectId === undefined) throw new Refused('refresh', 'a refresh needs a card with a project');
  }
  if (!absent(raw.refreshPaused) && flag(raw.refreshPaused, 'refreshPaused')) card.refreshPaused = true;
  if (!absent(raw.failures)) card.failures = count(raw.failures, 'failures');
  if (!absent(raw.lastRefresh)) card.lastRefresh = lastRefresh(raw.lastRefresh);
  if (!absent(raw.bodyFrom)) card.bodyFrom = oneOf(raw.bodyFrom, 'bodyFrom', BODY_FROM);
  return card;
}

function decodePage(v: unknown): Page {
  const raw = record(v, 'page');
  const page: Page = {
    id: idText(raw.id, 'id'),
    ownerKind: oneOf(raw.ownerKind, 'ownerKind', OWNER_KINDS),
    ownerId: idText(raw.ownerId, 'ownerId'),
    title: titleText(raw.title),
    kind: oneOf(raw.kind, 'kind', PAGE_KINDS),
    content: pageContent(raw.content),
    rev: count(raw.rev, 'rev'),
    updatedAt: whole(raw.updatedAt, 'updatedAt'),
  };
  if (!absent(raw.projectId)) page.projectId = idText(raw.projectId, 'projectId');
  if (!absent(raw.main) && flag(raw.main, 'main')) page.main = true;
  return page;
}

/** The items that pass `decode`; an id seen before is dropped too. */
function decodeItems<T extends { id: string }>(raw: unknown, decode: (v: unknown) => T): T[] {
  const items: T[] = [];
  const seen = new Set<string>();
  for (const entry of Array.isArray(raw) ? raw : []) {
    try {
      const item = decode(entry);
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
    }
  }
  return items;
}

const renumber = (cards: readonly Card[]): Card[] => cards.map((card, position) => (card.position === position ? card : { ...card, position }));

function withoutMain(page: Page): Page {
  if (!page.main) return page;
  const copy = { ...page };
  delete copy.main;
  return copy;
}

/** Lenient: an item that fails validation is dropped, the rest stays. A newer version is read as well as it can be, read-only. */
export function decodeDashboard(raw: unknown): Dashboard {
  if (!isRecord(raw)) return emptyDashboard();
  const cards = decodeItems(raw.cards, decodeCard).sort((a, b) => a.position - b.position).slice(0, L.cards);
  const pages = decodeItems(raw.pages, decodePage).slice(0, L.pages);
  const mainPage = pages.find((page) => page.main);
  const dashboard: Dashboard = {
    version: 1,
    revision: Number.isSafeInteger(raw.revision) && (raw.revision as number) >= 0 ? (raw.revision as number) : 0,
    cards: renumber(cards),
    pages: pages.map((page) => (page === mainPage ? page : withoutMain(page))),
  };
  if (raw.readOnly === true || (typeof raw.version === 'number' && raw.version > 1)) dashboard.readOnly = true;
  if (raw.damaged === true) dashboard.damaged = true;
  return dashboard;
}

// ---- changes ------------------------------------------------------------------------------------------------------

type PageChange = Extract<Change, { kind: 'pageCreate' | 'pageUpdate' | 'pageRemove' }>;

/** The changes the user can make; everything else is an agent's work on its own cards and pages. */
const USER_KINDS: readonly Change['kind'][] = ['move', 'resize', 'remove', 'pauseRefresh', 'pageRemove'];

function checkActorKind(change: Change, actor: Actor): void {
  if (actor.runner) {
    if (change.kind !== 'refreshResult') throw new Refused('notOwner', 'the script runner only writes refresh results');
  } else if (change.kind === 'refreshResult') {
    throw new Refused('notOwner', 'only the script runner writes refresh results');
  } else if (actor.user && !USER_KINDS.includes(change.kind)) {
    throw new Refused('notOwner', 'only agents add and edit cards and pages');
  }
}

/** The index of a card or page this actor may change. */
function indexFor(items: readonly (Card | Page)[], noun: 'card' | 'page', id: string, actor: Actor): number {
  const index = items.findIndex((item) => item.id === id);
  if (index < 0) throw new Refused('unknownCard', `${noun} ${id} not found`);
  const item = items[index];
  if (!actor.user && !actor.runner && (item.ownerKind !== actor.ownerKind || item.ownerId !== actor.ownerId)) {
    throw new Refused('notOwner', `${noun} ${id} belongs to another agent`);
  }
  return index;
}

const insertAt = (cards: readonly Card[], card: Card, position: number): Card[] => {
  const at = Math.min(Math.max(position, 0), cards.length);
  return renumber([...cards.slice(0, at), card, ...cards.slice(at)]);
};

function addCard(cards: readonly Card[], change: Extract<Change, { kind: 'add' }>, actor: Actor, nowMs: number): Card[] {
  if (cards.length >= L.cards) throw new Refused('limit', `the dashboard already has ${L.cards} cards`);
  const id = idText(change.id, 'id');
  if (cards.some((card) => card.id === id)) throw new Refused('content', `card ${id} already exists`);
  const title = titleText(change.title);
  const request = requestText(change.request);
  const span = askedSpan(change);
  const card: Card = {
    id,
    ownerKind: actor.ownerKind,
    ownerId: actor.ownerId,
    title,
    request,
    size: nearestSize(span),
    position: cards.length,
    body: cardBody(change.body),
    updatedAt: nowMs,
    bodyFrom: 'agent',
  };
  setSpan(card, span);
  if (!absent(change.projectId)) card.projectId = idText(change.projectId, 'projectId');
  return insertAt(cards, card, absent(change.position) ? cards.length : whole(change.position, 'position'));
}

function changeCards(cards: readonly Card[], change: Exclude<Change, PageChange>, actor: Actor, nowMs: number): Card[] {
  if (change.kind === 'add') return addCard(cards, change, actor, nowMs);
  const index = indexFor(cards, 'card', change.id, actor);
  const card: Card = { ...cards[index], updatedAt: nowMs };
  const others = cards.filter((_, i) => i !== index);

  switch (change.kind) {
    case 'move': return insertAt(others, card, whole(change.position, 'position'));
    case 'remove': return renumber(others);
    case 'update':
      if (!absent(change.title)) card.title = titleText(change.title);
      if (!absent(change.request)) card.request = requestText(change.request);
      setSpan(card, askedSpan(change, cardSpan(card)));
      if (!absent(change.body)) {
        card.body = cardBody(change.body);
        card.bodyFrom = 'agent';
      }
      break;
    case 'resize':
      if (absent(change.size) && absent(change.cols) && absent(change.rows)) throw new Refused('size', 'give a size, or cols and rows');
      setSpan(card, askedSpan(change, cardSpan(card)));
      break;
    case 'setRefresh':
      delete card.lastRefresh;
      if (change.refresh === null) {
        delete card.refresh;
        delete card.refreshPaused;
        delete card.failures;
      } else {
        // A pause set by the user outlives a new spec.
        card.refresh = refreshSpec(change.refresh);
        if (card.projectId === undefined) throw new Refused('refresh', 'a refresh needs a card with a project');
        card.failures = 0;
      }
      break;
    case 'pauseRefresh':
      if (flag(change.paused, 'paused')) card.refreshPaused = true;
      else delete card.refreshPaused;
      break;
    case 'refreshResult': {
      if (!card.refresh) throw new Refused('refresh', `card ${card.id} has no refresh`);
      const at = whole(change.at, 'at');
      if (change.result.ok) {
        const body = cardBody(change.result.body);
        if (body.kind !== card.body.kind) throw new Refused('content', `the script returned ${body.kind}, the card shows ${card.body.kind}`);
        card.body = body;
        card.bodyFrom = 'script';
        card.failures = 0;
        card.lastRefresh = { at, ok: true };
      } else {
        card.failures = (card.failures ?? 0) + 1;
        card.lastRefresh = {
          at,
          ok: false,
          kind: oneOf(change.result.failKind, 'failKind', FAIL_KINDS),
          message: text(change.result.message, 'message', Infinity),
        };
      }
      break;
    }
    default: throw new Refused('content', 'unknown change kind');
  }
  return cards.map((c, i) => (i === index ? card : c));
}

function changePages(pages: readonly Page[], change: PageChange, actor: Actor, nowMs: number, revision: number): Page[] {
  if (change.kind === 'pageCreate') {
    if (pages.length >= L.pages) throw new Refused('limit', `the dashboard already has ${L.pages} pages`);
    const id = idText(change.id, 'id');
    if (pages.some((page) => page.id === id)) throw new Refused('content', `page ${id} already exists`);
    const page: Page = {
      id,
      ownerKind: actor.ownerKind,
      ownerId: actor.ownerId,
      title: titleText(change.title),
      kind: oneOf(change.pageKind, 'pageKind', PAGE_KINDS),
      content: pageContent(change.content),
      rev: revision,
      updatedAt: nowMs,
    };
    if (!absent(change.projectId)) page.projectId = idText(change.projectId, 'projectId');
    if (absent(change.main) || !flag(change.main, 'main')) return [...pages, page];
    return [...pages.map(withoutMain), { ...page, main: true }];
  }

  const index = indexFor(pages, 'page', change.id, actor);
  if (change.kind === 'pageRemove') return pages.filter((_, i) => i !== index);

  let page: Page = { ...pages[index], updatedAt: nowMs };
  if (!absent(change.title)) page.title = titleText(change.title);
  if (!absent(change.content)) {
    const content = pageContent(change.content);
    if (content !== page.content) {
      page.content = content;
      page.rev = revision;
    }
  }
  let rest = pages;
  if (!absent(change.main)) {
    page = withoutMain(page);
    if (flag(change.main, 'main')) {
      page.main = true;
      rest = pages.map(withoutMain);
    }
  }
  return rest.map((p, i) => (i === index ? page : p));
}

/** The only way the Dashboard changes. Never touches `snapshot`; an accepted change raises `revision` by 1. */
export function applyChange(snapshot: Dashboard, change: Change, actor: Actor, nowMs: number): ApplyResult {
  try {
    if (snapshot.readOnly) throw new Refused('readOnly', 'the dashboard is read-only');
    checkActorKind(change, actor);
    const revision = snapshot.revision + 1;
    if (change.kind === 'pageCreate' || change.kind === 'pageUpdate' || change.kind === 'pageRemove') {
      return { ok: true, dashboard: { ...snapshot, revision, pages: changePages(snapshot.pages, change, actor, nowMs, revision) } };
    }
    return { ok: true, dashboard: { ...snapshot, revision, cards: changeCards(snapshot.cards, change, actor, nowMs) } };
  } catch (e) {
    if (e instanceof Refused) return { ok: false, refusal: { code: e.code, detail: e.message } };
    throw e;
  }
}
