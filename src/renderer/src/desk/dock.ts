/** The dock: one face for each agent, a mark on it when there is something to say, and the plus. */
import type { DeskDock, DeskSeat, DockWord } from '../../../shared/desk';
import { button, el, face, listen, mark, say, watchPointer } from './surface';
import './dock.css';

const FACE_PX = 40;
const tell = (word: DockWord): void => say(word);
const root = document.getElementById('view')!;

function seat(view: DeskSeat): HTMLElement {
  const node = button('seat', view.label, () => tell({ what: 'open', key: view.key }), face(view, FACE_PX));
  const sign = mark(view.state, view.count);
  if (sign) node.append(sign);
  node.title = view.label;
  node.setAttribute('data-testid', 'desk-seat');
  node.addEventListener('contextmenu', () => tell({ what: 'menu', key: view.key }));
  return node;
}

const PLUS = 'M8 3V13M3 8H13';
const TERMINAL = 'M3 4.5L6.5 8L3 11.5M8.5 11.5H13';

function tool(d: string, label: string, word: DockWord, count?: number): HTMLElement {
  const picture = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  picture.setAttribute('viewBox', '0 0 16 16');
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  line.setAttribute('d', d);
  picture.append(line);
  const node = button('tool', label, () => tell(word), picture);
  node.title = label;
  if (count) node.append(el('span', 'mark count', String(count)));
  return node;
}

listen<DeskDock>('desk:dock', (view) => {
  document.body.classList.toggle('is-tucked', view.tucked);
  const nodes = view.seats.map(seat);
  if (view.more) nodes.push(button('tool', view.labels.more ?? `+${view.more}`, () => tell({ what: 'menu' }), `+${view.more}`));
  if (view.terminals) nodes.push(tool(TERMINAL, view.terminals.label, { what: 'terminals' }, view.terminals.waiting));
  nodes.push(tool(PLUS, view.labels.plus, { what: 'new' }));
  root.replaceChildren(...nodes);
});
root.addEventListener('contextmenu', (event) => {
  if (event.target === root) tell({ what: 'menu' });
});
watchPointer();
