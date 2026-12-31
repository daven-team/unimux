/**
 * What the pages of the dock and the island share: the outline, faces, marks and the words to Rust. Plain DOM without React,
 * without the bridge and without texts of its own, so a page stays small: every text comes ready in its view.
 */
import { facesIn, makeFace, type FaceNode } from '../agent/faceMoves';
import { MARK_BOX, MARK_COLORS, MARK_PARTS, markOf, type AppState, type MarkKind } from '../../../shared/stateMarks';
import type { DeskFace, DeskPost, DeskSign, Doing } from '../../../shared/desk';
import { DOINGS, stateOf } from './signs';
import '../theme/fonts.css';
import '../theme/tokens.css';
import './surface.css';

interface Host {
  postMessage(word: unknown): void;
  addEventListener(type: 'message', heard: (event: { data: unknown }) => void): void;
}

const host = (window as { chrome?: { webview?: Host } }).chrome?.webview;

/** Says one of the words of the page (`DockWord`, `IslandWord`). */
export const say = <Word>(word: Word): void => host?.postMessage(word);

/** Out of sight, or on its way there. It comes with a view and goes with the word of Rust, always the same way (surface.css). */
const AWAY = 'is-away';
document.body.classList.add(AWAY);

/** So long a page waits at most for the shape it asked for before it comes. */
const LATE_MS = 120;

/**
 * Draws every view Rust sends, on its outline. `draw` answers false while that is the shape of something else: nobody sees the
 * page before it has its own. `before`: what the outline needs before it takes its new path.
 */
export function listen<View>(event: DeskPost<View>['event'], draw: (view: View, post: DeskPost<View>) => boolean | void, before?: (post: DeskPost<View>, view: View) => void): void {
  // The island draws its shape by itself.
  const outline = document.querySelector('#shape path');
  let late: number | undefined;
  const come = (): void => {
    window.clearTimeout(late);
    late = undefined;
    void document.body.offsetWidth;
    document.body.classList.remove('is-new', AWAY);
  };
  host?.addEventListener('message', ({ data }) => {
    const post = data as DeskPost<View>;
    const { classList } = document.body;
    if (post.event === 'desk:leave') {
      window.clearTimeout(late);
      late = undefined;
      classList.add(AWAY);
    }
    if (post.event !== event || !post.view) return;
    letMove(post.movingFaces !== false);
    // Nobody saw the shape it had before: it comes in its new one.
    const comes = classList.contains(AWAY);
    classList.toggle('is-new', comes);
    before?.(post, post.view);
    outline?.setAttribute('d', post.path);
    const isWhole = draw(post.view, post) !== false;
    for (const [place, own] of faces) {
      if (own.node.isConnected) continue;
      own.end();
      faces.delete(place);
    }
    if (!comes) return;
    if (isWhole) come();
    else late ??= window.setTimeout(come, LATE_MS);
  });
  say({ what: 'ready' });
}

export function el<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[Tag] {
  const node = document.createElement(tag);
  node.className = className;
  node.append(...children);
  return node;
}

/** One of our own drawings; never a text from outside. */
function picture(className: string, svg: string): HTMLElement {
  const node = el('span', className);
  node.innerHTML = svg;
  return node;
}

// ---- faces ----

// The pages of the desktop have an origin of their own, with the pictures beside them.
facesIn('./');

/** The faces on the page, by the place each stands in. */
const faces = new Map<string, FaceNode>();

/** The user lets faces move. */
let movesFaces = true;

function freshFace(): FaceNode {
  const own = makeFace({ pace: 3, moves: movesFaces });
  own.node.classList.add('face');
  return own;
}

/** Another word of the user counts at once for the faces that are there, though their view may be the same. */
function letMove(may: boolean): void {
  if (may === movesFaces) return;
  movesFaces = may;
  faces.forEach((one) => one.setMoving(may));
}

/** The face in a place, whose view may be drawn anew around it: it stays the same element. */
export function face(place: string, { face: id, color, mood, sign }: DeskFace, size: number): HTMLElement {
  const own = faces.get(place) ?? freshFace();
  faces.set(place, own);
  own.show({ face: id, color, life: sign === 'think' && mood === 'working' ? 'thinking' : mood }, size);
  return own.node;
}

const glyph = (kind: MarkKind): string => {
  const paths = MARK_PARTS[kind].map(({ d, line, ink }) => {
    const color = `var(${ink ? '--text-on-accent' : MARK_COLORS[kind]})`;
    return line
      ? `<path d="${d}" fill="none" stroke="${color}" stroke-width="${line}" stroke-linecap="round" stroke-linejoin="round"/>`
      : `<path d="${d}" fill="${color}"/>`;
  });
  return `<svg viewBox="0 0 ${MARK_BOX} ${MARK_BOX}" width="100%" height="100%">${paths.join('')}</svg>`;
};

/** The mark of a state, or null for one that has nothing to say. Nothing on the desktop turns or fades. */
export function mark(state: AppState, count?: number): HTMLElement | null {
  const kind = markOf(state, 'desk');
  if (kind === null || (kind === 'count' && !count)) return null;
  if (kind === 'count') return el('span', 'mark count', count! > 9 ? '9+' : String(count));
  return picture('mark', glyph(kind));
}

/** What an agent does or how it stands, beside its face and never on it. Whoever draws it says it in words too. */
export function sign(kind: DeskSign): HTMLElement {
  const state = stateOf(kind);
  if (state) return picture('sign', glyph(state));
  const { box, d, line = 1.5 * box / 16 } = DOINGS[kind as Doing];
  return picture('sign', `<svg viewBox="0 0 ${box} ${box}" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="${line}" stroke-linecap="round" stroke-linejoin="round">${d.map((one) => `<path d="${one}"/>`).join('')}</svg>`);
}

/** A button that never takes the keyboard: the window cannot have it. */
export function button(className: string, label: string, onClick: () => void, ...children: (Node | string)[]): HTMLElement {
  const node = el('button', className, ...children);
  node.type = 'button';
  node.setAttribute('aria-label', label);
  node.addEventListener('click', onClick);
  return node;
}

/** Tells when the pointer comes to the panel and leaves it. */
export function watchPointer(): void {
  const root = document.documentElement;
  root.addEventListener('mouseenter', () => say({ what: 'hover', on: true }));
  root.addEventListener('mouseleave', () => say({ what: 'hover', on: false }));
}

document.addEventListener('contextmenu', (event) => event.preventDefault());
document.addEventListener('dragstart', (event) => event.preventDefault());
