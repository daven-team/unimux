'use strict';
const $ = (id) => document.getElementById(id);
const SVG = 'http://www.w3.org/2000/svg';
const svg = (name, attributes) => {
  const el = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value);
  return el;
};
/** Writes only what is new: the states come four times a second. */
const say = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };

// "1.1.4 -> 1.2.0" as two version labels with a drawn chevron between them (a text arrow glyph looked out of place).
let versions = null;
function setVersions(text) {
  if (text === versions) return;
  versions = text;
  const el = $('versions');
  const parts = String(text).split(/\s*→\s*/).filter(Boolean);
  el.replaceChildren();
  parts.forEach((part, i) => {
    if (i > 0) {
      const arrow = svg('svg', { viewBox: '0 0 12 12', class: 'versions-arrow', 'aria-hidden': 'true' });
      arrow.append(svg('path', { d: 'M4.5 2.5L8 6l-3.5 3.5' }));
      el.append(arrow);
    }
    const isTarget = i > 0 && i === parts.length - 1;
    const span = document.createElement('span');
    span.className = isTarget ? 'versions-to' : 'versions-from';
    span.dataset.part = isTarget ? 'to' : 'from';
    span.textContent = part;
    el.append(span);
  });
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', parts.join(' - '));
}

// ---- the scene ----

// What the faces do at a stage. `look`: their eyes. `ways`: where they look, one after another (the first one where nothing may
// move). `rests`: after so many turns they stand still, because nothing happens here either. `hops`: they jump.
const LOOKS_AT_LOGO = [['r', 'r', ''], ['d', 'd', ''], ['l', 'l', '']];
const PLAYS = {
  checking: { look: 'open', ways: [['ul', 'l', 'ur', ''], ['u', 'ul', '', 'ur'], ['ur', 'r', 'ul', '']], rests: 24 },
  ask: { look: 'wide', ways: [['', 'dr'], ['', 'd'], ['', 'dl']], hops: 5, rests: 15 },
  downloading: { look: 'open', ways: [['u', 'ur', ''], ['u', 'ul', 'ur'], ['u', 'ul', '']] },
  preparing: { look: 'open', ways: LOOKS_AT_LOGO },
  closing: { look: 'open', ways: LOOKS_AT_LOGO },
  installing: { look: 'open', ways: [['r', 'dr', 'r', ''], ['d', 'dl', 'dr', ''], ['l', 'dl', 'l', '']] },
  launching: { look: 'wide', ways: [['r'], ['d'], ['l']], prompts: true },
  done: { look: 'happy', ways: [[''], [''], ['']], hops: 1, rests: 3 },
  failed: { look: 'sad', ways: [['dr', 'd'], ['d', 'dl'], ['dl', 'd']], rests: 9 },
};
PLAYS.error = PLAYS.failed;

const TURN_MS = 700;
/** The same stage for so long: the first one falls asleep, then the second. One always stays awake. */
const TIRED_MS = [40000, 80000];
/** No news of the download for so long: the line is slow. */
const SLOW_MS = 12000;

// Whether nothing may move. Asked every time: the user can change it while the window is open.
const isCalm = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches !== false;

/** The part of the new version each face is about, and where it is: `away`, `held` or `placed`. The logo is still the old one until unimux has closed. */
function partsAt(stage, percent) {
  const held = (isThere) => (isThere ? 'held' : 'away');
  const placed = (isThere) => (isThere ? 'placed' : 'held');
  switch (stage) {
    case 'checking': case 'ask': case 'failed': return ['away', 'away', 'away'];
    case 'downloading': return [30, 60, 90].map((from) => held(percent >= from));
    // Closing ends at 16 percent and installing at 90 (progress.rs).
    case 'installing': return [placed(percent >= 40), 'held', placed(percent >= 65)];
    case 'launching': case 'done': return ['placed', 'placed', 'placed'];
    default: return ['held', 'held', 'held'];
  }
}
const cursor = document.querySelector('.cursor');
const HAS_OLD_LOGO = ['checking', 'ask', 'downloading', 'failed', 'preparing'];

/** Where each part is now. */
let where = [];

const faces = (window.splashFaces ?? []).map(({ src, looks, ways }, i) => {
  const seat = document.createElement('div');
  seat.className = `face face--${i + 1}`;
  const body = document.createElement('div');
  body.className = 'face-body';
  const picture = document.createElement('img');
  picture.alt = '';
  const eyes = svg('svg', { viewBox: '0 0 100 100', class: 'eyes', fill: '#17151a' });
  const outline = svg('path', {});
  eyes.append(outline);
  body.append(picture, eyes);
  seat.append(body);
  $('scene').insertBefore(seat, $('logo'));
  const part = $('parts').children[i];
  const move = (el, frames, duration, delay = 0, easing = 'ease-in-out') => { if (!isCalm()) el.animate?.(frames, { duration, delay, easing, fill: 'backwards' }); };
  let wears;
  const face = {
    /** Looks out from behind the logo, once its picture is there: never eyes without a body. */
    enter() {
      picture.onload = () => {
        seat.classList.add('is-here');
        move(seat, { transform: [['translate(60%, 4%) scale(.7)', 'translateY(52%) scale(.8)', 'translate(-60%, 4%) scale(.7)'][i], 'none'], opacity: [0, 1, 1] }, 360, 40 + i * 80, 'cubic-bezier(.3, 1.45, .5, 1)');
      };
      picture.src = src;
    },
    wear(look) {
      wears = look;
      outline.setAttribute('d', looks[look][1]);
      eyes.style.transformOrigin = `50% ${looks[look][0]}%`;
    },
    gaze(way) {
      const [right, down] = ways[way] ?? [0, 0];
      // Not to the edge: the logo and the line are close, and wide eyes are large.
      const share = wears === 'wide' ? .35 : .62;
      eyes.style.transform = `translate(${right * share}%, ${down * share}%)`;
    },
    /** `low`: how much lower its head is then, and what it carries with it. */
    stand(pose, low) {
      body.style.transform = pose;
      part.style.translate = low && where[i] === 'held' ? `0 ${low}px` : '';
    },
    blink() { move(eyes, { scale: ['1', '1 .1', '1'] }, 160); },
    hop(delay) {
      move(body, { transform: ['none', 'scale(1.08, .9)', 'translateY(-16%) scale(.96, 1.06)', 'translateY(-16%) scale(.98, 1.02)', 'scale(1.06, .93)', 'none'] }, 420, delay);
      if (where[i] === 'held') move(part, { translate: ['0 0', '0 7px', '0 -16px', '0 -14px', '0 5px', '0 0'] }, 420, delay);
    },
  };
  return face;
});

let play = null;
let turn = 0;
let timer;
let stageSince = 0;
/** The user has sent the window away while the update goes on: nobody sees them until it comes back with an error. */
let isLeft = false;

function isAsleep(i) { return !play.rests && performance.now() - stageSince > (TIRED_MS[i] ?? Infinity); }

/** How a face stands and looks at this turn, without any way there: also the whole of it where nothing may move. */
function pose(face, i) {
  const asleep = isAsleep(i);
  face.wear(asleep ? 'shut' : play.look);
  const own = play.ways[i];
  face.gaze(asleep ? '' : own[isCalm() ? 0 : Math.floor((turn + i) / 3) % own.length]);
  if (asleep) face.stand('scale(1.05, .92)', 6);
  else if (play.look === 'sad') face.stand('scale(1.04, .95)', 4);
  else face.stand('', 0);
}

/** One face at a time does one small thing; between two of them nothing is drawn. */
function takeTurn() {
  timer = undefined;
  if (isCalm() || isLeft || document.hidden) return;
  turn += 1;
  const i = turn % faces.length;
  const face = faces[i];
  pose(face, i);
  if (!isAsleep(i)) {
    if (play.hops && turn % play.hops === 0) face.hop();
    else if (turn % 4 === 0 && play.look !== 'happy') face.blink();
  }
  // The prompt waits for its first word.
  if (play.prompts) cursor.style.opacity = String(turn % 2);
  goOn();
}
function goOn() {
  if (timer === undefined && faces.length > 0 && !isCalm() && !isLeft && !document.hidden && !(turn >= play.rests)) timer = setTimeout(takeTurn, TURN_MS);
}
document.addEventListener('visibilitychange', goOn);
function stop() { clearTimeout(timer); timer = undefined; }

function setScene(stage, percent, isLeaving) {
  const next = PLAYS[stage] ?? PLAYS.preparing;
  const isNew = $('card').dataset.stage !== stage || play === null;
  if (stage === 'error') isLeft = false;
  else if (isLeaving) isLeft = true;
  if (isNew) {
    play = next;
    cursor.style.opacity = '';
    turn = 0;
    stageSince = performance.now();
    stop();
    if (stage === 'done') faces.forEach((face, i) => face.hop(120 + i * 110));
  }
  document.querySelector('.old').classList.toggle('is-gone', !HAS_OLD_LOGO.includes(stage));
  // What failed on the way leaves the parts where they are.
  if (stage !== 'error' || where.length === 0) {
    partsAt(stage, percent).forEach((at, i) => {
      if (where[i] === at) return;
      const part = $('parts').children[i];
      part.classList.toggle('is-held', at === 'held');
      part.classList.toggle('is-placed', at === 'placed');
      // The one who caught it or let it go.
      if (where[i] !== undefined && at !== 'away' && stage !== 'done') faces[i]?.hop();
      where[i] = at;
    });
  }
  if (isNew) faces.forEach(pose);
  goOn();
}

// The window opens at the load of the page, with the logo and the words. Nothing waits for the pictures of the faces.
const enter = () => { for (const face of faces) face.enter(); };
if (document.readyState === 'complete') enter();
else window.addEventListener('load', enter, { once: true });

// ---- the words ----

let slowTimer;
const LINED = ['downloading', 'preparing', 'closing', 'installing', 'launching', 'done'];

function render(state) {
  const { stage } = state;
  // Withheld at a download it means that the installer is being started, else that the window is about to go.
  setScene(stage, state.percent, state.closable === false && stage !== 'downloading' && stage !== 'failed');
  $('card').dataset.stage = stage;
  const percent = Math.round(state.percent);
  $('fill').style.transform = `translateX(${LINED.includes(stage) ? state.percent - 100 : -100}%)`;
  say('percent', percent + '%');
  // Only a download is counted. What the installer does is an estimate, so it is a line and no number.
  const isCounted = stage === 'downloading' && state.closable !== false;
  $('percent').hidden = !isCounted;
  if (isCounted) $('meter').setAttribute('aria-valuenow', String(percent));
  else $('meter').removeAttribute('aria-valuenow');

  // The hyphen stays with the words before it.
  const message = (state.message || '').replace(' - ', '\u00a0- ');
  say('status', message);
  document.querySelector('.line-status').classList.toggle('is-long', message.length > 44);
  if (state.title) say('title', state.title);
  if (state.versions) setVersions(state.versions);
  const hint = state.detail || state.hint;
  if (hint !== undefined) say('hint', hint);
  // A download that stands still says nothing, so the page has to notice.
  clearTimeout(slowTimer);
  if (isCounted && state.slow) slowTimer = setTimeout(() => say('hint', state.slow), SLOW_MS);

  const failed = state.stage === 'error';
  const asking = state.stage === 'ask';
  const wasAsking = !$('actions').hidden;
  $('actions').hidden = !failed && !asking;
  // The startup prompt brings its own button labels; the update window's error state keeps the ones from init().
  if (asking && state.primary) { say('open', state.primary); say('close', state.secondary || ''); if (!wasAsking) $('open').focus(); }
  // The X is there at every stage; only the app's own startup window withholds it once the installer is being started.
  $('dismiss').hidden = state.closable === false;
}

document.addEventListener('keydown', (event) => { if (event.key === 'Escape') window.updateSplash.close(); });

// The window may be built before there is something to say, so a state can come while init() is on its way: the newest one counts.
let latest = null;
let ready = false;
window.updateSplash.onState((state) => { latest = state; if (ready) render(state); });

window.updateSplash.init().then((info) => {
  say('title', info.title);
  say('hint', info.hint);
  setVersions(info.fromVersion + ' → ' + info.version);
  say('open', info.open);
  say('close', info.close);
  $('open').addEventListener('click', () => window.updateSplash.open());
  $('close').addEventListener('click', () => window.updateSplash.close());
  $('dismiss').addEventListener('click', () => window.updateSplash.close());
  $('dismiss').setAttribute('aria-label', info.close);
  render(latest || info.state || { stage: 'preparing', percent: 0, message: '' });
  ready = true;
});
