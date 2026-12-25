// What dock and island share: the drawn outline and the small pictures. The faces are stand-ins for this trial.
const DESK = window.__DESK__;
const NS = 'http://www.w3.org/2000/svg';

function el(tag, cls, ...children) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  node.append(...children);
  return node;
}

function svg(viewBox, paths) {
  const node = document.createElementNS(NS, 'svg');
  node.setAttribute('viewBox', viewBox);
  for (const attributes of paths) {
    const path = document.createElementNS(NS, 'path');
    for (const [k, v] of Object.entries(attributes)) path.setAttribute(k, v);
    node.append(path);
  }
  return node;
}

const stroke = { fill: 'none', stroke: 'currentColor', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };

/** The outline as Rust cut it for the window; the page draws the same path. */
function drawShape(path) {
  for (const part of document.querySelectorAll('#shape path')) part.setAttribute('d', path);
}

const BODIES = [
  'M20 5C29 5 35 12 35 21C35 30 29 35 20 35C11 35 5 30 5 21C5 12 11 5 20 5Z',
  'M7 6L15 9C18 8 22 8 25 9L33 6C35 11 35 16 35 21C35 30 29 35 20 35C11 35 5 30 5 21C5 16 5 11 7 6Z',
  'M12 8H28C32 8 35 11 35 15V27C35 31 32 34 28 34H12C8 34 5 31 5 27V15C5 11 8 8 12 8Z',
  'M10 4C14 4 15 7 16 9C19 8 21 8 24 9C25 7 26 4 30 4C35 4 36 10 33 14C35 17 35 19 35 22C35 30 29 35 20 35C11 35 5 30 5 22C5 19 5 17 7 14C4 10 5 4 10 4Z',
];
const TINTS = ['#dda68c', '#a9c08f', '#a9a4f0', '#6fbfc0'];

function face(n) {
  const node = el('span', 'face');
  node.append(svg('0 0 40 40', [
    { d: BODIES[n % 4], fill: TINTS[n % 4] },
    { d: 'M14 19V21.5M26 19V21.5', fill: 'none', stroke: '#23242a', 'stroke-width': 3.4, 'stroke-linecap': 'round' },
    { d: 'M17.5 27C19 28.4 21 28.4 22.5 27', fill: 'none', stroke: '#23242a', 'stroke-width': 1.8, 'stroke-linecap': 'round' },
  ]));
  return node;
}

function mark(kind, count) {
  const node = el('span', `mark ${kind}`);
  if (kind === 'asks') node.append(svg('0 0 10 10', [{ ...stroke, d: 'M5 1.6V5.4M5 8.3V8.4', 'stroke-width': 1.9 }]));
  if (kind === 'failed') node.append(svg('0 0 10 10', [{ ...stroke, d: 'M2.6 2.6L7.4 7.4M7.4 2.6L2.6 7.4', 'stroke-width': 1.7 }]));
  if (kind === 'unread') node.append(String(count));
  if (kind === 'works') node.append(el('i', 'breathe'));
  return node;
}

/** The fade of the dots of work: `smooth` and `steps` leave it to the style sheet, a number is how often a second it moves. */
let beat = 0;
function breathe(motion, layer = false) {
  clearInterval(beat);
  const dots = [...document.querySelectorAll('.breathe')];
  for (const dot of dots) {
    dot.className = typeof motion === 'number' ? 'breathe still' : `breathe ${motion}`;
    dot.style.opacity = '';
    dot.style.willChange = layer ? 'opacity' : '';
  }
  if (typeof motion !== 'number' || !motion || !dots.length) return;
  let n = 0;
  beat = setInterval(() => {
    n += 1;
    const level = 0.65 + 0.35 * Math.cos((n / motion / 2.4) * 2 * Math.PI);
    for (const dot of dots) dot.style.opacity = level.toFixed(2);
  }, 1000 / motion);
}

function tell(what, data) {
  if (DESK.native) return window.chrome.webview.postMessage({ what, data });
  return window.__TAURI_INTERNALS__.invoke('page', { what, data });
}

/** Counts what a click does and what the page hears about its own focus. */
const heard = { clicks: 0, downs: 0, focus: 0, blur: 0, overs: 0, leaves: 0, last: '' };
addEventListener('mousedown', () => { heard.downs += 1; });
addEventListener('click', (e) => {
  if (!e.isTrusted) return;
  heard.clicks += 1;
  heard.last = e.target.closest('[data-seat]')?.dataset.seat ?? '';
});
document.addEventListener('mouseover', (e) => { if (e.isTrusted && e.target.closest('[data-seat]')) heard.overs += 1; });
document.documentElement.addEventListener('mouseleave', () => { heard.leaves += 1; });
addEventListener('focus', () => { heard.focus += 1; });
addEventListener('blur', () => { heard.blur += 1; });
window.trial = {
  heard,
  breathe,
  /** How many pictures a second the page is asked for (only while this runs). */
  rate: () => new Promise((done) => {
    let n = 0;
    const start = performance.now();
    const step = (t) => { n += 1; if (t - start < 1000) requestAnimationFrame(step); else done(n); };
    requestAnimationFrame(step);
  }),
};

function drawn() {
  requestAnimationFrame(() => requestAnimationFrame(() => tell('ready', document.body.className)));
}
