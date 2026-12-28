// Golden rows of the Dashboard model (1.3.0), written by scripts/dump-goldens.mjs and read by
// src-tauri/crates/unimux-dashboard/tests/golden.rs:
//
//   dashboard-apply.jsonl    {snapshot, change, actor, now, out} -> applyChange(snapshot, change, actor, now)
//   dashboard-decode.jsonl   {raw, out} -> decodeDashboard(raw)
//   dashboard-chart.jsonl    {source, ok} -> whether parseChart(source) accepts the text
//
// The apply rows rebuild the cases of test/dashboard-model.test.ts and add 300 seeded sequences. A change whose shape the
// typed Rust `Change` cannot hold (an unknown size, a NaN value) has no row: serde refuses it before `apply_change`, which a
// unit test in src/apply.rs pins.

const cell = { ownerKind: 'cell', ownerId: 'c1', user: false };
const thread = { ownerKind: 'thread', ownerId: 't9', user: false };
const agent = { ownerKind: 'agent', ownerId: 'reviewer', user: false };
const user = { ownerKind: 'cell', ownerId: '', user: true };
const runner = { ownerKind: 'cell', ownerId: '', user: false, runner: true };

const ROCKET = '\u{1F680}';
const WORDS = ['open PRs', '\u0105\u017c', ROCKET, 'builds', 'ms', ''];
const CHART = 'type: bar\nday,PRs\nMon,3\nTue,5';
const stat = { kind: 'stat', value: 42, caption: 'open PRs' };
const refreshOf = (more = {}) => ({ argv: ['node', '.unimux/dashboard/prs.js'], everySeconds: 600, parse: 'auto', ...more });

function applyRows({ applyChange, emptyDashboard, DASHBOARD_LIMITS: L }, rng) {
  const rows = [];
  /** Records one call and returns the dashboard after it (the snapshot itself when the change is refused). */
  const record = (snapshot, change, actor, now) => {
    const out = applyChange(snapshot, change, actor, now);
    rows.push({ snapshot, change, actor, now, out });
    return out.ok ? out.dashboard : snapshot;
  };
  /** An accepted change that only prepares a snapshot, so it gets no row. */
  const quiet = (snapshot, change, actor, now) => {
    const out = applyChange(snapshot, change, actor, now);
    if (!out.ok) throw new Error(`golden setup refused: ${out.refusal.detail}`);
    return out.dashboard;
  };
  const card = (id, more = {}) => ({ kind: 'add', id, projectId: 'p1', title: `Card ${id}`, request: 'show PRs', size: 'small', body: stat, ...more });
  const page = (id, more = {}) => ({ kind: 'pageCreate', id, title: id, pageKind: 'markdown', content: '# hi', ...more });
  const none = emptyDashboard();
  const one = quiet(none, card('a'), cell, 1000);

  // Order: add, move, remove, positions outside the list.
  let d = none;
  for (const id of ['a', 'b', 'c']) d = record(d, card(id), cell, 1000);
  d = record(d, { kind: 'move', id: 'c', position: 0 }, user, 2000);
  record(d, { kind: 'move', id: 'c', position: 99 }, cell, 2100);
  record(d, { kind: 'move', id: 'b', position: -5 }, user, 2200);
  record(d, { kind: 'move', id: 'b', position: 2 ** 53 }, user, 2250);
  record(d, card('first', { position: 0 }), thread, 2300);
  record(d, card('far', { position: 50 }), thread, 2400);
  record(d, card('before', { position: -1 }), thread, 2500);
  record(d, { kind: 'remove', id: 'a' }, user, 3000);

  // Limits, duplicates and unknown ids. The checks run in a fixed order, so the first refusal wins.
  let full = none;
  for (let i = 0; i < L.cards; i++) full = quiet(full, card(`c${i}`, { request: '', body: { kind: 'text', markdown: '' } }), cell, 1);
  record(full, card('one-more', { title: '' }), cell, 2);
  record(one, card('a'), cell, 2);
  record(one, card(''), cell, 2);
  record(one, card('b', { projectId: '' }), cell, 2);
  record(one, card('b', { title: ' ', body: { kind: 'chart', source: '' } }), cell, 2);
  for (const change of [
    { kind: 'update', id: 'x', title: 'T' }, { kind: 'move', id: 'x', position: 0 }, { kind: 'resize', id: 'x', size: 'wide' }, { kind: 'remove', id: 'x' },
    { kind: 'setRefresh', id: 'x', refresh: null }, { kind: 'pauseRefresh', id: 'x', paused: true }, { kind: 'pageUpdate', id: 'x', title: 'T' }, { kind: 'pageRemove', id: 'x' },
  ]) record(one, change, cell, 2);

  // Character limits count code points; a title is trimmed like JavaScript's trim() first.
  for (const n of [79, 80, 81]) for (const ch of ['x', '\u{1F600}']) record(none, card('e', { title: ch.repeat(n) }), cell, 1);
  for (const title of ['\u00a0\ufeff Trimmed \u2028', '\u0085', ` ${'x'.repeat(80)} `, '\t\n']) record(none, card('e', { title }), cell, 1);
  for (const n of [500, 501]) record(none, card('e', { request: '\u0105'.repeat(n) }), cell, 1);

  // Who may do what.
  const everyKind = [
    card('n'), { kind: 'update', id: 'a', title: 'Mine now' }, { kind: 'move', id: 'a', position: 0 }, { kind: 'resize', id: 'a', size: 'wide' },
    { kind: 'setRefresh', id: 'a', refresh: refreshOf() }, { kind: 'pauseRefresh', id: 'a', paused: true },
    { kind: 'refreshResult', id: 'a', at: 5, result: { ok: true, body: stat } }, page('q'), { kind: 'pageUpdate', id: 'p', title: 'Q' },
    { kind: 'pageRemove', id: 'p' }, { kind: 'remove', id: 'a' },
  ];
  const both = quiet(one, page('p'), cell, 1500);
  for (const actor of [cell, thread, { ...thread, ownerId: 'c1' }, user, runner, { ...user, runner: true }]) for (const change of everyKind) record(both, change, actor, 2000);

  // Bodies.
  const numbers = (n, more = {}) => ({ kind: 'numbers', items: Array.from({ length: n }, (_, i) => ({ label: `n${i}`, value: i / 2, ...more })) });
  const table = (columns, rowCount, value = 'x') => ({ kind: 'table', columns: Array(columns).fill('c'), rows: Array.from({ length: rowCount }, () => Array(columns).fill(value)) });
  const change = { text: '+3', direction: 'up', tone: 'ok' };
  const progress = (value, max) => ({ kind: 'stat', value: 1, progress: { value, max, shape: 'ring' } });
  const bodies = [
    numbers(1), numbers(2), numbers(4), numbers(5), numbers(2, { label: 'l'.repeat(41) }), numbers(2, { value: 'v'.repeat(41) }), numbers(2, { caption: 'c'.repeat(121) }),
    { kind: 'stat', value: 1, trend: [1] }, { kind: 'stat', value: 1, trend: [1, 2.5] }, { kind: 'stat', value: 1, trend: Array(60).fill(0) }, { kind: 'stat', value: 1, trend: Array(61).fill(0) },
    { kind: 'stat', value: 'v'.repeat(40) }, { kind: 'stat', value: 'v'.repeat(41) }, { kind: 'stat', value: '', caption: '' }, { kind: 'stat', value: -0.125, caption: ROCKET.repeat(120) },
    { kind: 'stat', value: 1, caption: ROCKET.repeat(121) }, { kind: 'stat', value: 1e21, change }, { kind: 'stat', value: 1, change: { ...change, text: 't'.repeat(41) } },
    { kind: 'stat', value: 1, caption: null, change: null, trend: null, progress: null },
    progress(0, 1), progress(1, 1), progress(2, 1), progress(-1, 1), progress(0, 0), progress(0.5, 1.5),
    { kind: 'table', columns: ['a', 'b'], rows: [['1']] }, { kind: 'table', columns: ['a', 'b'], rows: [['1', 2], [null, 0.5]] }, { kind: 'table', columns: [], rows: [] },
    { kind: 'table', columns: ['a'], rows: [] }, table(1, 50), table(1, 51), table(12, 1), table(13, 1), table(1, 1, '\u0105'.repeat(200)), table(1, 1, 'x'.repeat(201)),
    { kind: 'table', columns: ['x'.repeat(201)], rows: [] },
    { kind: 'text', markdown: ROCKET.repeat(2000) }, { kind: 'text', markdown: 'x'.repeat(2001) }, { kind: 'text', markdown: '' },
    { kind: 'chart', source: CHART }, { kind: 'chart', source: 'type: pie\nx,y\n1,2' }, { kind: 'chart', source: 'x'.repeat(20_001) }, { kind: 'chart', source: '' },
  ];
  for (const body of bodies) record(none, card('b', { body }), cell, 1);
  record(one, { kind: 'update', id: 'a', title: ' New ', request: 'r', size: 'full', body: { kind: 'text', markdown: 'x' } }, cell, 2);
  record(one, { kind: 'update', id: 'a' }, cell, 2);
  record(one, { kind: 'update', id: 'a', title: 'ok', body: numbers(1) }, cell, 2);

  // Refresh specs and results.
  for (const more of [{}, { argv: [] }, { argv: Array(32).fill('x') }, { argv: Array(33).fill('x') }, { argv: [' '] }, { argv: ['node', ''] },
    { argv: ['x'.repeat(4096)] }, { argv: ['x'.repeat(4097)] }, { everySeconds: 59 }, { everySeconds: 60 }, { everySeconds: 86_400, parse: 'text' }, { everySeconds: 86_401, parse: 'json' }]) {
    record(one, { kind: 'setRefresh', id: 'a', refresh: refreshOf(more) }, cell, 2);
  }
  const global = quiet(none, card('g', { projectId: undefined }), cell, 1);
  record(global, { kind: 'setRefresh', id: 'g', refresh: refreshOf() }, cell, 2);
  record(global, { kind: 'setRefresh', id: 'g', refresh: null }, cell, 2);
  record(one, { kind: 'refreshResult', id: 'x', at: 5, result: { ok: true, body: stat } }, runner, 5);
  let r = record(one, { kind: 'setRefresh', id: 'a', refresh: refreshOf() }, cell, 2000);
  r = record(r, { kind: 'pauseRefresh', id: 'a', paused: true }, user, 2500);
  for (const failKind of ['exit', 'timeout', 'output', 'start', 'consent']) {
    r = record(r, { kind: 'refreshResult', id: 'a', at: 3000, result: { ok: false, failKind, message: `failed: ${failKind}` } }, runner, 3000);
  }
  record(r, { kind: 'setRefresh', id: 'a', refresh: refreshOf({ everySeconds: 60 }) }, cell, 3500);
  r = record(r, { kind: 'refreshResult', id: 'a', at: 4000, result: { ok: true, body: { kind: 'stat', value: 7 } } }, runner, 4001);
  record(r, { kind: 'refreshResult', id: 'a', at: 5000, result: { ok: true, body: { kind: 'text', markdown: 'x' } } }, runner, 5000);
  record(r, { kind: 'refreshResult', id: 'a', at: 5000, result: { ok: true, body: { kind: 'chart', source: '' } } }, runner, 5000);
  record(r, { kind: 'refreshResult', id: 'a', at: 5000, result: { ok: true, body: stat } }, user, 5000);
  record(r, { kind: 'update', id: 'a', body: stat }, cell, 5500);
  r = record(r, { kind: 'pauseRefresh', id: 'a', paused: false }, user, 6000);
  record(r, { kind: 'setRefresh', id: 'a', refresh: null }, cell, 7000);

  // Pages: one main page, 512 KB counted in UTF-8 bytes, 30 pages.
  let p = record(none, page('p1', { main: true }), cell, 1);
  p = record(p, page('p2', { main: true, pageKind: 'html', projectId: 'p1' }), cell, 2);
  record(p, page('p2'), cell, 3);
  record(p, page(''), cell, 3);
  record(p, page('p3', { title: '' }), cell, 3);
  record(p, page('p3', { projectId: '' }), cell, 3);
  record(p, page('p3', { main: false }), cell, 3);
  record(p, page('p3', { content: '\u0105'.repeat(262_145) }), cell, 3);
  record(p, { kind: 'pageRemove', id: 'p1' }, thread, 3);
  record(p, { kind: 'pageRemove', id: 'p1' }, user, 3);
  record(p, { kind: 'pageUpdate', id: 'p1', main: true }, cell, 4);
  record(p, { kind: 'pageUpdate', id: 'p2', main: false }, cell, 4);
  record(p, { kind: 'pageUpdate', id: 'p2', title: 'Q' }, cell, 4);
  record(p, { kind: 'pageUpdate', id: 'p2', content: '# hi' }, cell, 4);
  record(p, { kind: 'pageUpdate', id: 'p2', content: '# new', title: '\u{1F600}'.repeat(81) }, cell, 4);
  record(p, { kind: 'pageUpdate', id: 'p2', content: '# new' }, cell, 4);
  for (let i = 3; i <= L.pages; i++) p = quiet(p, page(`p${i}`), cell, i);
  record(p, page('p31'), cell, 31);

  // The read-only and damaged marks of the wire.
  record({ ...one, readOnly: true }, card('b'), cell, 2);
  record({ ...one, readOnly: true }, card('b'), runner, 2);
  record({ ...one, damaged: true }, card('b'), cell, 2);

  // Random sequences over a dashboard of six cards.
  const next = rng(1311);
  const int = (n) => Math.floor(next() * n);
  const pick = (list) => list[int(list.length)];
  const sizes = ['small', 'wide', 'tall', 'large', 'full', 'fullTall'];
  const owners = [cell, thread, agent];
  const words = () => Array.from({ length: 1 + int(3) }, () => pick(WORDS)).join(' ');
  const title = () => (next() < 0.1 ? pick(['x', ROCKET, '\u0105']).repeat(79 + int(3)) : words());
  const value = () => pick([0, 7, -3, 0.5, 1234567.25, 'n/a', '\u0105\u017c', '99%']);
  const body = () => {
    switch (int(6)) {
      case 0: return { kind: 'numbers', items: Array.from({ length: 1 + int(5) }, () => ({ label: words(), value: value() })) };
      case 1: return { kind: 'chart', source: pick([CHART, 'a;b\n1;2', 'type: pie\na,b\n1,2', 'a,b']) };
      case 2: return { kind: 'table', columns: ['a', 'b'], rows: Array.from({ length: int(3) }, () => Array.from({ length: next() < 0.9 ? 2 : 1 }, () => pick([null, value()]))) };
      case 3: return { kind: 'text', markdown: words() };
      case 4: return { kind: 'stat', value: value(), trend: Array.from({ length: 1 + int(5) }, () => int(20) / 4), progress: { value: int(5), max: int(5), shape: pick(['bar', 'ring']) } };
      default: return { kind: 'stat', value: value(), caption: words(), change: { text: words(), direction: pick(['up', 'down', 'flat']), tone: pick(['ok', 'warning', 'danger', 'neutral']) } };
    }
  };
  for (let sequence = 0; sequence < 300; sequence++) {
    let snapshot = none;
    let now = 1_766_000_000_000 + sequence;
    for (let i = 0; i < 6; i++) {
      const add = { kind: 'add', id: `k${i}`, title: `Card ${i}`, request: '', size: pick(sizes), body: pick([stat, { kind: 'text', markdown: 'x' }]) };
      if (next() < 0.8) add.projectId = 'p1';
      const owner = pick(owners);
      snapshot = quiet(snapshot, add, owner, now);
      if (add.projectId && next() < 0.3) snapshot = quiet(snapshot, { kind: 'setRefresh', id: add.id, refresh: refreshOf() }, owner, now);
    }
    for (let left = 1 + int(8); left > 0; left--) {
      now += 1 + int(5000);
      const id = `k${int(7)}`; // k6 exists only after a random add
      const pageId = `g${int(2)}`;
      let made;
      switch (int(11)) {
        case 0: made = { kind: 'add', id: pick(['k6', id]), projectId: 'p1', title: title(), request: words(), size: pick(sizes), body: body(), position: int(10) - 2 }; break;
        case 1: made = { kind: 'update', id }; if (next() < 0.5) made.title = title(); if (next() < 0.5) made.size = pick(sizes); if (next() < 0.5) made.body = body(); break;
        case 2: made = { kind: 'move', id, position: int(10) - 2 }; break;
        case 3: made = { kind: 'resize', id, size: pick(sizes) }; break;
        case 4: made = { kind: 'remove', id }; break;
        case 5: case 6: made = { kind: 'setRefresh', id, refresh: next() < 0.2 ? null : refreshOf({ everySeconds: pick([59, 60, 600, 3600, 86_401]) }) }; break;
        case 7: made = { kind: 'pauseRefresh', id, paused: next() < 0.6 }; break;
        case 8: {
          const refreshed = snapshot.cards.find((c) => c.refresh) ?? { id, body: stat };
          made = { kind: 'refreshResult', id: refreshed.id, at: now - 1, result: next() < 0.6 ? { ok: true, body: next() < 0.6 ? refreshed.body : body() } : { ok: false, failKind: pick(['exit', 'timeout', 'output', 'start', 'consent']), message: words() } };
          break;
        }
        case 9: made = { kind: 'pageCreate', id: pageId, title: title(), pageKind: pick(['markdown', 'html']), content: words(), main: next() < 0.5 }; break;
        default: made = next() < 0.5 ? { kind: 'pageRemove', id: pageId } : { kind: 'pageUpdate', id: pageId, content: words(), main: next() < 0.5 };
      }
      const target = [...snapshot.cards, ...snapshot.pages].find((item) => item.id === made.id);
      let actor = target && next() < 0.8 ? { ownerKind: target.ownerKind, ownerId: target.ownerId, user: false } : pick(owners);
      if (next() < 0.2) actor = user;
      if (made.kind === 'refreshResult' && next() < 0.9) actor = runner;
      snapshot = record(snapshot, made, actor, now);
    }
  }

  // Columns and rows (after everything else, so the rows above stay as they are): every span, then parts of one and wrong ones.
  let sized = one;
  for (let cols = 1; cols <= 4; cols++) for (let rowsOf = 1; rowsOf <= 4; rowsOf++) sized = record(sized, { kind: 'resize', id: 'a', cols, rows: rowsOf }, user, 3000);
  sized = record(sized, { kind: 'resize', id: 'a', cols: 3 }, cell, 3100);
  sized = record(sized, { kind: 'update', id: 'a', rows: 1, title: 'Low' }, cell, 3200);
  record(sized, { kind: 'update', id: 'a', title: 'Same size' }, cell, 3300);
  record(sized, { kind: 'move', id: 'a', position: 0 }, user, 3300);
  record(sized, { kind: 'resize', id: 'a', size: 'large' }, cell, 3300);
  record(sized, { kind: 'resize', id: 'a', size: 'large', rows: 3 }, cell, 3300);
  record(sized, { kind: 'resize', id: 'a', size: null, cols: null, rows: 2 }, cell, 3300);
  record(sized, { kind: 'resize', id: 'a' }, cell, 3300);
  record(sized, { kind: 'resize', id: 'x' }, cell, 3300);
  record(sized, { kind: 'resize', id: 'a', cols: 2, rows: 2 }, thread, 3300);
  for (const bad of [0, 5, -1, 256, 257]) for (const key of ['cols', 'rows']) record(sized, { kind: 'resize', id: 'a', [key]: bad }, user, 3300);
  for (const asked of [{ cols: 3, rows: 2 }, { cols: 2, rows: 2 }, { size: 'wide', rows: 3 }, { cols: 3 }, {}, { cols: 9, rows: 1 }]) record(one, card('n', { size: undefined, ...asked }), cell, 3400);
  record(one, card('n', { size: undefined, body: { kind: 'text', markdown: 'x'.repeat(2001) } }), cell, 3400);
  return rows;
}

function decodeRows({ decodeDashboard }) {
  const card = (more = {}) => ({ id: 'a', ownerKind: 'cell', ownerId: 'c1', title: 'Card', request: '', size: 'small', position: 0, body: { kind: 'stat', value: 1 }, updatedAt: 5, ...more });
  const page = (more = {}) => ({ id: 'p', ownerKind: 'agent', ownerId: 'reviewer', title: 'Page', kind: 'markdown', content: '# hi', rev: 1, updatedAt: 5, ...more });
  const file = (cards, pages = [], more = {}) => ({ version: 1, revision: 3, cards, pages, ...more });
  const without = (item, key) => { const copy = { ...item }; delete copy[key]; return copy; };
  const refresh = refreshOf();
  return [
    // Not a dashboard at all.
    null, 'text', 7, true, [], {}, [card()],
    // The top level.
    { version: 1 }, file([], [], { extra: { a: 1 } }), file({ a: card() }, 'x'), file(null, null),
    ...[-1, 1.5, '4', null, 2 ** 53, 2 ** 53 - 1].map((revision) => file([], [], { revision })),
    // Versions and the marks of the wire.
    ...[2, 1.5, 0, '2', null].map((version) => file([card({ later: true })], [page()], { version })),
    file([card()], [], { readOnly: true, damaged: true }), file([card()], [], { readOnly: false, damaged: 1 }),
    // Cards with one wrong field, next to a good one.
    ...Object.keys(card()).map((key) => file([without(card(), key), card({ id: 'ok' })])),
    file([null, 'x', 7, [], {}, card({ id: '' }), card({ id: 7 }), card({ ownerKind: 'user' }), card({ ownerId: '' }), card({ title: '  ' }), card({ size: 'huge' }), card({ position: -1 }), card({ position: 1.5 }), card({ updatedAt: '5' }), card({ body: null }), card({ body: { kind: 'video' } }), card({ id: 'ok' })]),
    // Optional fields: nulls, defaults, wrong types.
    file([card({ projectId: null, refresh: null, refreshPaused: null, failures: null, lastRefresh: null, bodyFrom: null })], [page({ projectId: null, main: null })]),
    file([card({ projectId: 'p1', refresh: { ...refresh, extra: 1 }, refreshPaused: true, failures: 3, lastRefresh: { at: 9, ok: false, kind: 'exit', message: 'code 1', extra: 1 }, bodyFrom: 'script', extra: 1 })]),
    file([card({ projectId: 'p1', refresh, refreshPaused: false, failures: 0, lastRefresh: { at: 9, ok: true, kind: null, message: null }, bodyFrom: 'agent' })]),
    file([card({ id: 'b', refresh }), card({ id: 'c', projectId: 'p1', refresh: { ...refresh, everySeconds: 5 } }), card({ id: 'd', projectId: 'p1', refresh: { ...refresh, parse: 'xml' } }), card({ id: 'e', projectId: 7 }), card({ id: 'f', projectId: '' }), card({ id: 'g', refreshPaused: 'yes' }), card({ id: 'h', failures: -1 }), card({ id: 'i', lastRefresh: { at: 1 } }), card({ id: 'j', lastRefresh: { at: 1, ok: true, kind: 'boom' } }), card({ id: 'k', bodyFrom: 'user' }), card({ id: 'ok' })]),
    // Bodies.
    file([{ kind: 'stat', value: null }, { kind: 'stat', value: true }, { kind: 'stat', value: 1, trend: [1, 'x'] }, { kind: 'stat', value: 1, change: { text: 'x', direction: 'left', tone: 'ok' } }, { kind: 'stat', value: 1, progress: { value: 1, max: 2 } }, { kind: 'numbers', items: [{ label: 'a', value: 1 }, 'x'] }, { kind: 'table', columns: ['a'], rows: [['x', 'y']] }, { kind: 'table', columns: ['a'], rows: ['x'] }, { kind: 'table', columns: ['a'], rows: [[true]] }, { kind: 'chart', source: 'x' }, { kind: 'chart' }, { kind: 'text', markdown: 7 }, { kind: 'text', markdown: 'ok', extra: 1 }, { kind: 'table', columns: ['a'], rows: [[null], [1.5], ['x']] }, { kind: 'stat', value: 0.1, caption: null, change: { text: '+1', direction: 'up', tone: 'danger', extra: 1 }, trend: [1, 2.5], progress: { value: 1, max: 2, shape: 'bar', extra: 1 }, extra: 1 }].map((body, i) => card({ id: `b${i}`, body }))),
    // A list with the values of an object in the order of its fields is no object: cards, pages and everything nested.
    file([
      ['a', 'cell', 'c1', null, 'Card', '', 'small', 0, { kind: 'stat', value: 1 }, null, false, null, 5, null, null], card({ id: 'ok' }),
    ], [['p', 'agent', 'reviewer', null, 'Page', 'markdown', '# hi', false, 1, 5], page({ id: 'ok' })]),
    ...[
      { body: ['text', 'x'] }, { body: ['stat', 1, null, null, null, null] },
      { body: { kind: 'stat', value: 1, change: ['+1', 'up', 'ok'] } }, { body: { kind: 'stat', value: 1, progress: [1, 2, 'bar'] } },
      { body: { kind: 'numbers', items: [['a', 1, null], ['b', 2, null]] } }, { body: { kind: 'numbers', items: [{ label: 'a', value: 1 }, ['b', 2, null]] } },
      { projectId: 'p1', refresh: [['node'], 600, 'auto'] }, { lastRefresh: [9, true, null, null] },
    ].map((more) => file([card(more), card({ id: 'ok' })])),
    // Order: the position in the file sorts, ties keep the file's order, positions are counted again, an id is kept once.
    file([card({ id: 'x', position: 9 }), card({ id: 'y', position: 2, title: '\u00a0Trim \ufeff' }), card({ id: 'z', position: 2 }), card({ id: 'x', position: 0 })]),
    file(Array.from({ length: 62 }, (_, i) => card({ id: `c${i}`, position: 61 - i }))),
    // Pages.
    file([], [null, page({ kind: 'pdf' }), page({ content: 7 }), page({ rev: -1 }), page({ main: 'yes' }), page({ id: 'p', main: false }), page({ id: 'p', main: true }), page({ id: 'q', main: true, extra: 1 }), page({ id: 'r', main: true, kind: 'html', projectId: 'p1' })]),
    file([], Array.from({ length: 31 }, (_, i) => page({ id: `p${i}`, main: i === 30 }))),
    // Columns and rows: they win over the name, and wrong ones leave it.
    file([{ cols: 3, rows: 2 }, { cols: 4, rows: 2 }, { cols: 3.0, rows: 1, size: 'fullTall' }, { cols: 3 }, { rows: 3 }, { cols: 5, rows: 1 }, { cols: 0, rows: 1 }, { cols: 1.5, rows: 2 }, { cols: '3', rows: 2 }, { cols: null, rows: null }, { cols: {}, rows: [2] }].map((more, i) => card({ id: `s${i}`, position: i, ...more }))),
  ].map((raw) => ({ raw, out: decodeDashboard(raw) }));
}

function chartRows({ parseChart, CHART_TYPES }) {
  const data = 'day,PRs\nMon,3\nTue,5';
  const wide = (n) => `${Array.from({ length: n }, (_, i) => `c${i}`).join(',')}\n${Array(n).fill('1').join(',')}`;
  const long = (n) => `a,b\n${'1,2\n'.repeat(n)}`;
  const filled = (length) => `a,b\n1,${'x'.repeat(length - 6)}`;
  return [
    ...CHART_TYPES.flatMap((type) => [`type: ${type}\n${data}`, `\`\`\`chart\ntype: ${type}\n${data}\n\`\`\``]),
    'type: pie\na,b\n1,2', 'type: Bar\na,b\n1,2', 'Type: pie\na,b\n1,2', 'type:\na,b\n1,2', 'type: pie\ntype: line\na,b\n1,2', 'type: line\ntype:\na,b\n1,2',
    data, '', ' \n\t\n', '```chart\n```', '```chart', `\`\`\`\u00a0chart\n${data}`, `\n\n\`\`\`chart\n\n${data}\n\n\`\`\`\n\n`, `\`\`\`js\n${data}\n\`\`\``, `${data}\n\`\`\``,
    `title: A: b\nunit: ms\n\n${data}`, `color: red\nlegend: off\n${data}`, `title:x\n${data}`, `my-key: 1\n${data}`, `title: a\u2028b\n${data}`, `title:\u2028b\n${data}`, `a: 1,2\nb,c`,
    'type: line', 'a,b', 'a,b\n\n , ', 'a\n1', 'a,b\n1', 'a,b\n1,2,3', 'a,b,c\n1\n1,2\n1,2,3', ',\n1,2', ',b\n1,',
    'a;b\n1;2', 'a\tb\n1\t2', 'a|b\n1|2', 'a;b\n1,5;2,5', 'a;b\n1', 'a b\n1 2', `${data.replaceAll('\n', '\r\n')}`, `${data.replaceAll('\n', '\r')}`,
    '"a,b","c"\n"1","2"', '"a""b",c\n1,2', '"a\nb",c\n1,2', '"a,b\n1,2', 'a"b,c\n1,2', '"a"\n1',
    `x: PRs\n${data}`, `x: prs\n${data}`, 'x: a b\n"a b",c\n1,2', `stack: normal\n${data}`, `stack: percent\n${data}`, `stack: half\n${data}`, `stack:\n${data}`,
    wide(9), wide(10), long(500), long(501),
    filled(20_000), filled(20_001), `a,b\n1,${'\u{1F600}'.repeat(9_997)}`, `a,b\n1,${'\u{1F600}'.repeat(9_998)}`,
  ].map((source) => ({ source, ok: parseChart(source).ok }));
}

export function dashboardRows({ dashboard, chartFormat, rng }) {
  return { apply: applyRows(dashboard, rng), decode: decodeRows(dashboard), chart: chartRows(chartFormat) };
}
