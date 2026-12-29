/**
 * What the pages of the dock and the island share: the outline, faces, marks and the words to Rust. Plain DOM without React,
 * without the bridge and without texts of its own, so a page stays small: every text comes ready in its view.
 */
import { facePicture, plainFace, type FaceMood } from '../../../shared/agentFaces';
import { MARK_BOX, MARK_COLORS, MARK_PARTS, markOf, type AppState, type MarkKind } from '../../../shared/stateMarks';
import type { DeskFace, DeskPost } from '../../../shared/desk';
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

/** Draws every view Rust sends, on its outline. `before`: what the outline needs before it takes its new path. */
export function listen<View>(event: DeskPost<View>['event'], draw: (view: View, post: DeskPost<View>) => void, before?: (post: DeskPost<View>, view: View) => void): void {
  const outline = document.querySelector('#shape path')!;
  host?.addEventListener('message', ({ data }) => {
    const post = data as DeskPost<View>;
    if (post.event !== event || !post.view) return;
    before?.(post, post.view);
    outline.setAttribute('d', post.path);
    draw(post.view, post);
    for (const [place, { node }] of faces) if (!node.isConnected) faces.delete(place);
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

/** The faces on the page, by the place each stands in. */
const faces = new Map<string, { node: HTMLElement; src: string; mood: FaceMood }>();

const HOP_MS = 130;
const HOPS: readonly FaceMood[] = ['waiting', 'done'];

/** Up, and down again: once, when it starts to need the user or is done. */
function hop(node: HTMLElement): void {
  // From where it stands now, also when it was put into another part of the page just before.
  void node.offsetWidth;
  node.classList.add('is-up');
  setTimeout(() => node.classList.remove('is-up'), HOP_MS);
}

/**
 * The face in a place, whose view may be drawn anew around it: it stays the same element, and another picture of it comes only
 * once it can be drawn, so there is no moment without a face.
 */
export function face(place: string, view: DeskFace, size: number): HTMLElement {
  const src = `./${facePicture(view)}`;
  const make = (): HTMLImageElement => {
    const image = new Image(size, size);
    image.alt = '';
    image.decoding = 'sync';
    image.src = src;
    return image;
  };
  const was = faces.get(place);
  const own = { node: was?.node ?? el('span', 'face'), src, mood: view.mood };
  faces.set(place, own);
  if (!was) {
    const first = make();
    first.onerror = () => { first.onerror = null; first.src = plainFace(view.color); };
    own.node.append(first);
    return own.node;
  }
  const shown = own.node.firstElementChild as HTMLImageElement;
  [shown.width, shown.height] = [size, size];
  if (was.src === src) return own.node;
  const next = make();
  const swap = (): void => {
    // Another view may have come meanwhile.
    if (faces.get(place)?.src !== src) return;
    const { width, height } = own.node.firstElementChild as HTMLImageElement;
    [next.width, next.height] = [width, height];
    own.node.replaceChildren(next);
    if (was.mood !== view.mood && HOPS.includes(view.mood)) hop(own.node);
  };
  // One that does not come leaves the face that is there; the next view asks for it again.
  void next.decode().then(swap, () => { if (next.naturalWidth > 0) swap(); else own.src = ''; });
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
