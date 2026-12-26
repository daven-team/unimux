// Real-app check of the Redis UI (1.0.0): the built app with a scratch data dir and home, the local Redis-like server
// (scripts/redis-test-server.mjs: password, seeded keys of every type) and the local SSH test server for a read-only tunnel
// connection. Everything is driven through the UI over CDP (palette, key browser, value panel, dialogs, console, Pub/Sub,
// server views); a separate session of the same connection reads back what the UI wrote. Screenshots go to
// D:\Projekty\_shots\100-redis-*.png. Run `npm run build:check` first. Never touches real hosts or the user's data dir; kills only the
// PIDs it started.
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { killTree, launchApp, scratchRoot, sleep, sshState, startTestServer, testHost, writeKnownHost, writeState } from './ssh-ui-lib.mjs';

async function startRedis() {
  const child = spawn(process.execPath, ['scripts/redis-test-server.mjs', '--password', 'redis-ui-pw', '--seed', '1200'], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  const info = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('redis test server did not start')), 30000);
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`redis test server exited (${code})`)); });
    child.stdout.on('data', (d) => { buf += d; const nl = buf.indexOf('\n'); if (nl >= 0) { clearTimeout(timer); resolve(JSON.parse(buf.slice(0, nl))); } });
  });
  return { ...info, stop: () => killTree(child.pid) };
}

let passed = 0;
const check = (cond, label) => { if (!cond) throw new Error(`FAILED: ${label}`); passed++; console.log(`ok - ${label}`); };
const j = JSON.stringify;
/** A row of the key tree: the first page of the seed may have only the folder of `item:*`. */
const KEY_ROW = ':is([data-testid^="redis-key-"], [data-testid^="redis-folder-"])';

const root = scratchRoot('redis-ui');
const redis = await startRedis();
const ssh = await startTestServer();
let app;
try {
  const host = testHost(ssh.port);
  writeKnownHost(root, ssh);
  writeState(root, sshState({ projectPath: join(root, 'project'), hosts: [host] }));
  app = await launchApp(root);
  const { evaluate, until, click, setValue, screenshot } = app;
  const shot = async (name) => { await sleep(250); await screenshot(`100-redis-${name}.png`); };

  // ── setup: two saved connections (the connections panel is another task; saving goes through the same API) ──
  const a = await evaluate(`window.mc.db.saveConnection({ kind: 'redis', name: 'local redis', color: '#dc382d', host: '127.0.0.1', port: ${redis.port}, user: '', dbIndex: 0, tls: 'disable', ssh: null, readOnly: false }, { set: 'redis-ui-pw' })`);
  const b = await evaluate(`window.mc.db.saveConnection({ kind: 'redis', name: 'vps redis', color: '#a78bfa', host: 'localhost', port: 6379, user: '', dbIndex: 0, tls: 'disable', ssh: { hostId: ${j(host.id)}, dbHost: '127.0.0.1', dbPort: ${redis.port} }, readOnly: true }, { set: 'redis-ui-pw' })`);
  check(a.ok && b.ok, 'two Redis connections are saved (direct, and read-only through SSH)');
  // A separate session that reads back what the UI wrote.
  const opened = await evaluate(`window.mc.db.connect(${j(a.connection.id)})`);
  if (!opened.ok) throw new Error(`FAILED: the probe session did not open: ${j(opened)}`);
  const probe = opened.sessionId;
  // A session that failed, or asks for the password that was just saved, says so at once.
  const probeState = () => evaluate(`window.mc.db.sessions().then((r) => {
    const s = r.sessions.find((x) => x.id === ${j(probe)});
    const asked = r.prompts.find((x) => x.sessionId === ${j(probe)})?.prompt.kind;
    return { state: s?.state ?? 'gone', ...(s?.error && { error: s.error, message: s.message }), ...(asked && { asked }) }; })`);
  let state = await probeState();
  for (const end = Date.now() + 30000; state.state === 'connecting' && !state.asked && Date.now() < end; state = await probeState()) await sleep(100);
  if (state.state !== 'connected') throw new Error(`FAILED: the probe session does not connect: ${j(state)}`);
  check(true, 'a probe session connects with the saved password');
  const cmd = (...argv) => evaluate(`window.mc.db.redis.command(${j(probe)}, { argv: ${j(argv)} }).then((r) => r.ok ? r.value.reply : r)`);

  // Helpers on the page: React inputs, form submits, Select options, rows by title.
  const submit = (selector) => evaluate(`(() => { const f = document.querySelector(${j(selector)}); if (!f) throw new Error('no form ' + ${j(selector)}); f.requestSubmit(); return true; })()`);
  /** An item of a "..." menu, by its data-action; a further id is one of its submenu. */
  const fromMenu = async (more, ...ids) => {
    await click(more);
    for (const id of ids) {
      await until(`!!document.querySelector('[role^="menuitem"][data-action="${id}"]')`, `menu item ${id}`);
      await click(`[role^="menuitem"][data-action="${id}"]`);
    }
  };
  const HEAD = '[data-testid="redis-more"]', VALUE = '[data-testid="right-panel-more"]';
  /** The switch of the head; where a value beside it leaves too little room, the console is in "...". */
  const toConsole = async () => {
    if (await evaluate(`!!document.querySelector('[data-testid="redis-view-btn"]')`)) await click('[data-testid="redis-view-btn"]', 'Konsola');
    else await fromMenu(HEAD, 'redis-console');
  };
  const textOf = (selector) => evaluate(`document.querySelector(${j(selector)})?.textContent ?? ''`);
  const count = (selector) => evaluate(`document.querySelectorAll(${j(selector)}).length`);
  const openPalette = async (query, item) => {
    await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true })), true`);
    await until(`!!document.querySelector('[data-testid="palette-input"]')`, 'palette');
    await setValue('[data-testid="palette-input"]', query);
    await until(`[...document.querySelectorAll('[data-testid="palette-item"]')].some((e) => e.textContent.includes(${j(item)}))`, `palette item ${item}`);
    await click('[data-testid="palette-item"]', item);
  };
  const keyRow = (name) => `[...document.querySelectorAll('[data-testid^="redis-key-"]')].find((e) => e.dataset.key === ${j(name)})`;
  const search = async (pattern) => {
    await setValue('[data-testid="redis-search"]', pattern);
    await evaluate(`document.querySelector('[data-testid="redis-search"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })), true`);
  };
  const openKey = async (name) => {
    await search(name);
    await until(`!!${keyRow(name)}`, `key row ${name}`);
    await evaluate(`${keyRow(name)}.click(), true`);
    await until(`(document.querySelector('[data-testid="right-panel-title"]')?.textContent ?? '').endsWith(${j(name)})`, `value panel of ${name}`);
  };
  const confirmDialog = async (button) => {
    await until(`!!document.querySelector('[data-testid="dialog-confirm-foot"]')`, 'confirm dialog');
    await click('[data-testid="dialog-confirm-foot"] button', button);
  };

  // ── key browser ──
  await openPalette('Redis', 'local redis: Klucze');
  await until(`!!document.querySelector('[data-testid="redis-browser"] ${KEY_ROW}')`, 'key browser connected with keys', 30000);
  check((await textOf('[data-testid="workspace-tabs"] [data-testid^="workspace-tab-"][data-db-kind="redis"]')).includes('local redis'), 'the key browser opens as a tab of the top strip with the connection name');
  check((await textOf('[data-testid="redis-head"]')).includes('db0'), 'the head names the DB');
  check(await evaluate(`[...document.querySelectorAll('[data-testid^="redis-folder-"]')].some((r) => r.textContent.includes('item') && /\\d{3}/.test(r.textContent))`), 'keys group into a ":"-tree: folder "item" with its count');
  check(!!(await evaluate(`!!document.querySelector('[data-testid="redis-load-more"]')`)), 'a first page of keys is loaded with "Wczytaj więcej"');
  await click('[data-testid="redis-load-more"]');
  await until(`(document.querySelector('[data-testid="redis-loaded"]')?.textContent ?? '').match(/1[\\s ,.]?0\\d\\d/)`, 'second page');
  check(true, '"Wczytaj więcej" loads the next SCAN page');
  await shot('browser');
  await search('user:*');
  await until(`document.querySelectorAll('[data-testid^="redis-key-"]').length === 1 && !!${keyRow('user:1')}`, 'pattern user:*');
  check(true, 'pattern search (SCAN MATCH) finds user:1, and shows a flat list');
  await search('');
  await fromMenu(HEAD, 'redis-type', 'redis-type-list');
  await until(`document.querySelectorAll('[data-testid^="redis-key-"]').length === 1 && !!${keyRow('queue')}`, 'type filter');
  check(true, 'the type filter shows only the list key');
  await click('[data-testid="redis-type-shown"]');

  // ── string: a new JSON key, JSON view, edit ──
  await click('[data-testid="redis-new-key"]');
  await setValue('[data-testid="redis-new-name"]', 'json:1');
  await setValue('[data-testid="redis-new-value"]', '{"a":1,"big":12345678901234567890,"list":[1,2]}');
  await click('[data-testid="redis-create"]');
  await until(`(document.querySelector('[data-testid="right-panel-title"]')?.textContent ?? '').endsWith('json:1')`, 'new key shown');
  await until(`(document.querySelector('[data-testid="redis-string-text"]')?.value ?? '').includes('"big": 12345678901234567890')`, 'json pretty view');
  check(await evaluate(`!document.querySelector('[data-testid="redis-error-text"]') && document.querySelector('[data-testid="redis-string"]').dataset.mode === 'json'`), 'a new string key is created and shown in the JSON pretty view (big integer kept, valid)');
  await shot('string-json');
  await setValue('[data-testid="redis-string-text"]', '{\n  "a": 2,\n  "big": 12345678901234567890,\n  "list": [1, 2]\n}');
  await click('[data-testid="redis-save"]');
  await until(`(async () => { const r = await window.mc.db.redis.command(${j(probe)}, { argv: ['GET', 'json:1'] }); return r.ok && r.value.reply.v === '{"a":2,"big":12345678901234567890,"list":[1,2]}'; })()`, 'json saved');
  check(true, 'editing in the JSON view saves compact JSON with every digit');

  // ── TTL set and persist ──
  await click('[data-testid="redis-ttl-btn"]');
  await setValue('[data-testid="redis-ttl-input"]', '2h');
  await click('[data-testid="redis-ttl-save"]');
  await until(`(async () => { const r = await window.mc.db.redis.command(${j(probe)}, { argv: ['TTL', 'json:1'] }); return r.ok && Number(r.value.reply.v) > 7000; })()`, 'ttl set');
  await until(`(document.querySelector('[data-testid="redis-ttl-btn"]')?.textContent ?? '').includes('h')`, 'ttl shown');
  check(true, 'TTL is set (2h) and shown');
  await click('[data-testid="redis-ttl-btn"]');
  await click('[data-testid="redis-persist"]');
  await until(`(async () => { const r = await window.mc.db.redis.command(${j(probe)}, { argv: ['TTL', 'json:1'] }); return r.ok && r.value.reply.v === '-1'; })()`, 'persist');
  check(true, 'TTL is removed (persist)');

  // ── hash ──
  await openKey('user:1');
  await until(`[...document.querySelectorAll('[data-testid^="redis-item-"]')].some((e) => e.textContent.includes('Kraków'))`, 'hash fields');
  await evaluate(`[...document.querySelectorAll('[data-testid^="redis-item-"]')].find((e) => e.textContent.includes('name')).click(), true`);
  await until(`!!document.querySelector('[data-testid="redis-editor"] [data-testid="redis-value-text"]')`, 'hash editor');
  await setValue('[data-testid="redis-editor"] [data-testid="redis-value-text"]', 'Alicja');
  await click('[data-testid="redis-editor"] [data-testid="redis-save"]');
  await until(`(async () => { const r = await window.mc.db.redis.command(${j(probe)}, { argv: ['HGET', 'user:1', 'name'] }); return r.ok && r.value.reply.v === 'Alicja'; })()`, 'hset');
  check(true, 'a hash field is edited');
  await shot('hash');

  // ── list ──
  await openKey('queue');
  await until(`document.querySelectorAll('[data-testid^="redis-item-"]').length === 2`, 'list items');
  await click('[data-testid="redis-add"]');
  await setValue('[data-testid="redis-push-input"]', 'third');
  await click('[data-testid="redis-rpush"]');
  await until(`(async () => { const r = await window.mc.db.redis.command(${j(probe)}, { argv: ['LINDEX', 'queue', '-1'] }); return r.ok && r.value.reply.v === 'third'; })()`, 'rpush');
  await until(`document.querySelectorAll('[data-testid^="redis-item-"]').length === 3`, 'list reloaded');
  check(true, 'a list element is pushed to the right and the list shows it');

  // ── set ──
  await openKey('tags');
  await until(`document.querySelectorAll('[data-testid^="redis-item-"]').length === 2`, 'set members');
  await click('[data-testid="redis-add"]');
  await setValue('[data-testid="redis-add-member"]', 'c');
  await click('[data-testid="redis-add-save"]');
  await until(`(async () => { const r = await window.mc.db.redis.command(${j(probe)}, { argv: ['SISMEMBER', 'tags', 'c'] }); return r.ok && r.value.reply.v === '1'; })()`, 'sadd');
  check(true, 'a set member is added');

  // ── sorted set ──
  await openKey('scores');
  await until(`document.querySelectorAll('[data-testid^="redis-item-"][data-kind="zset"]').length === 2`, 'zset entries');
  check(await evaluate(`document.querySelector('[data-testid^="redis-item-"][data-kind="zset"] [data-testid="redis-entry-value"]').textContent === 'ola'`), 'sorted set shows members by score (lowest first)');
  await fromMenu(VALUE, 'redis-sort');
  await until(`document.querySelector('[data-testid^="redis-item-"][data-kind="zset"] [data-testid="redis-entry-value"]')?.textContent === 'ala'`, 'sorted desc');
  check(true, 'sorting by score flips the order');
  await evaluate(`[...document.querySelectorAll('[data-testid^="redis-item-"][data-kind="zset"]')].find((e) => e.textContent.includes('ola')).click(), true`);
  await setValue('[data-testid="redis-score-input"]', '99');
  await click('[data-testid="redis-editor"] [data-testid="redis-save"]');
  await until(`(async () => { const r = await window.mc.db.redis.command(${j(probe)}, { argv: ['ZSCORE', 'scores', 'ola'] }); return r.ok && r.value.reply.v === '99'; })()`, 'zscore');
  check(true, 'a sorted set score is edited');
  await shot('zset');

  // ── stream ──
  await openKey('events');
  await until(`document.querySelectorAll('[data-testid^="redis-item-"]').length === 1`, 'stream entries');
  await click('[data-testid="redis-add"]');
  await setValue('[data-testid="redis-xadd-field"]', 'type');
  await setValue('[data-testid="redis-xadd-value"]', 'logout');
  await click('[data-testid="redis-xadd"]');
  await until(`(async () => { const r = await window.mc.db.redis.command(${j(probe)}, { argv: ['XLEN', 'events'] }); return r.ok && r.value.reply.v === '2'; })()`, 'xadd');
  await until(`document.querySelectorAll('[data-testid^="redis-item-"]').length === 2 && document.querySelector('[data-testid^="redis-item-"]').textContent.includes('logout')`, 'stream reloaded newest first');
  check(true, 'a stream entry is added and shows first (newest first)');
  await shot('stream');

  // ── fix round 1: sorted set NX, CRLF round-trip, mixed line endings, JSON save style ──
  await openKey('scores');
  await click('[data-testid="redis-add"]');
  await setValue('[data-testid="redis-add-first"]', 'ala');
  await setValue('[data-testid="redis-add-second"]', '5');
  await click('[data-testid="redis-add-save"]');
  await until(`[...document.querySelectorAll('[data-testid="toast"]')].some((t) => t.textContent.includes('już istnieje'))`, 'zset nx refusal');
  check((await cmd('ZSCORE', 'scores', 'ala')).v === '10', 'adding a sorted-set member that exists does not overwrite its score (NX)');
  await cmd('SET', 'crlf:1', 'line one\r\nline two\r\n');
  await openKey('crlf:1');
  await until(`(document.querySelector('[data-testid="redis-string-text"]')?.value ?? '') === 'line one\\nline two\\n'`, 'crlf shown with lf');
  await setValue('[data-testid="redis-string-text"]', 'line one\nline two\nline three\n');
  await click('[data-testid="redis-save"]');
  await until(`(async () => { const r = await window.mc.db.redis.command(${j(probe)}, { argv: ['GET', 'crlf:1'] }); return r.ok && r.value.reply.v === 'line one\\r\\nline two\\r\\nline three\\r\\n'; })()`, 'crlf kept');
  check(true, 'editing a CRLF value keeps its CRLF line endings');
  await cmd('SET', 'mixed:1', 'a\r\nb\nc');
  await openKey('mixed:1');
  await until(`!!document.querySelector('[data-testid="redis-string-text"]')?.readOnly && [...document.querySelectorAll('[data-testid="redis-note"] button')].some((b) => b.textContent.includes('Hex'))`, 'mixed read-only');
  check(true, 'a value with mixed line endings is read-only as text, with "edit as hex"');
  await cmd('SET', 'json:spaced', '{"a": 1}');
  await openKey('json:spaced');
  await until(`(document.querySelector('[data-testid="redis-string-text"]')?.value ?? '').includes('"a": 1')`, 'json view');
  await setValue('[data-testid="redis-string-text"]', '{\n  "a": 5\n}');
  await click('[data-testid="redis-save"]');
  await until(`(document.querySelector('[data-testid="dialog-confirm-title"]')?.textContent ?? '').includes('JSON')`, 'json style question');
  check(true, 'saving JSON that has its own formatting asks: formatted or compact');
  await confirmDialog('Kompaktowy');
  await until(`(async () => { const r = await window.mc.db.redis.command(${j(probe)}, { argv: ['GET', 'json:spaced'] }); return r.ok && r.value.reply.v === '{"a":5}'; })()`, 'json compact saved');
  check(true, 'the chosen JSON style is saved');

  // ── final review: an unsaved value survives a tab switch (click and Mod+Tab); closing its tab asks ──
  const key = async (code, keyName, vk, modifiers) => {
    for (const type of ['rawKeyDown', 'keyUp']) await app.cdp('Input.dispatchKeyEvent', { type, key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
  };
  const browserTab = `[...document.querySelectorAll('[data-testid="workspace-tabs"] [data-testid^="workspace-tab-"][data-db-kind="redis"]')].find((t) => t.querySelector('[data-testid="tab-host-tag"]')?.textContent === 'db0')`;
  const shownText = `(document.querySelector('[data-testid="redis-string-text"]')?.value ?? '')`;
  // The question below counts 2: this string edit and the sorted-set add form that stayed open after its refused NX add above.
  await cmd('SET', 'draft:1', 'original');
  await openKey('draft:1');
  await until(`${shownText} === 'original'`, 'draft key shown');
  await setValue('[data-testid="redis-string-text"]', 'edited, not saved');
  await fromMenu(HEAD, 'redis-info');
  await until(`!document.querySelector('[data-testid="redis-string-text"]') && !!document.querySelector('[data-testid="redis-server"]')`, 'another tab in front', 30000);
  await evaluate(`${browserTab}.click(), true`);
  await until(`${shownText} === 'edited, not saved'`, 'draft after a click on the tab');
  check(true, 'an unsaved string edit is still there after another tab was in front (click back)');
  await evaluate(`document.activeElement?.blur(), true`);
  // 1.1.1: Ctrl+Tab goes to the recently used tab when Ctrl is released; a second tap comes back.
  const ctrlTab = async () => {
    await app.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, modifiers: 2 });
    await key('Tab', 'Tab', 9, 2);
    await app.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, modifiers: 0 });
  };
  await ctrlTab();
  await until(`!document.querySelector('[data-testid="redis-string-text"]')`, 'Ctrl+Tab to the recently used tab');
  await ctrlTab();
  await until(`${shownText} === 'edited, not saved'`, 'draft after Ctrl+Tab back');
  check((await cmd('GET', 'draft:1')).v === 'original', 'Mod+Tab away and back keeps the unsaved edit, and nothing was written');
  await evaluate(`${browserTab}.querySelector('[data-testid="tab-close"]').click(), true`);
  await until(`(document.querySelector('[data-testid="dialog-confirm-title"]')?.textContent ?? '').includes('Redis')`, 'close question');
  check(await evaluate(`[...document.querySelectorAll('[data-testid="dialog-confirm-foot"] button')].map((b) => b.textContent.trim()).join('|') === 'Anuluj|Zapisz|Odrzuć zmiany'`)
    && (await textOf('[data-testid="dialog-confirm-body"]')).includes('Niezapisane wartości Redis: 2'), 'closing a Redis tab with an unsaved value asks: Save / Discard / Cancel');
  await shot('close-draft');
  await click('[data-testid="dialog-confirm-foot"] button', 'Anuluj');
  await until(`!document.querySelector('[data-testid="dialog-confirm-foot"]')`, 'question closed');
  check(await evaluate(`!!(${browserTab})`) && await evaluate(`${shownText} === 'edited, not saved'`), 'Cancel keeps the tab and the unsaved edit');
  await evaluate(`${browserTab}.querySelector('[data-testid="tab-close"]').click(), true`);
  await confirmDialog('Zapisz');
  await until(`(async () => { const r = await window.mc.db.redis.command(${j(probe)}, { argv: ['GET', 'draft:1'] }); return r.ok && r.value.reply.v === 'edited, not saved'; })()`, 'draft saved on close');
  await until(`!(${browserTab})`, 'tab closed after save');
  check(true, 'Save on the close question writes the value and closes the tab');
  await openPalette('Redis', 'local redis: Klucze');
  await until(`!!document.querySelector('[data-testid="redis-browser"] ${KEY_ROW}')`, 'key browser again', 30000);

  // ── binary string ──
  await search('bin*');
  await until(`[...document.querySelectorAll('[data-testid^="redis-key-"]')].some((e) => e.dataset.key.startsWith('bin'))`, 'binary key');
  await evaluate(`[...document.querySelectorAll('[data-testid^="redis-key-"]')].find((e) => e.dataset.key.startsWith('bin')).click(), true`);
  await until(`(document.querySelector('[data-testid="redis-string-text"]')?.value ?? '') === 'de ad be ef'`, 'hex view');
  check(await evaluate(`document.querySelector('[data-testid="right-panel"]').textContent.includes('string · bin') && document.querySelector('[data-testid="redis-string"]').dataset.mode === 'hex'`), 'a binary key says so, and its value shows as hex');
  await shot('binary');

  // ── rename with overwrite confirmation ──
  await openKey('json:1');
  await fromMenu(VALUE, 'redis-rename');
  await setValue('[data-testid="redis-rename-input"]', 'tags');
  await click('[data-testid="redis-rename-save"]');
  await until(`!!document.querySelector('[data-testid="dialog-confirm-foot"]') && document.querySelector('[data-testid="dialog-confirm-title"]').textContent.includes('tags')`, 'overwrite question');
  check(true, 'renaming onto an existing key asks before overwriting');
  await confirmDialog('Nadpisz');
  await until(`(async () => { const r = await window.mc.db.redis.command(${j(probe)}, { argv: ['TYPE', 'tags'] }); const g = await window.mc.db.redis.command(${j(probe)}, { argv: ['EXISTS', 'json:1'] }); return r.ok && r.value.reply.v === 'string' && g.value.reply.v === '0'; })()`, 'renamed');
  check(true, 'the rename overwrites after the confirmation');

  // ── delete by pattern with the count ──
  await search('');
  await fromMenu(HEAD, 'redis-pattern-delete');
  await setValue('[data-testid="redis-pattern-input"]', 'item:1*');
  await click('[data-testid="redis-pattern-run"]');
  await until(`(document.querySelector('[data-testid="redis-pattern-run"]')?.textContent ?? '').includes('311')`, 'pattern count');
  check(true, 'delete by pattern counts first (311 keys for item:1*)');
  await shot('pattern-delete');
  await click('[data-testid="redis-pattern-run"]');
  await until(`!document.querySelector('[data-testid="redis-pattern-run"]')`, 'pattern delete finished').catch(async (e) => { console.log('dialog:', await textOf('[data-testid="redis-dialog"]')); throw e; });
  await until(`(async () => { const r = await window.mc.db.redis.countPattern(${j(probe)}, 'item:1*'); return r.ok && r.value.count === 0; })()`, 'pattern deleted')
    .catch(async (e) => { console.log('probe:', j(await evaluate(`window.mc.db.redis.countPattern(${j(probe)}, 'item:1*')`)), 'toast:', await textOf('[data-testid="toast"]')); throw e; });
  check(true, 'the confirmed delete removes exactly the counted keys');

  // ── multi-select delete ──
  await search('item:2*');
  await until(`document.querySelectorAll('[data-testid^="redis-key-"]').length > 3`, 'item:2 keys');
  await evaluate(`[...document.querySelectorAll('[data-testid^="redis-key-"]')].slice(0, 3).forEach((c, i) => c.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: i === 0, shiftKey: i > 0 }))), true`);
  await until(`(document.querySelector('[data-testid="redis-foot"]')?.textContent ?? '').includes('3')`, 'selected 3');
  await click('[data-testid="redis-delete-selected"]');
  await until(`(document.querySelector('[data-testid="dialog-confirm-body"]')?.textContent ?? '').includes('3')`, 'delete selected confirmation with count');
  check(true, 'deleting the selection asks with the count');
  await confirmDialog('Usuń (3)');
  await until(`(async () => { const r = await window.mc.db.redis.countPattern(${j(probe)}, 'item:2*'); return r.ok && r.value.count === 108; })()`, 'deleted 3');
  check(true, 'the selected keys are deleted');

  // ── fix round 1: a folder with glob characters deletes only its own keys; keyboard navigation ──
  await cmd('SET', 'a[1]:x', '1');
  await cmd('SET', 'a1:x', '2');
  await search('');
  const folderRow = `[...document.querySelectorAll('[data-testid^="redis-folder-"]')].find((r) => r.querySelector('[data-testid="redis-row-name"]')?.textContent === 'a[1]')`;
  // The newest keys come last in SCAN and more than one page is left: the next page brings the folder.
  await until(`!document.querySelector('[data-testid="redis-load-more"]')?.disabled && (document.querySelector('[data-testid="redis-loaded"]')?.textContent ?? '').includes('500')`, 'first page of all keys');
  check(!(await evaluate(`!!${folderRow}`)), 'a new key at the end of the scan is not on the first page');
  await click('[data-testid="redis-load-more"]');
  await until(`!!${folderRow}`, 'folder a[1]');
  await evaluate(`(() => { const r = ${folderRow}; const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: b.left + 20, clientY: b.top + 8 })); return true; })()`);
  await until(`[...document.querySelectorAll('[role=menuitem]')].some((b) => b.textContent.includes('a\\\\[1\\\\]:*'))`, 'escaped folder pattern in the menu');
  await evaluate(`[...document.querySelectorAll('[role=menuitem]')].find((b) => b.textContent.includes('a\\\\[1\\\\]:*')).click(), true`);
  await until(`document.querySelector('[data-testid="redis-pattern-input"]')?.value === 'a\\\\[1\\\\]:*'`, 'escaped pattern prefilled');
  await click('[data-testid="redis-pattern-run"]');
  await until(`(document.querySelector('[data-testid="redis-pattern-run"]')?.textContent ?? '').includes(' 1 ')`, 'folder count 1');
  check(await evaluate(`(document.querySelector('[data-testid="redis-where"]')?.textContent ?? '').includes('local redis · db0')`), 'the pattern delete names the connection and DB');
  await click('[data-testid="redis-pattern-run"]');
  await until(`(async () => { const a = await window.mc.db.redis.command(${j(probe)}, { argv: ['EXISTS', 'a[1]:x'] }); const b = await window.mc.db.redis.command(${j(probe)}, { argv: ['EXISTS', 'a1:x'] }); return a.ok && b.ok && a.value.reply.v === '0' && b.value.reply.v === '1'; })()`, 'folder delete');
  check(true, 'deleting folder a[1]: removes only its key, not a1:x (glob characters escaped)');
  await search('user:*');
  await until(`!!${keyRow('user:1')}`, 'user:1 row');
  await evaluate(`(() => { const l = document.querySelector('[data-testid="redis-keys-list"]'); l.focus(); l.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); return true; })()`);
  await until(`(document.querySelector('[data-testid="right-panel-title"]')?.textContent ?? '').endsWith('user:1')`, 'keyboard open');
  check(await evaluate(`!!document.querySelector('[data-testid="redis-keys-list"][aria-activedescendant]')`), 'the keys are a tree for the keyboard: the arrow key opens the key');

  // ── console ──
  await toConsole();
  await until(`!!document.querySelector('[data-testid="redis-console-line"]') && !document.querySelector('[data-testid="redis-console-line"]').readOnly`, 'console', 30000);
  const run = async (line) => {
    await until(`!document.querySelector('[data-testid="redis-console-line"]').readOnly`, 'console ready');
    await setValue('[data-testid="redis-console-line"]', line);
    await evaluate(`document.querySelector('[data-testid="redis-console-line"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })), true`);
  };
  await setValue('[data-testid="redis-console-line"]', 'hge');
  await until(`[...document.querySelectorAll('[data-testid="redis-suggest"] li')].map((e) => e.textContent).join() === 'HGET,HGETALL'`, 'completion');
  check(true, 'the console completes command names');
  await run('SET greeting hello');
  await until(`[...document.querySelectorAll('[data-testid="redis-reply"][data-kind="simple"]')].some((e) => e.textContent === 'OK')`, 'OK reply');
  await run('HGETALL user:1');
  await until(`!!document.querySelector('[data-testid="redis-reply"][data-kind="map"]')`, 'map reply').catch(async (e) => { console.log('console:', await textOf('[data-testid="redis-console-log"]'), 'modal:', await textOf('[data-testid="dialog-confirm"]')); throw e; });
  await run('LRANGE queue 0 -1');
  await until(`!!document.querySelector('[data-testid="redis-reply"][data-kind="array"]')`, 'array reply');
  await run('LLEN queue');
  await until(`!!document.querySelector('[data-testid="redis-reply"][data-kind="integer"]')`, 'integer reply').catch(async (e) => { console.log('console:', await textOf('[data-testid="redis-console-log"]'), 'input:', await evaluate(`document.querySelector('[data-testid="redis-console-line"]').value`)); throw e; });
  await run('GET nothing-here');
  await until(`!!document.querySelector('[data-testid="redis-reply"][data-kind="nil"]')`, 'nil reply');
  check(true, 'console replies render by type (simple, map, array, integer, nil)');
  await run('FLUSHDB');
  await until(`!!document.querySelector('[data-testid="dialog-confirm-foot"]') && (document.querySelector('[data-testid="dialog-confirm-body"]')?.textContent ?? '').includes('FLUSHDB')`, 'dangerous confirm');
  check(true, 'a dangerous command asks first and shows the command');
  await click('[data-testid="dialog-confirm-foot"] button', 'Anuluj');
  await until(`[...document.querySelectorAll('[data-testid="redis-console-note"][data-tone="info"]')].some((e) => e.textContent.includes('Anulowano'))`, 'cancelled');
  check((await cmd('DBSIZE')).v !== '0', 'cancelling keeps the data');
  await run('SUBSCRIBE news');
  await until(`[...document.querySelectorAll('[data-testid="redis-console-note"][data-tone="error"]')].some((e) => e.textContent.includes('Pub/Sub'))`, 'subscribe refusal');
  check(true, 'SUBSCRIBE is refused in the console with a hint to Pub/Sub');
  await evaluate(`document.querySelector('[data-testid="redis-console-line"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })), true`);
  await until(`document.querySelector('[data-testid="redis-console-line"]').value === 'SUBSCRIBE news'`, 'history');
  check(true, 'the up arrow brings back the last command');
  await run('AUTH secret-pw-xyz');
  await run('CONFIG SET requirepass hunter2-xyz');
  await until(`!!document.querySelector('[data-testid="dialog-confirm-foot"]')`, 'config set asks');
  check(await evaluate(`(document.querySelector('[data-testid="dialog-confirm-body"]')?.textContent ?? '').includes('local redis · db0')`), 'a dangerous command names the connection and DB');
  await click('[data-testid="dialog-confirm-foot"] button', 'Anuluj');
  await until(`[...document.querySelectorAll('[data-testid="redis-console-cmd"]')].some((e) => e.textContent.includes('requirepass ***'))`, 'masked line');
  const stored = await evaluate(`Object.keys(localStorage).filter((k) => k.startsWith('mc-redis-history')).map((k) => localStorage.getItem(k)).join('\\n')`);
  check(!stored.includes('secret-pw-xyz') && !stored.includes('hunter2-xyz') && !stored.includes('AUTH') && stored.includes('requirepass ***'), 'the console history never stores passwords (AUTH left out, CONFIG SET requirepass masked)');
  await setValue('[data-testid="redis-console-line"]', '');
  await shot('console');

  // ── Pub/Sub ──
  await fromMenu(HEAD, 'redis-pubsub');
  await until(`!!document.querySelector('[data-testid="redis-sub-input"]')`, 'pubsub', 30000);
  await setValue('[data-testid="redis-sub-input"]', 'news');
  await click('[data-testid="redis-sub"]');
  await until(`document.querySelectorAll('[data-testid="redis-sub-chip"]').length === 1`, 'first chip');
  await setValue('[data-testid="redis-sub-input"]', 'ev:*');
  await click('[data-testid="redis-sub"]');
  await until(`document.querySelectorAll('[data-testid="redis-sub-chip"]').length === 2`, 'chips').catch(async (e) => { console.log('pubsub:', await textOf('[data-testid="redis-pubsub"]'), 'toast:', await textOf('[data-testid="toast"]')); throw e; });
  check(true, 'subscriptions to a channel and a pattern show as chips');
  await setValue('[data-testid="redis-pub-channel"]', 'news');
  await setValue('[data-testid="redis-pub-message"]', '{"title":"hello","n":1}');
  await click('[data-testid="redis-publish-btn"]');
  await setValue('[data-testid="redis-pub-channel"]', 'ev:login');
  await setValue('[data-testid="redis-pub-message"]', 'user 1');
  await click('[data-testid="redis-publish-btn"]');
  await cmd('PUBLISH', 'news', 'from the probe');
  await until(`document.querySelectorAll('[data-testid^="redis-msg-"]').length === 3`, 'messages', 15000);
  check(await evaluate(`[...document.querySelectorAll('[data-testid^="redis-msg-"]')].some((r) => r.textContent.includes('ev:login') && r.textContent.includes('ev:*'))`), 'published messages arrive live, with the matching pattern');
  await evaluate(`[...document.querySelectorAll('[data-testid^="redis-msg-"]')].find((r) => r.textContent.includes('title')).click(), true`);
  await until(`(document.querySelector('[data-testid="redis-message-body"]')?.textContent ?? '').includes('"title": "hello"')`, 'json pretty');
  check(true, 'a JSON payload shows pretty in the detail');
  await shot('pubsub');
  await click('[data-testid="redis-pause"]');
  await cmd('PUBLISH', 'news', 'while paused');
  await until(`(document.querySelector('[data-testid="redis-pause"]')?.textContent ?? '').includes('1')`, 'held while paused');
  check(await count('[data-testid^="redis-msg-"]') === 3, 'pause holds new messages back and counts them');
  await click('[data-testid="redis-pause"]');
  await until(`document.querySelectorAll('[data-testid^="redis-msg-"]').length === 4`, 'resume');
  await setValue('[data-testid="redis-messages-filter"]', 'paused');
  await until(`document.querySelectorAll('[data-testid^="redis-msg-"]').length === 1`, 'filter');
  check(true, 'resume shows them and the filter narrows the list');

  // ── server info ──
  await fromMenu(HEAD, 'redis-info');
  await until(`(document.querySelector('[data-testid="redis-server"]')?.textContent ?? '').includes('7.2.4')`, 'info', 30000);
  check(await evaluate(`[...document.querySelectorAll('[data-testid="redis-info-card"] h3')].map((h) => h.textContent).includes('Pamięć')`), 'INFO shows the summary and readable groups');
  await shot('info');
  await click('[data-testid="redis-server"] [data-testid="redis-seg"] button', 'Wolne polecenia');
  await until(`[...document.querySelectorAll('[data-testid="redis-table"] td')].some((e) => e.textContent === 'KEYS *')`, 'slowlog');
  await click('[data-testid="redis-server"] [data-testid="redis-seg"] button', 'Klienci');
  await until(`document.querySelectorAll('[data-testid="redis-table"] tbody tr').length >= 2`, 'clients');
  check(true, 'SLOWLOG and CLIENT LIST tables');

  const sessionsOfA = await evaluate(`(async () => (await window.mc.db.sessions()).sessions.filter((s) => s.connectionId === ${j(a.connection.id)}).length)()`);
  check(sessionsOfA === 3, `keys, Pub/Sub and server views of one DB share one session (sessions of the connection: ${sessionsOfA}, expected 3 = shared + console + probe)`);

  // ── read-only connection through the SSH tunnel ──
  // Through the connections panel this time: the connection menu opens its key browser (a click on a Redis connection
  // unfolds its DBs in the panel and asks for the SSH password there, since 1.0.x).
  await click('[data-testid="rail-tile-db"]');
  const vpsRow = `[...document.querySelectorAll('[data-testid="db-tree"] [role=treeitem]')].find((r) => r.querySelector('[data-testid="db-name"]')?.textContent === 'vps redis')`;
  await until(`!!${vpsRow}`, 'Redis connection in the panel');
  await evaluate(`(() => { const r = ${vpsRow}; const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: b.left + 20, clientY: b.top + 8 })); return true; })()`);
  await until(`[...document.querySelectorAll('[role=menuitem]')].some((b) => b.textContent.includes('Konsola'))`, 'Redis entries in the connection menu');
  check(true, 'the connections panel offers the Redis views in the connection menu');
  await evaluate(`[...document.querySelectorAll('[role=menuitem]')].find((b) => b.textContent.includes('Otwórz klucze')).click(), true`);
  await until(`!!document.querySelector('[data-testid="redis-card"] input[type=password]')`, 'SSH password prompt in the tab', 30000);
  await shot('login');
  await setValue('[data-testid="redis-card"] input[type=password]', ssh.password);
  await submit('[data-testid="redis-card"] form');
  await until(`!!document.querySelector('[data-testid="redis-browser"] ${KEY_ROW}')`, 'tunnel connected', 30000);
  check(await evaluate(`!!document.querySelector('[data-testid="redis-ro"]')`), 'the tunnel connection shows read-only');
  check(await count('[data-testid="redis-new-key"]') === 0 && await count('[data-testid="redis-delete-selected"]') === 0, 'no "new key" or delete controls on a read-only connection');
  await openKey('user:1');
  await until(`[...document.querySelectorAll('[data-testid^="redis-item-"]')].some((e) => e.textContent.includes('city'))`, 'ro hash fields');
  await evaluate(`[...document.querySelectorAll('[data-testid^="redis-item-"]')].find((e) => e.textContent.includes('city')).click(), true`);
  await until(`!!document.querySelector('[data-testid="redis-editor"] [data-testid="redis-value-text"]')`, 'ro editor');
  check(await count('[data-testid="redis-editor"] [data-testid="redis-save"]') === 0 && await count('[data-testid="redis-add"]') === 0, 'the value panel has no edit controls on a read-only connection');
  await shot('readonly');
  await toConsole();
  await until(`!!document.querySelector('[data-testid="redis-console-line"]') && !document.querySelector('[data-testid="redis-console-line"]').readOnly`, 'ro console', 30000);
  await run('SET x 1');
  await until(`[...document.querySelectorAll('[data-testid="redis-console-note"][data-tone="error"]')].some((e) => e.textContent.includes('tylko do odczytu'))`, 'ro refusal');
  check((await cmd('EXISTS', 'x')).v === '0', 'a write in the console of a read-only connection is refused with a clear message');

  // ── fix round 1: a disconnect from the panel reads "Rozłączono" ──
  if (!(await evaluate(`!!document.querySelector('[data-testid="db-panel"]')`))) await click('[data-testid="rail-tile-db"]');
  await until(`!!${vpsRow}`, 'vps row');
  await evaluate(`(() => { const r = ${vpsRow}; const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: b.left + 20, clientY: b.top + 8 })); return true; })()`);
  await until(`[...document.querySelectorAll('[role=menuitem]')].some((b) => b.textContent.trim() === 'Rozłącz')`, 'disconnect entry');
  await evaluate(`[...document.querySelectorAll('[role=menuitem]')].find((b) => b.textContent.trim() === 'Rozłącz').click(), true`);
  await until(`(document.querySelector('[data-testid^="db-tab-"][data-kind="redis"] [role="status"]')?.textContent ?? '').startsWith('Rozłączono')`, 'disconnected card', 20000);
  check(true, 'after "Rozłącz" the Redis tab says "Rozłączono" (not a failure) and offers to connect again');

  // ── tabs close their sessions ──
  await evaluate(`(() => { for (const b of [...document.querySelectorAll('[data-testid="workspace-tabs"] [data-testid^="workspace-tab-"][data-db-kind="redis"] [data-testid="tab-close"]')]) b.click(); return true; })()`);
  await until(`(async () => (await window.mc.db.sessions()).sessions.filter((s) => s.id !== ${j(probe)}).length === 0)()`, 'sessions closed with their tabs', 20000);
  check(true, 'closing the Redis tabs ends their sessions');
  await evaluate(`window.mc.db.disconnect(${j(probe)})`);
  console.log(`Redis UI real-app check passed (${passed} checks)`);
} finally {
  await app?.close();
  redis.stop();
  ssh.stop();
  try { rmSync(root, { recursive: true, force: true }); } catch { /* a locked file stays until the next run */ }
}
