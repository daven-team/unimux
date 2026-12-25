drawShape(DESK.path);

/** `seats`: the marks of the faces, top to bottom. */
function show(seats) {
  const faces = seats.map((kind, n) => {
    const node = el('button', '', face(n));
    if (kind) node.firstChild.append(mark(kind, 2));
    node.dataset.seat = String(n);
    node.title = 'Recenzent czeka na Ciebie';
    return node;
  });
  const plus = el('button', 'plus', svg('0 0 16 16', [{ ...stroke, d: 'M8 2.5V13.5M2.5 8H13.5', 'stroke-width': 1.5 }]));
  plus.dataset.seat = 'plus';
  document.getElementById('view').replaceChildren(...faces, plus);
  breathe(DESK.motion);
}

window.trial.show = show;
show(DESK.view);
drawn();
