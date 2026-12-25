function pill(kind) {
  const mark = el('img');
  mark.src = DESK.mark;
  mark.alt = '';
  const node = el('div', 'pill', mark, face(1));
  if (kind === 'works') node.insertBefore(el('i', 'breathe'), node.lastChild);
  node.dataset.seat = 'pill';
  return node;
}

function button(text, seat, cls) {
  const node = el('button', cls, text);
  node.dataset.seat = seat;
  return node;
}

function card() {
  return el('div', 'card',
    el('header', '', face(1), 'Recenzent', el('span', '', 'Atlas'), el('span', '', '1 z 3')),
    el('div', '', 'Chce uruchomić polecenie'),
    el('code', '', 'npm run test -- --run cart'),
    el('footer', '', button('Odmów', 'deny'), button('Pokaż', 'show'), button('Zezwól', 'allow', 'main')));
}

/** `kind`: rest, works or card; the path belongs to it. */
function show(kind, path) {
  drawShape(path);
  document.getElementById('view').replaceChildren(kind === 'card' ? card() : pill(kind));
  breathe(DESK.motion);
}

window.trial.show = show;
show(DESK.view, DESK.path);
drawn();
