/**
 * The dock: one face for each agent, a mark on it when there is something to say, and the plus. Rust sends whole views; what is
 * there already stays the same element, so a face under the pointer keeps its name and its click when another one changes.
 */
import type { DeskDock, DeskPost, DeskSeat, DockWord } from '../../../shared/desk';
import { run } from './reveal';
import { button, el, face, listen, mark, say, watchPointer } from './surface';
import { tips } from './tip';
import './dock.css';

const FACE_PX = 40;
/** A place on the dock, and how far the dock stands behind the edge while one face looks out (`desk/life.rs`). */
const SEAT_PX = 48;
const PEEK_AWAY_PX = 24;
const WIDTH_PX = 56;
/** The panel of a chat beside it (`desk/joined.rs`), and as long as the window keeps it on the way back (`desk/cuts.rs`). */
const PANEL_PX = 380;
const GROWS_MS = 160;
/** So far the pointer goes before a click becomes a pull. */
const PULL_PX = 4;

const tell = (word: DockWord): void => say(word);
const panel = document.getElementById('panel')!;
const root = document.getElementById('view')!;
const note = document.getElementById('note')!;
const outline = document.querySelector('#shape path')!;
const side = document.getElementById('side')!;
const sidePath = side.querySelector('path')!;
const tip = tips(document.getElementById('tip')!, root, () => mode === 'out' && !hadChat && note.hidden && !pull?.isMoving);

// ---- what stands on it ----

function drawing(d: string): SVGElement {
  const picture = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  picture.setAttribute('viewBox', '0 0 16 16');
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  line.setAttribute('d', d);
  picture.append(line);
  return picture as SVGElement;
}
const PLUS = 'M8 3V13M3 8H13';
const TERMINAL = 'M3 4.5L6.5 8L3 11.5M8.5 11.5H13';
const DOTS = 'M3.5 8H3.51M8 8H8.01M12.5 8H12.51';

function provider(id: string): HTMLElement {
  const light = document.createElement('source');
  light.media = '(prefers-color-scheme: light)';
  light.srcset = `./provider-${id}-light.svg`;
  const mark = document.createElement('img');
  mark.src = `./provider-${id}.svg`;
  mark.alt = '';
  const own = el('picture', 'provider', light, mark);
  mark.addEventListener('error', () => own.remove());
  return own;
}

/** The nodes by the key of their place, and the text their view had. */
const nodes = new Map<string, { node: HTMLElement; drawn: string }>();

/** The node of a place: made once, filled again only when its view says something else. */
function place(key: string, make: () => HTMLElement, label: string, view: unknown, fill: () => (Node | string | null)[]): HTMLElement {
  let own = nodes.get(key);
  if (!own) nodes.set(key, own = { node: make(), drawn: '' });
  const drawn = JSON.stringify([label, view]);
  if (own.drawn !== drawn) {
    own.drawn = drawn;
    if (label) own.node.setAttribute('aria-label', label);
    own.node.replaceChildren(el('span', 'picture', ...fill().filter((part) => part !== null)));
  }
  return own.node;
}

function seat(view: DeskSeat): HTMLElement {
  const make = (): HTMLElement => {
    const node = button('seat', view.label, () => tell({ what: 'open', key: view.key }));
    node.setAttribute('data-testid', 'desk-seat');
    node.dataset.key = view.key;
    node.addEventListener('contextmenu', () => tell({ what: 'menu', key: view.key }));
    return node;
  };
  const node = place(`seat ${view.key}`, make, view.label, view, () => [
    face(view.key, view, FACE_PX), view.provider ? provider(view.provider) : null, mark(view.state, view.count),
  ]);
  node.dataset.state = view.state;
  node.toggleAttribute('data-pinned', view.pinned === true);
  return node;
}

interface Tool { testId: string; label: string; word: DockWord; view?: unknown; fill(): (Node | string | null)[] }

const tool = ({ testId, label, word, view = null, fill }: Tool): HTMLElement =>
  place(testId, () => {
    const node = button(`tool ${word.what}`, label, () => tell(word));
    node.setAttribute('data-testid', testId);
    return node;
  }, label, view, fill);

function parts({ seats, more, terminals, labels }: DeskDock): HTMLElement[] {
  const pinned = seats.filter((one) => one.pinned).length;
  const all = seats.map(seat);
  const cells = terminals && tool({
    testId: 'desk-terminals', label: terminals.label, word: { what: 'terminals' }, view: terminals,
    fill: () => [drawing(TERMINAL), terminals.waiting ? mark('question') : terminals.working ? mark('working') : null],
  });
  if (more) all.push(tool({ testId: 'desk-more', label: labels.more ?? `+${more}`, word: { what: 'more' }, view: more, fill: () => [`+${more}`] }));
  if (cells) all.push(cells);
  // Rust leaves the room for the line by the same rule (`DockView::line`).
  if (pinned > 0 && (pinned < seats.length || cells)) all.splice(pinned, 0, place('line', () => el('span', 'line'), '', null, () => []));
  return [
    place('grip', () => el('span', 'grip'), '', null, () => []),
    ...all,
    tool({ testId: 'desk-new', label: labels.plus, word: { what: 'new' }, fill: () => [drawing(PLUS)] }),
    tool({ testId: 'desk-menu', label: labels.menu, word: { what: 'menu' }, fill: () => [drawing(DOTS)] }),
  ];
}

/** Puts the nodes in their order and moves only those that stand elsewhere. */
function arrange(all: readonly HTMLElement[]): void {
  for (const [key, { node }] of nodes) {
    if (all.includes(node)) continue;
    node.remove();
    nodes.delete(key);
  }
  all.forEach((node, at) => {
    if (root.children[at] !== node) root.insertBefore(node, root.children[at] ?? null);
  });
}

// ---- in and out of the edge ----

type Mode = 'out' | 'leaving' | 'handle' | 'peek';
let mode: Mode | null = null;

/** The part of the window that is the dock: a chat beside it may reach higher and lower. */
let strip = { top: 0, height: 0 };

function layOut({ strip: next }: DeskPost<DeskDock>): void {
  if (!next) return;
  strip = next;
  root.style.top = `${strip.top}px`;
  root.style.height = `${strip.height}px`;
  note.style.top = `${strip.top + strip.height / 2}px`;
}

let hadChat = false;
let growing: Animation | null = null;

/**
 * The panel of a chat comes out from behind the dock and goes back there. On the way it is a picture of its own beside the dock,
 * which the compositor moves; every other change of the outline is there at once.
 */
function grow({ path }: DeskPost<DeskDock>, view: DeskDock): void {
  const hasChat = view.open !== undefined;
  if (hasChat === hadChat) {
    if (hasChat) sidePath.setAttribute('d', path);
    return;
  }
  hadChat = hasChat;
  growing?.cancel();
  sidePath.setAttribute('d', hasChat ? path : outline.getAttribute('d') ?? '');
  side.hidden = false;
  document.body.classList.add('is-growing');
  const behind = { transform: `translateX(${view.edge === 'left' ? -PANEL_PX : PANEL_PX}px)` };
  const there = { transform: 'none' };
  const mine = run(side.firstElementChild!, hasChat ? [behind, there] : [there, behind], { duration: GROWS_MS, fill: 'forwards' });
  const isThere = (): void => {
    if (growing !== mine) return;
    growing = null;
    side.hidden = true;
    document.body.classList.remove('is-growing');
    mine?.cancel();
  };
  growing = mine;
  if (mine) mine.onfinish = isThere;
  else isThere();
}

const modeOf = (view: DeskDock): Mode => (view.leaving ? 'leaving' : !view.tucked ? 'out' : view.peek ? 'peek' : 'handle');

/** The panel moved behind the edge. */
function moveTo(away: number): void {
  const inward = document.body.classList.contains('is-left') ? -away : away;
  panel.style.transform = away ? `translateX(${inward}px)` : '';
}

/** Goes to the place of `next` in one movement; Rust cuts the window once it has ended and before the next one begins. */
function slide(next: Mode): void {
  const before = mode;
  mode = next;
  document.body.dataset.mode = next;
  if (before === next) return;
  if (next === 'leaving') return moveTo(WIDTH_PX);
  if (before !== 'leaving' || next !== 'out') {
    // It begins where the last picture stood.
    panel.classList.add('is-still');
    moveTo(next === 'peek' ? WIDTH_PX - PEEK_AWAY_PX : next !== 'out' ? 0 : before === 'peek' ? PEEK_AWAY_PX : WIDTH_PX);
    void panel.offsetWidth;
    panel.classList.remove('is-still');
  }
  moveTo(0);
}

// ---- the line beside it ----

function drawNote(view: DeskDock['note']): void {
  note.hidden = !view;
  note.classList.toggle('is-alone', view?.alone === true);
  if (!view) return;
  note.replaceChildren(el('p', '', view.text));
  if (!view.hide) return;
  const hide = button('hide', view.hide, () => tell({ what: 'hide' }), view.hide);
  hide.setAttribute('data-testid', 'desk-hide');
  note.append(hide);
}

// ---- pulling ----

interface Pull {
  x: number;
  y: number;
  seat: HTMLElement | null;
  /** It is no click any more. */
  isMoving: boolean;
}
let pull: Pull | null = null;
/** The click that ends a pull opens nothing. */
let isPullOver = false;
let last: DeskDock | null = null;
/** A view that came while a face was in the hand. */
let isLate = false;

const pinnedNodes = (): HTMLElement[] => [...root.querySelectorAll<HTMLElement>('.seat[data-pinned]')];

/** Where the face in the hand would go, and the others out of its way. */
function sort(node: HTMLElement, dy: number): number {
  const all = pinnedNodes();
  const from = all.indexOf(node);
  const shift = Math.max(-from * SEAT_PX, Math.min((all.length - 1 - from) * SEAT_PX, dy));
  const to = from + Math.round(shift / SEAT_PX);
  all.forEach((other, at) => {
    const gives = at > from && at <= to ? -SEAT_PX : at < from && at >= to ? SEAT_PX : 0;
    other.style.transform = other === node ? `translateY(${shift}px)` : gives ? `translateY(${gives}px)` : '';
  });
  return to;
}

function letGo(event: PointerEvent | null): void {
  const held = pull;
  pull = null;
  if (!held?.isMoving) return;
  isPullOver = event !== null;
  document.body.classList.remove('is-pulled');
  if (held.seat) {
    const from = pinnedNodes().indexOf(held.seat);
    const to = event ? sort(held.seat, event.clientY - held.y) : from;
    held.seat.classList.remove('is-held');
    root.classList.remove('is-sorted');
    for (const node of pinnedNodes()) node.style.transform = '';
    if (to !== from) {
      const others = pinnedNodes().filter((node) => node !== held.seat);
      root.insertBefore(held.seat, others[to] ?? others.at(-1)?.nextSibling ?? null);
      tell({ what: 'move', key: held.seat.dataset.key!, to });
      isLate = false;
    }
  }
  if (isLate && last) draw(last);
}

root.addEventListener('pointerdown', (event) => {
  isPullOver = false;
  if (event.button !== 0 || mode !== 'out') return;
  pull = { x: event.clientX, y: event.clientY, seat: (event.target as Element).closest<HTMLElement>('.seat'), isMoving: false };
});
document.addEventListener('pointermove', (event) => {
  if (!pull) return;
  const dy = event.clientY - pull.y;
  if (!pull.isMoving) {
    if (Math.hypot(event.clientX - pull.x, dy) < PULL_PX) return;
    // A visitor has no place to keep.
    if (pull.seat && !pull.seat.hasAttribute('data-pinned')) return;
    pull.isMoving = true;
    root.setPointerCapture(event.pointerId);
    document.body.classList.add('is-pulled');
    if (!pull.seat) tell({ what: 'drag' });
    pull.seat?.classList.add('is-held');
    root.classList.toggle('is-sorted', pull.seat !== null);
  }
  if (pull.seat) sort(pull.seat, dy);
});
document.addEventListener('pointerup', letGo);
document.addEventListener('pointercancel', () => letGo(null));
root.addEventListener('click', (event) => {
  if (!isPullOver) return;
  isPullOver = false;
  event.stopPropagation();
}, true);

// ---- a view ----

/** The seat whose chat is open is lit. */
function markOpen({ open }: DeskDock): void {
  const own = nodes.get(open === 'new' ? 'desk-new' : `seat ${open}`)?.node;
  for (const { node } of nodes.values()) node.toggleAttribute('data-open', node === own);
}

function draw(view: DeskDock): void {
  last = view;
  isLate = pull?.isMoving === true && pull.seat !== null;
  if (isLate) return;
  document.body.classList.toggle('is-left', view.edge === 'left');
  root.hidden = view.note?.alone === true;
  document.body.classList.toggle('is-gone', root.hidden);
  if (!root.hidden) arrange(parts(view));
  markOpen(view);
  const seatNode = nodes.get(view.peek === 'terminals' ? 'desk-terminals' : `seat ${view.peek}`)?.node ?? null;
  for (const { node } of nodes.values()) node.toggleAttribute('data-peeking', node === seatNode);
  slide(modeOf(view));
  drawNote(view.note);
  tip.follow();
}

listen<DeskDock>('desk:dock', draw, (post, view) => { layOut(post); grow(post, view); });
root.addEventListener('contextmenu', (event) => {
  if (!(event.target as Element).closest('.seat')) tell({ what: 'menu' });
});
watchPointer();
