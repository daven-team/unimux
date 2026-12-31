/** The island: a small pill at rest or with one line of news, and the card it opens to under the pointer. */
import type { DeskFace, IslandButton, IslandCard, IslandRow, IslandView, IslandWord } from '../../../shared/desk';
import logo from '../../../../resources/icon-64.png';
import { reveal, run } from './reveal';
import { button, el, face, listen, mark, say, sign } from './surface';
import './island.css';

const tell = (word: IslandWord): void => say(word);
const root = document.getElementById('view')!;
const shape = document.getElementById('shape')!;
const showBox = reveal(shape, document.getElementById('end')!, root);

/** Who already has a face in the view that is drawn: the same agent may be in it twice. */
let placed: string[] = [];
function faceOf(one: DeskFace, size: number): HTMLElement {
  const who = `${one.face} ${one.color}`;
  placed.push(who);
  return face(`${who} ${placed.filter((other) => other === who).length}`, one, size);
}

const signed = (one: DeskFace, size: number): HTMLElement => {
  const node = faceOf(one, size);
  if (!one.sign) return node;
  const pair = el('span', 'who', node, sign(one.sign));
  pair.setAttribute('data-testid', 'desk-signed');
  return pair;
};

const faces = (view: IslandView, size: number): HTMLElement => {
  const node = el('span', view.faces.some((one) => one.sign) ? 'faces has-signs' : 'faces', ...view.faces.map((one) => signed(one, size)));
  // Of news with a name it stands at the end.
  if (view.more && !view.title) node.append(el('span', 'quiet', `+${view.more}`));
  return node;
};

const own = (): HTMLElement => {
  const node = el('img', 'logo');
  node.src = logo;
  node.alt = '';
  return node;
};

/** The parts of a view that are there. */
const some = (...nodes: (Node | null | undefined | false | '')[]): Node[] => nodes.filter((node): node is Node => Boolean(node));

const more = (label: string): HTMLElement => {
  const node = button('more', label, () => tell({ what: 'menu' }), el('span', 'dots'));
  node.setAttribute('data-testid', 'desk-more');
  return node;
};

/** Answers nobody read. Whoever draws it says it in words too. */
const unread = (count: number | undefined): HTMLElement | null => (count ? mark('done', count) : null);

function pill(view: IslandView): HTMLElement {
  const { title, word, state, kind } = view;
  // Without words it is ours: the mark of unimux says whose faces they are.
  const parts = some(
    (!title || kind === 'rest' || kind === 'control') && own(),
    view.faces.length > 0 && faces(view, 20),
    unread(view.count),
    // A face has it beside it; a workflow has none.
    state && !view.faces.some((one) => one.sign) && mark(state),
    title && el('span', word ? 'title' : 'title is-whole', title),
    word && el('span', 'word quiet', word),
    title && view.more > 0 && el('span', 'of quiet', `+${view.more}`),
  );
  const label = view.label ?? [title, word].filter(Boolean).join(', ');
  const node = button('pill', label, () => tell({ what: 'open' }), ...parts);
  node.setAttribute('data-testid', 'desk-pill');
  // A line of its own, of a switch, and the end of a limit with its date: as wide as it needs.
  node.classList.toggle('is-notice', kind === 'control' || kind === 'limit' || kind === 'rest' && title !== '');
  if (kind === 'control') {
    node.setAttribute('data-testid', 'control-pill');
    if (!view.stop) return node;
    const { label: stop, key } = view.stop;
    const end = button('stop', key ? `${stop} (${key})` : stop, () => tell({ what: 'stop' }), ...some(el('strong', '', stop), key && el('span', 'quiet', key)));
    end.setAttribute('data-testid', 'control-stop');
    return el('div', 'with-stop', node, end);
  }
  return node;
}

function answer(card: IslandCard, { n, label, hint, kind }: IslandButton): HTMLElement {
  const children = kind === 'choice' ? some(el('span', 'label', label), hint && el('span', 'quiet', hint)) : [label];
  const className = { allow: 'answer is-allow', deny: 'answer is-deny', show: 'answer', choice: 'choice' }[kind];
  const node = button(className, hint ? `${label}: ${hint}` : label, () => tell({ what: 'click', ticket: card.ticket, n }), ...children);
  const mayAnswer = kind === 'show' || card.state === 'open' || card.state === 'failed';
  node.toggleAttribute('disabled', !mayAnswer);
  node.setAttribute('data-testid', 'desk-answer');
  node.dataset.kind = kind;
  return node;
}

function request(card: IslandCard): Node[] {
  const choices = card.buttons.filter(({ kind }) => kind === 'choice');
  const rest = card.buttons.filter(({ kind }) => kind !== 'choice');
  const text = card.text && el('p', card.mono ? 'text is-code' : 'text', card.text);
  if (text) text.setAttribute('data-testid', 'desk-text');
  const foot = some(card.says && el('span', 'says quiet', card.says), ...rest.map((one) => answer(card, one)));
  return some(
    card.lead && el('p', 'lead', card.lead),
    text,
    card.note && el('p', 'note quiet', card.note),
    choices.length > 0 && el('div', 'choices', ...choices.map((one) => answer(card, one))),
    foot.length > 0 && el('footer', 'answers', ...foot),
  );
}

function line({ row, face: one, title, line: text, word, count, stop }: IslandRow): HTMLElement {
  const parts = some(one && faceOf(one, 24), el('span', 'title', title), text && el('span', 'line quiet', text), one?.sign && sign(one.sign), unread(count));
  const said = [text, word].filter(Boolean).join(', ');
  const node = button('row', said ? `${title}: ${said}` : title, () => tell({ what: 'open', row }), ...parts);
  node.setAttribute('data-testid', 'desk-row');
  if (!stop) return node;
  const halt = button('halt', `${stop}: ${title}`, () => tell({ what: 'halt', row }), stop);
  halt.setAttribute('data-testid', 'desk-halt');
  return el('div', 'with-halt', node, halt);
}

function open(view: IslandView): HTMLElement {
  const { kind, title, place, card, rest, menu, facts = [], tools = [] } = view;
  // Only its menu has neither a request nor a way on.
  const isMenu = kind === 'rest' && !tools.length;
  // The menu of a pill without a name is only its rows.
  const isSmall = isMenu && !title;
  const head = !isSmall && el('header', 'head', ...some(
    view.faces.length > 0 && faces(view, 28),
    el('strong', 'title', title),
    place && el('span', 'place quiet', place),
    menu && more(menu),
  ));
  const rows = (view.rows ?? []).map(line);
  const list = rows.length > 0 && el('div', 'rows', ...rows);
  const said = facts.map((fact) => el('p', 'fact', el('span', 'quiet', fact.title), el('span', 'line', fact.line)));
  const ways = tools.map(({ row, title: name }) => {
    const way = button('tool', name, () => tell({ what: 'open', row }), name);
    way.setAttribute('data-testid', 'desk-tool');
    return way;
  });
  const node = el('article', ['card', isMenu && 'is-menu', isSmall && 'is-small'].filter(Boolean).join(' '), ...some(
    head, ...(card ? request(card) : []), list, rest && el('p', 'rest quiet', rest),
    said.length > 0 && el('div', 'facts', ...said), ways.length > 0 && el('footer', 'tools', ...ways),
  ));
  node.setAttribute('data-testid', 'desk-card');
  if (kind === 'ready') {
    // An answer opens wherever it is clicked, but not where a button does something else.
    node.classList.add('is-link');
    node.addEventListener('click', (event) => { if (!(event.target as Element).closest('button')) tell({ what: 'open' }); });
  }
  return node;
}

const page = document.documentElement;
let drawn = -1;
let node: HTMLElement | undefined;
let last: IslandView | undefined;
/** When the panel last changed, and where the pointer was last seen on it. */
let changedAt = 0;
let pointer = '';
/** Rust knows that the pointer moved on this view. */
let hasMoved = false;
/** The system says that the pointer comes when the panel appears under it: that soon after a change nobody moved it. */
const SETTLED_MS = 500;

/** Rust hears that `v` is on the screen: its buttons count from then on. */
const isOnScreen = (v: number): void => { requestAnimationFrame(() => requestAnimationFrame(() => tell({ what: 'drawn', v }))); };

/** The old words go while the new ones come. What only changed in its place is there at once. */
function turn(view: IslandView): void {
  const [old, was, next] = [node, last, view.open ? open(view) : pill(view)];
  [node, last] = [next, view];
  const isOther = was && (was.open !== view.open || was.kind !== view.kind || was.title !== view.title);
  const goes = old && isOther && !document.body.classList.contains('is-new') && run(old, [{ opacity: 1 }, { opacity: 0 }], { duration: 90, fill: 'forwards' });
  if (!goes) return root.replaceChildren(next);
  const ghost = el('div', 'ghost', old);
  ghost.setAttribute('aria-hidden', 'true');
  goes.onfinish = () => ghost.remove();
  root.replaceChildren(next, ghost);
  run(next, [{ opacity: 0 }, { opacity: 1 }], { duration: 140, delay: 30, fill: 'backwards' });
}

listen<IslandView>('desk:island', (view, { box }) => {
  if (view.lang) page.lang = view.lang;
  placed = [];
  const { width, height } = box;
  showBox(box, !document.body.classList.contains('is-new'));
  // The window of the chat lies on it: here is only the shape, and above the chat who uses a program.
  document.body.classList.toggle('has-chat', view.chat === true);
  if (view.chat) {
    [drawn, node, last] = [view.v, undefined, undefined];
    root.replaceChildren(...some(view.kind === 'control' && pill(view)));
    isOnScreen(view.v);
    return true;
  }
  // The same view on another outline: what lies under the pointer stays what it is.
  if (view.v !== drawn || !node) {
    drawn = view.v;
    hasMoved = false;
    turn(view);
  }
  changedAt = performance.now();
  // Its own size, and not the one it has on its way in, where all of it is still smaller.
  const needs = getComputedStyle(node!);
  const [wide, high] = [needs.width, needs.height].map((length) => Math.ceil(parseFloat(length) || 0));
  const size = { width: wide, height: high };
  if (size.width !== width || size.height !== height) tell({ what: 'size', v: view.v, ...size });
  // Its buttons count from the moment the user can see all of it.
  const fits = size.width <= width && size.height <= height;
  if (fits) isOnScreen(view.v);
  // Rust centres it: it may be a pixel wider.
  return fits && width - size.width < 2 && height - size.height < 2;
});
root.addEventListener('contextmenu', () => tell({ what: 'menu' }));

const move = (): void => {
  hasMoved = true;
  tell({ what: 'hover', on: true, moved: true });
};
page.addEventListener('mouseenter', ({ screenX, screenY }) => {
  pointer = `${screenX} ${screenY}`;
  if (performance.now() - changedAt > SETTLED_MS) move();
  else tell({ what: 'hover', on: true });
});
page.addEventListener('mousemove', ({ screenX, screenY }) => {
  const at = `${screenX} ${screenY}`;
  if (at === pointer) return;
  pointer = at;
  if (!hasMoved) move();
});
page.addEventListener('mouseleave', () => tell({ what: 'hover', on: false }));
