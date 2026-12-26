/** The island: a small pill at rest, and one request in full when an agent asks. */
import type { IslandCard, IslandView, IslandWord } from '../../../shared/desk';
import logo from '../../../../resources/icon-64.png';
import { button, el, face, listen, mark, say, watchPointer } from './surface';
import './island.css';

const tell = (word: IslandWord): void => say(word);
const root = document.getElementById('view')!;

const faces = (view: IslandView, size: number): HTMLElement => {
  const node = el('span', 'faces', ...view.faces.map((one) => face(one, size)));
  if (view.more) node.append(el('span', 'quiet', `+${view.more}`));
  return node;
};

function pill(view: IslandView): HTMLElement {
  const own = el('img', 'logo');
  own.src = logo;
  own.alt = '';
  const middle = view.kind === 'working' ? mark('working') : null;
  const node = button('pill', view.title, () => tell({ what: 'open' }), own, ...(middle ? [middle] : []), faces(view, 24));
  if (view.title) node.title = view.title;
  return node;
}

function request(view: IslandView, card: IslandCard): Node[] {
  const text = el('p', card.mono ? 'text is-code' : 'text', card.text);
  const buttons = card.buttons.map(({ n, label, hint, kind }) => {
    const node = button(kind === 'allow' ? 'answer is-allow' : 'answer', hint ? `${label} (${hint})` : label, () => tell({ what: 'click', ticket: card.ticket, n }), label);
    node.toggleAttribute('disabled', card.state !== 'open');
    node.setAttribute('data-testid', 'desk-answer');
    return node;
  });
  const rows = (view.rows ?? []).map(({ row, title, line }) =>
    button('row', line ? `${title}: ${line}` : title, () => tell({ what: 'open', row }), title, ...(line ? [el('span', 'quiet', line)] : [])));
  return [text, el('div', 'answers', ...buttons), ...rows];
}

function news(view: IslandView): HTMLElement {
  const head = el('header', 'head', faces(view, 24), el('strong', 'title', view.title));
  if (view.place) head.append(el('span', 'quiet', view.place));
  if (view.count) head.append(el('span', 'quiet of', String(view.count)));
  return el('article', 'card', head, ...(view.card ? request(view, view.card) : []));
}

listen<IslandView>('desk:island', (view, { box }) => {
  const isPill = view.kind === 'rest' || view.kind === 'working';
  const node = isPill ? pill(view) : news(view);
  root.replaceChildren(node);
  const { offsetWidth: width, offsetHeight: height } = node;
  if (width !== box.width || height !== box.height) tell({ what: 'size', v: view.v, width, height });
  // Its buttons count from the moment the user can see them.
  requestAnimationFrame(() => requestAnimationFrame(() => tell({ what: 'drawn', v: view.v })));
});
root.addEventListener('contextmenu', () => tell({ what: 'menu' }));
watchPointer();
