// Real-app SSH checks: node scripts/verify-ssh-ui.mjs [part ...]   (npm run build:check first)
// With no argument every part runs. Screenshots: D:\Projekty\_shots\ssh-*.png
// SSH_CHECK_LANGUAGE=en runs a part with the English UI (the `cell` part uses the TEXT table; screenshots get an -en suffix).
// Only the local test server (scripts/ssh-test-server.mjs on 127.0.0.1) is used; scratch dirs are deleted afterwards.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import ssh2 from 'ssh2';
import { join } from 'node:path';
import { connected, connectWithPassword, LANGUAGE, launchApp, sleep, scratchRoot, sshState, startTestServer, testHost, writeKnownHost, writeState } from './ssh-ui-lib.mjs';
import { removeScratch } from './app-env.mjs';
import { openSftp, openSshList } from './demo-workspace.mjs';
import { tid } from './testids.mjs';

/** Expression: the xterm buffer text of every cell of the active tab, in cell order (what the terminal really shows, not a screenshot). */
const CELL_BUFFERS = `(() => { const s = window.__mc.useStore.getState().s; const p = s.projects.find((x) => x.id === s.activeProjectId); const t = p.tabs.find((x) => x.id === p.activeTabId);
  return t.cells.map((c) => { const b = window.__mc.terminals.entries.get(c.id)?.term.buffer.active; if (!b) return ''; let text = ''; for (let i = 0; i < b.length; i++) text += (b.getLine(i)?.translateToString(true) ?? '') + '\\n'; return text; }); })()`;
const hasLine = (index, line) => `${CELL_BUFFERS}[${index}].split('\\n').some((l) => l.trim() === ${JSON.stringify(line)})`;
/** UI texts the checks click on or wait for, per language of SSH_CHECK_LANGUAGE (only the `cell` part is language-aware). */
const TEXT = {
  pl: { connect: 'Połącz', trust: 'Zaufaj i zapisz', disconnect: 'Rozłącz', reconnect: 'Połącz', crashed: 'Proces terminali został uruchomiony ponownie', crashedShort: 'Proces terminali', restartToast: 'Proces terminali się zrestartował', resumeToast: 'wznawiam rozmowy' },
  en: { connect: 'Connect', trust: 'Trust and save', disconnect: 'Disconnect', reconnect: 'Connect', crashed: 'The terminal process was restarted', crashedShort: 'The terminal process', restartToast: 'The terminal process restarted', resumeToast: 'resuming conversations' },
}[LANGUAGE];
if (!TEXT) throw new Error(`SSH_CHECK_LANGUAGE=${LANGUAGE} has no TEXT entry`);
/** The pencil of a host opens it in the right panel. */
const editHost = (app, name) => app.evaluate(`(() => { const row = [...document.querySelectorAll('[data-testid^="ssh-tile-"]')].find((t) => t.textContent.includes(${JSON.stringify(name)})); row.querySelector('[data-testid="ssh-host-edit"]').click(); return true; })()`);
/** The row of the vault, for a picture: it stands far down among the advanced settings. */
const showVault = (app) => app.evaluate(`(document.querySelector('[data-settings-row="advanced.ssh-vault"]').scrollIntoView({ block: 'center' }), true)`);
/** The known hosts, from the "..." of the SSH panel. */
const openKnownHosts = async (app) => {
  await openSshList(app);
  await app.click('[data-testid="ssh-panel-more"]');
  await app.click('[data-testid="context-menu"] [data-action="known-hosts"]');
};
/** Brings a grid to the front (grid tabs select on mousedown). */
const showGrid = (app, name = '') => app.evaluate(`[...document.querySelectorAll('[data-testid="workspace-tabs"] [data-testid^="workspace-tab-"][data-kind="grid"]')].find((t) => t.textContent.includes(${JSON.stringify(name)})).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))`);
/** Settings over the window, and gone again with their X. */
const openSettings = async (app) => {
  await app.click(tid('titlebar-settings'));
  await app.until(`!!document.querySelector('${tid('settings-screen')}:not([inert])')`, 'Settings over the window');
};
const closeSettings = async (app) => {
  await app.click(tid('settings-close'));
  await app.until(`!document.querySelector('${tid('settings-screen')}')`, 'Settings closed');
};
/** Runs the entry `title` of the palette. */
const palette = async (app, title) => {
  await app.click(tid('titlebar-search'));
  await app.until(`!!document.querySelector('[data-testid="palette-input"]')`, 'palette');
  await app.setValue('[data-testid="palette-input"]', title);
  await app.until(`document.querySelector('[data-testid="palette-item"] [role="option"][aria-selected="true"] [data-testid="palette-item-title"]')?.textContent === ${JSON.stringify(title)}`, `palette entry ${title}`);
  await app.press('Enter');
};
const PARTS = {
  /** Task 8: a prepared SSH cell shows "Połącz", the host key card, the password prompt, then the session. */
  async cell() {
    const server = await startTestServer();
    const root = scratchRoot('cell');
    try {
      const host = testHost(server.port);
      writeState(root, sshState({ projectPath: join(root, 'project'), hosts: [host], cells: [host.id] }));
      const app = await launchApp(root);
      try {
        // D5: a restored SSH cell never connects by itself.
        await app.until(`document.querySelector('[data-testid="ssh-card"] button')?.textContent === ${JSON.stringify(TEXT.connect)}`, 'connect card');
        await app.screenshot('ssh-cell-idle.png');
        await app.click('[data-testid="ssh-card"] button', TEXT.connect);
        await app.until(`!!document.querySelector('[data-testid="ssh-fingerprint"]')`, 'host key card');
        const shown = await app.evaluate(`document.querySelector('[data-testid="ssh-fingerprint"]').textContent`);
        if (!shown.includes(server.fingerprint)) throw new Error(`fingerprint mismatch: ${shown} vs ${server.fingerprint}`);
        await app.screenshot('ssh-hostkey-new.png');
        await app.click('[data-testid="ssh-card"] button', TEXT.trust);
        await connectWithPassword(app, server.password, { save: true });
        await connected(app, 1);
        // 1.0.5: the terminal holds the server greeting and no status line of the app ("[SSH ...]"); the card said it all.
        await app.until(`(() => { const t = ${CELL_BUFFERS}[0]; return t.includes('unimux test server') && !t.includes('[SSH'); })()`, 'greeting without app status lines');
        // 1.0.7: the host chip shows the host's initials; the card's title is the host's name.
        const chip = await app.evaluate(`document.querySelector('[data-testid^="cell-head-"] [data-testid="cell-name"]')?.textContent`);
        if (chip !== host.label) throw new Error(`header shows "${chip}", expected the host label`);
        await app.screenshot('ssh-cell-connected.png');
        // I2: a remote program switches on the alternate screen and mouse tracking (the echo shell echoes the escape sequences).
        const term = `(() => { const s = window.__mc.useStore.getState().s; const p = s.projects.find((x) => x.id === s.activeProjectId); const t = p.tabs.find((x) => x.id === p.activeTabId); return window.__mc.terminals.entries.get(t.cells[0].id).term; })()`;
        await app.evaluate(`(() => { const s = window.__mc.useStore.getState().s; const p = s.projects.find((x) => x.id === s.activeProjectId); const t = p.tabs.find((x) => x.id === p.activeTabId); window.__mc.terminals.post({ t: 'write', id: t.cells[0].id, data: 'echo \x1b[?1049h\x1b[?1000h\x1b[?1h' }); return true; })()`);
        await app.until(`${term}.buffer.active.type === 'alternate' && ${term}.modes.mouseTrackingMode !== 'none'`, 'remote TUI modes on');
        // R11 (1.0.5): after "Rozłącz" the card says Rozłączono with Połącz.
        await app.click('[data-testid^="cell-head-"] [data-testid="ssh-host"]');
        await app.click('[data-testid="context-menu"] [data-testid="context-menu-item"]', TEXT.disconnect);
        await app.until(`document.querySelector('[data-testid="ssh-card"][data-state~="disconnected"] [data-testid="ssh-card-reconnect"]')?.textContent === ${JSON.stringify(TEXT.reconnect)}`, 'disconnected card');
        // I2: the end of the session left the alternate screen and switched mouse tracking and app cursor keys off.
        await app.until(`${term}.buffer.active.type === 'normal' && ${term}.modes.mouseTrackingMode === 'none' && !${term}.modes.applicationCursorKeysMode`, 'modes reset after the session ended');
        await app.screenshot('ssh-cell-closed.png');
        // R13: the host key is known and the password saved, so no prompt comes up; 1.0.5: the new session starts on a clean
        // terminal (one greeting, nothing of the old session, no "[SSH ...]" line).
        await app.click('[data-testid="ssh-card-reconnect"]', TEXT.reconnect);
        await connected(app, 1);
        await app.until(`(() => { const t = ${CELL_BUFFERS}[0]; return t.split('\\n').filter((l) => l.trim() === 'unimux test server').length === 1 && !t.includes('[SSH') && !t.includes('echo'); })()`, 'reconnect on a clean terminal');
        await app.screenshot('ssh-cell-reconnected.png');
        // D5 after a Pty Host crash: the card says why and the cell never connects by itself; "Połącz" works.
        // The pty engine runs inside the app process (no Pty Host child to kill): the check build's test bridge makes its
        // supervised actor crash, which restarts it like 1.1.4's utility process.
        await app.bridge('pty', { action: 'panic', message: 'verify-ssh-ui pty host crash' });
        await app.until(`document.querySelector('[data-testid="ssh-card"][data-state~="failed"]')?.textContent.includes(${JSON.stringify(TEXT.crashed)})`, 'crash card');
        // D1: only an SSH cell was live, so the toast does not promise resumed conversations.
        await app.until(`[...document.querySelectorAll('[data-testid="toast"]')].some((t) => t.textContent === ${JSON.stringify(TEXT.restartToast)})`, 'restart toast without resuming');
        if (await app.evaluate(`[...document.querySelectorAll('[data-testid="toast"]')].some((t) => t.textContent.includes(${JSON.stringify(TEXT.resumeToast)}))`)) throw new Error('the crash toast promises resumed conversations');
        await sleep(3000);
        const after = await app.evaluate(`[!!document.querySelector('[data-testid="ssh-card"][data-state~="failed"]'), !!document.querySelector('[data-testid="ssh-card"]:not([data-kind="connect"])'), document.querySelector('[data-testid="status-ssh"]')?.title ?? '']`);
        if (!after[0] || after[1] || !after[2].includes(TEXT.crashedShort)) throw new Error(`unexpected state after the crash: ${JSON.stringify(after)}`);
        await app.screenshot('ssh-cell-after-crash.png');
        await app.click('[data-testid="ssh-card-reconnect"]', TEXT.reconnect);
        await connected(app, 1);
      } finally { await app.close(); }
      for (const file of ['state.json', 'ssh/vault.json', 'ssh/known_hosts.json']) {
        const path = join(root, 'data', file);
        if (existsSync(path) && readFileSync(path, 'utf8').includes(server.password)) throw new Error(`${file} contains the test password`);
      }
      if (!existsSync(join(root, 'data', 'ssh', 'known_hosts.json'))) throw new Error('host key was not saved');
    } finally { server.stop(); removeScratch(root); }
  },
  /** A new host from the palette in the middle: "Połącz" stores it and opens its cell; a new key is generated, dropped as a file and pasted. */
  async editors() {
    const server = await startTestServer();
    const root = scratchRoot('editors');
    try {
      writeState(root, sshState({ projectPath: join(root, 'project') }));
      // Two throwaway keys for the import paths (never the user's ~/.ssh): one dropped as a file, one pasted.
      const dropped = ssh2.utils.generateKeyPairSync('ed25519', { comment: 'dropped@check' });
      const pasted = ssh2.utils.generateKeyPairSync('ecdsa', { bits: 256, comment: 'pasted@check' });
      const keyFile = join(root, 'id_dropped');
      writeFileSync(keyFile, dropped.private);
      const app = await launchApp(root);
      try {
        const H = '[data-testid="new-form-sshHost"]', K = '[data-testid="new-form-sshKey"]', D = '[data-testid="ssh-detail"]';
        const inFront = (form) => `document.querySelector('${form}')?.hidden === false`;
        await palette(app, 'SSH: nowy host');
        await app.until(`${inFront(H)} && !!document.querySelector('${H} [data-field=address]')`, 'the form of a new host in the middle');
        await app.setValue(`${H} [data-field=address]`, '127.0.0.1');
        await app.setValue(`${H} [data-field=label]`, 'local test');
        // A half-filled form survives Settings over it.
        await openSettings(app);
        await closeSettings(app);
        await app.until(`${inFront(H)} && document.querySelector('${H} [data-field=address]').value === '127.0.0.1' && document.querySelector('${H} [data-field=label]').value === 'local test'`, 'the form with what was typed');
        await app.setValue(`${H} [data-field=port]`, String(server.port));
        await app.setValue(`${H} [data-field=username]`, 'alice');
        await app.screenshot('ssh-new-host.png');
        await app.click(`${H} [data-testid="ssh-editor-connect"]`, 'Połącz');
        await app.until(`!!document.querySelector('[data-testid^="cell-"][data-cell-id] [data-testid="ssh-fingerprint"]') && !document.querySelector('${H}')`, 'host key prompt in the new cell, the form gone');
        await app.click('[data-testid="ssh-card"] button', 'Zaufaj i zapisz');
        await connectWithPassword(app, server.password);
        await connected(app, 1);
        await openSshList(app);
        await app.until(`document.querySelector('[data-testid^="ssh-tile-"] [data-testid="ssh-state"]')?.dataset.state === 'connected'`, 'the saved host with a connected row');
        // D4: a typed passphrase does not survive another tab in front; the name does.
        await palette(app, 'SSH: nowy klucz');
        await app.until(`${inFront(K)} && !!document.querySelector('${K} [data-field=newKeyLabel]')`, 'the form of a new key');
        await app.setValue(`${K} [data-field=newKeyLabel]`, 'check key');
        await app.click(`${K} [data-testid="ssh-form-more"]`);
        await app.setValue(`${K} [data-field=newKeyPassphrase]`, 'typed-secret');
        await showGrid(app);
        await app.until(`!(${inFront(K)})`, 'grid in front');
        await app.click('[data-testid="workspace-tab-form:sshKey"]');
        await app.until(`${inFront(K)} && document.querySelector('${K} [data-field=newKeyLabel]').value === 'check key'`, 'name kept');
        if (await app.evaluate(`[...document.querySelectorAll('${K} input[type=password]')].some((e) => e.value)`)) throw new Error('a hidden form still held a typed secret');
        await app.screenshot('ssh-new-key.png');
        await app.click(`${K} [data-testid="ssh-editor-primary"]`, 'Wygeneruj klucz');
        await app.until(`!!document.querySelector('${D} [data-testid="ssh-public-key"]') && !document.querySelector('${K}')`, 'the key on the right', 60000);
        const pub = await app.evaluate(`document.querySelector('${D} [data-testid="ssh-public-key"]').textContent`);
        if (!/^ssh-ed25519 \S+ unimux@/.test(pub)) throw new Error(`unexpected public key: ${pub}`);
        await app.click(`${D} [data-testid="ssh-copy-public"]`);
        await app.screenshot('ssh-key-detail.png');
        // Drag and drop of a private key file onto the drop zone; the draft survives a grid in front.
        await palette(app, 'SSH: nowy klucz');
        await app.click(`${K} [data-testid="ssh-segmented"] button`, 'Importuj z pliku');
        await app.until(`!!document.querySelector('${K} [data-testid="ssh-drop"]')`, 'drop zone');
        const box = await app.evaluate(`(() => { const r = document.querySelector('${K} [data-testid="ssh-drop"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
        const data = { items: [], files: [keyFile], dragOperationsMask: 1 };
        for (const type of ['dragEnter', 'dragOver', 'drop']) await app.cdp('Input.dispatchDragEvent', { type, x: box.x, y: box.y, data });
        await app.until(`document.querySelector('${K} [data-testid="ssh-facts"] dd')?.textContent === 'Ed25519'`, 'dropped key draft');
        await showGrid(app);
        await app.until(`!(${inFront(K)})`, 'grid in front again');
        await app.click('[data-testid="workspace-tab-form:sshKey"]');
        await app.until(`document.querySelector('${K} [data-testid="ssh-public-key"]')?.textContent.includes('dropped@check')`, 'draft kept after the grid');
        await app.click(`${K} [data-testid="ssh-editor-primary"]`, 'Zapisz');
        await app.until(`document.querySelector('${D} [data-testid="ssh-public-key"]')?.textContent.includes('dropped@check') && !document.querySelector('${K}')`, 'dropped key stored');
        // Pasted private key text.
        await palette(app, 'SSH: nowy klucz');
        await app.click(`${K} [data-testid="ssh-segmented"] button`, 'Wklej klucz');
        await app.until(`!!document.querySelector('${K} [data-field=privateKey]')`, 'paste form');
        await app.setValue(`${K} [data-field=privateKey]`, pasted.private);
        await app.click(`${K} [data-testid="ssh-editor-primary"]`, 'Dalej');
        await app.until(`document.querySelector('${K} [data-testid="ssh-facts"] dd')?.textContent.startsWith('ECDSA')`, 'pasted key draft');
        await app.click(`${K} [data-testid="ssh-editor-primary"]`, 'Zapisz');
        await app.until(`document.querySelector('${D} [data-testid="ssh-public-key"]')?.textContent.includes('pasted@check') && !document.querySelector('${K}')`, 'pasted key stored');
        const keys = await app.evaluate(`window.mc.ssh.vaultInfo().then((v) => v.keys.map((k) => k.label))`);
        if (keys.length !== 3) throw new Error(`expected 3 keys in the vault, found ${JSON.stringify(keys)}`);
      } finally { await app.close(); }
      const vault = readFileSync(join(root, 'data', 'ssh', 'vault.json'), 'utf8');
      if (vault.includes('PRIVATE KEY') || vault.includes(server.password)) throw new Error('vault.json contains plain secrets');
      const state = readFileSync(join(root, 'data', 'state.json'), 'utf8');
      if (!state.includes('"local test"') || state.includes('PRIVATE KEY') || state.includes(server.password)) throw new Error('state.json: host missing or a secret leaked');
    } finally { server.stop(); removeScratch(root); }
  },
  /** With no project at all a host can be saved too; its row is picked on the left. */
  async editorsNoProject() {
    const root = scratchRoot('editors-noproject');
    try {
      writeState(root, { version: 1, settings: { language: 'pl', agentModeIntroDismissed: true }, sshHosts: [], projects: [], activeProjectId: null });
      const app = await launchApp(root);
      try {
        const H = '[data-testid="new-form-sshHost"]';
        await palette(app, 'SSH: nowy klucz');
        await palette(app, 'SSH: nowy host');
        await app.until(`!!document.querySelector('${H} [data-field=address]')`, 'the form without a project');
        await app.setValue(`${H} [data-field=address]`, 'example.invalid');
        await app.setValue(`${H} [data-field=username]`, 'bob');
        await app.click(`${H} [data-testid="ssh-editor-save"]`, 'Zapisz');
        await app.until(`document.querySelector('[data-testid^="ssh-tile-"][aria-selected="true"]')?.textContent.includes('example.invalid')`, 'host saved without a project');
        await app.screenshot('ssh-new-host-no-project.png');
        await sleep(2500); // state.json is written debounced
      } finally { await app.close(); }
      if (!readFileSync(join(root, 'data', 'state.json'), 'utf8').includes('"example.invalid"')) throw new Error('host not stored');
    } finally { removeScratch(root); }
  },
  /** The tool on the left: hosts as rows by group beside the grid, searchable and folding; several selected open as a grid, and so does a group; SFTP is a tab. */
  async panel() {
    const server = await startTestServer();
    const root = scratchRoot('ssh-panel');
    try {
      const hosts = [testHost(server.port, { label: 'web-1', group: 'lab' }), testHost(server.port, { label: 'web-2', group: 'lab' }), testHost(server.port, { label: 'web-3', group: 'lab' }), testHost(server.port, { label: 'pi' })];
      writeState(root, sshState({ projectPath: join(root, 'project'), hosts, cells: [hosts[3].id] }));
      const app = await launchApp(root);
      try {
        await app.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
        await openSshList(app);
        const rows = (n) => `document.querySelectorAll('[data-testid^="ssh-tile-"]').length === ${n}`;
        await app.until(`${rows(4)} && document.querySelector('[data-testid^="cell-"][data-cell-id]')?.offsetParent !== null`, 'the hosts on the left, the grid still in the middle');
        const heads = await app.evaluate(`[...document.querySelectorAll('[data-testid="ssh-group-name"]')].map((e) => e.textContent).join('|')`);
        if (heads !== 'lab|Bez grupy') throw new Error(`groups: ${heads}`);
        const heights = await app.evaluate(`[...new Set([...document.querySelectorAll('[data-testid^="ssh-tile-"]')].map((e) => e.offsetHeight))].join('|')`);
        if (heights !== '48') throw new Error(`the rows of hosts are ${heights} px high`);
        await app.screenshot('ssh-panel.png');
        // Search narrows the rows; folding a group is remembered.
        await app.setValue('[data-testid="ssh-search"] input', 'pi');
        await app.until(rows(1), 'search narrows the rows');
        await app.setValue('[data-testid="ssh-search"] input', '');
        await app.until(rows(4), 'all hosts back');
        await app.click('[data-testid="ssh-group-head"]', 'lab');
        await app.until(rows(1), 'folded group');
        if (await app.evaluate(`localStorage.getItem('mc-ssh-groups-v1')`) !== '["lab"]') throw new Error('fold state not stored');
        await app.click('[data-testid="ssh-group-head"]', 'lab');
        await app.until(rows(4), 'expanded group');
        // A click only picks; Ctrl and a click take several, whose count and grid are in the foot.
        await app.click('[data-testid^="ssh-tile-"]', 'web-1');
        await app.until(`document.querySelectorAll('[data-testid^="ssh-tile-"][aria-selected="true"]').length === 1 && !document.querySelector('[data-testid="ssh-detail"]') && !document.querySelector('[data-testid="ssh-panel-selection"]')`, 'a click picked the row');
        await app.evaluate(`([...document.querySelectorAll('[data-testid^="ssh-tile-"]')].find((t) => t.textContent.includes('pi')).dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true })), true)`);
        await app.until(`document.querySelectorAll('[data-testid^="ssh-tile-"][aria-selected="true"]').length === 2 && document.querySelector('[data-testid="ssh-open-grid"]')?.textContent === 'Otwórz siatkę'`, 'two hosts selected');
        await app.screenshot('ssh-panel-selected.png');
        await app.evaluate(`document.querySelector('[data-testid="ssh-tree"]').focus()`);
        await app.press('Escape');
        await app.until(`!document.querySelector('[data-testid="ssh-panel-selection"]')`, 'Esc cleared the selection');
        // SFTP is a tab: a page hides it, and it comes back with the same list of hosts.
        await openSftp(app);
        await app.until(`!!document.querySelector('[data-testid="sftp-picker"]') && document.querySelectorAll('[data-testid="sftp-host-option"]').length === 4 && !!document.querySelector('[data-testid="ssh-panel"]')`, 'SFTP with its list of hosts, the panel still on the left');
        await showGrid(app);
        await app.until(`getComputedStyle(document.querySelector('[data-testid="sftp-workspace"]')).display === 'none'`, 'grid in front of SFTP');
        await openSftp(app);
        // Where both sides have no room beside the panel with the same hosts, the panel waits until one is chosen.
        await app.cdp('Emulation.setDeviceMetricsOverride', { width: 800, height: 500, deviceScaleFactor: 1, mobile: false });
        await app.until(`!document.querySelector('[data-testid="ssh-panel"]')?.checkVisibility({ visibilityProperty: true }) && document.querySelector('[data-testid="sftp-picker"]').checkVisibility()`, 'one list of hosts at 800x500');
        await app.screenshot('sftp-800x500.png');
        await app.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
        await app.click('[data-testid="workspace-tab-sftp"] [data-testid="tab-close"]');
        await app.until(`!document.querySelector('[data-testid="workspace-tab-sftp"]') && !document.querySelector('[data-testid="sftp-view"]')`, 'SFTP closed');
        // A group opens as a grid named after it.
        await app.click('[data-testid="ssh-group-head"] [data-testid="ssh-group-open"]');
        await app.until(`document.querySelectorAll('[data-testid^="cell-"][data-cell-id] [data-testid="ssh-fingerprint"]').length === 3`, 'host key prompt in all three cells');
        await app.until(`document.querySelector('[data-testid="workspace-tabs"] [data-testid^="workspace-tab-"][data-kind="grid"][aria-selected="true"] [data-testid="tab-label"]')?.textContent === 'lab' && !!document.querySelector('[data-testid="ssh-panel"]')`, 'tab named after the group');
        await app.screenshot('ssh-group-grid.png');
      } finally { await app.close(); }
    } finally { server.stop(); removeScratch(root); }
  },
  /** What opens on the right: a host, a key with its private half, the known hosts; the question before unsaved changes go. */
  async details() {
    const server = await startTestServer(['--no-auth']);
    const root = scratchRoot('ssh-details');
    const shot = (name) => app.screenshot(`ssh-details-${name}.png`);
    let app;
    try {
      const hosts = [testHost(server.port, { label: 'web-1', group: 'lab' }), testHost(server.port, { label: 'web-2', group: 'lab' }), testHost(server.port, { label: 'nas' })];
      writeState(root, sshState({ projectPath: join(root, 'project'), hosts, cells: [hosts[2].id] }));
      writeKnownHost(root, server);
      // A throwaway key for the replacement (never a real key of anybody).
      const replacement = ssh2.utils.generateKeyPairSync('ed25519', { comment: 'replacement@check' });
      const parsed = ssh2.utils.parseKey(replacement.public);
      const newFingerprint = `SHA256:${createHash('sha256').update((Array.isArray(parsed) ? parsed[0] : parsed).getPublicSSH()).digest('base64').replace(/=+$/, '')}`;
      app = await launchApp(root);
      try {
        await app.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
        const D = '[data-testid="ssh-detail"]';
        const noDetail = `!document.querySelector('${D}')`;
        // A detail over a tab has the way back, one alone in the panel the X.
        const CLOSE_DETAIL = '[data-testid="right-panel-back"], [data-testid="right-panel-close"]';
        const noDialog = `!document.querySelector('[data-testid="dialog-confirm-foot"]')`;
        const asked = `[...document.querySelectorAll('[data-testid="dialog-confirm-foot"] button')].some((b) => b.textContent === 'Odrzuć zmiany')`;
        const labelIs = (v) => `document.querySelector('${D} [data-field=label]')?.value === ${JSON.stringify(v)}`;
        const answer = (text) => app.click('[data-testid="dialog-confirm-foot"] button', text);
        const more = async (action) => { await app.click('[data-testid="right-panel"] [aria-haspopup="menu"]'); await app.click(`[data-testid="context-menu"] [data-action="${action}"]`); };
        await openSshList(app);
        await editHost(app, 'web-1');
        await app.until(`document.querySelector('[data-testid="right-panel-title"]')?.textContent === 'web-1' && ${labelIs('web-1')} && !!document.querySelector('${D} [data-testid="ssh-editor-connect"]')`, 'host on the right');
        await shot('host');
        // Unsaved edits are never dropped silently: Esc, the X and another host ask; "Anuluj" keeps them.
        await app.setValue(`${D} [data-field=label]`, 'web-1 edited');
        await app.evaluate(`document.querySelector('${D} [data-field=label]').focus()`);
        await app.press('Escape');
        await app.until(asked, 'Esc asks before dropping the edit');
        await answer('Anuluj');
        await app.until(`${noDialog} && ${labelIs('web-1 edited')}`, 'edit kept after Anuluj');
        await editHost(app, 'web-2');
        await app.until(asked, 'another host asks too');
        await answer('Anuluj');
        await app.until(`${noDialog} && ${labelIs('web-1 edited')}`, 'Anuluj keeps the host and the edit');
        await app.click(CLOSE_DETAIL);
        await app.until(asked, 'the X asks too');
        await answer('Odrzuć zmiany');
        await app.until(`${noDialog} && ${noDetail}`, 'closed after discarding');
        // A clean form closes without a question.
        await editHost(app, 'web-1');
        await app.until(labelIs('web-1'), 'clean host form');
        await app.evaluate(`document.querySelector('${D} [data-field=label]').focus()`);
        await app.press('Escape');
        await app.until(`${noDetail} && ${noDialog}`, 'clean form closed by Esc without asking');
        // The known hosts come from the "..." of the panel.
        await openKnownHosts(app);
        await app.until(`document.querySelectorAll('[data-testid="ssh-known-row"]').length === 1`, 'known hosts');
        const row = await app.evaluate(`document.querySelector('[data-testid="ssh-known-row"]').textContent`);
        if (!row.includes(server.fingerprint) || !row.includes(String(server.port))) throw new Error(`known host row: ${row}`);
        await shot('known-hosts');
        // A key: shown only after a question, gone with the panel, with another key and out of sight.
        const generated = await app.evaluate(`window.mc.ssh.generateKey({ label: 'deploy', type: 'ed25519', savePassphrase: false })`);
        if (!generated.ok) throw new Error(`key generation failed: ${JSON.stringify(generated)}`);
        await openSshList(app, 'keys');
        const openKey = async () => { await app.click('[data-testid^="ssh-key-tile-"]', 'deploy'); await app.until(`document.querySelector('[data-testid="right-panel-title"]')?.textContent === 'deploy' && !!document.querySelector('${D} [data-testid="ssh-reveal"]')`, 'key on the right'); };
        const hidden = `!document.querySelector('[data-testid="ssh-private-text"]')`;
        const revealed = `document.querySelector('${D} [data-testid="ssh-private-text"]')?.value ?? document.querySelector('${D} [data-testid="ssh-private-text"]')?.textContent ?? ''`;
        const reveal = async () => {
          await app.click(`${D} [data-testid="ssh-reveal"]`);
          await app.until(`[...document.querySelectorAll('[data-testid="dialog-confirm-foot"] button')].some((b) => b.textContent === 'Pokaż')`, 'reveal confirmation');
          await answer('Pokaż');
          await app.until(`(${revealed}).includes('BEGIN OPENSSH PRIVATE KEY')`, 'private key shown');
        };
        await openKey();
        await app.click(`${D} [data-testid="ssh-reveal"]`);
        await app.until(`!(${noDialog})`, 'confirmation');
        await answer('Anuluj');
        await sleep(300);
        if (!(await app.evaluate(hidden))) throw new Error('the key was shown without the confirmation');
        await reveal();
        const stored = await app.evaluate(`window.mc.ssh.revealPrivateKey(${JSON.stringify(generated.key.id)}).then((r) => r.privateKey)`);
        if ((await app.evaluate(revealed)).trim() !== stored.trim()) throw new Error('the shown text is not the stored key');
        await shot('key-revealed');
        await app.click(`${D} [data-testid="ssh-hide"]`);
        await app.until(hidden, 'Ukryj klucz hides it');
        await reveal();
        await openSettings(app);
        await app.until(hidden, 'Settings over it cleared it');
        await closeSettings(app);
        await app.until(`!!document.querySelector('${D} [data-testid="ssh-reveal"]') && ${hidden}`, 'the key is back without its private half');
        await reveal();
        await app.click(CLOSE_DETAIL);
        await app.until(`${noDetail} && ${hidden}`, 'closed with the key');
        // "Zastąp klucz prywatny" with a fresh test key: the fingerprint changes and the panel says the public key is different.
        await openKey();
        await more('replace');
        await app.until(`!!document.querySelector('[data-testid="ssh-replace-form"] [data-field=replacement]')`, 'replace form');
        await app.setValue('[data-testid="ssh-replace-form"] [data-field=replacement]', replacement.private);
        await app.click('[data-testid="ssh-replace-form"] [data-testid="ssh-editor-primary"]');
        await app.until(`[...document.querySelectorAll('[data-testid="dialog-confirm-foot"] button')].some((b) => b.textContent === 'Zastąp klucz')`, 'replace confirmation');
        await answer('Zastąp klucz');
        await app.until(`document.querySelector('${D} [data-testid="ssh-fingerprint"]')?.textContent === ${JSON.stringify(newFingerprint)}`, 'fingerprint of the replacement');
        await app.until(`document.querySelector('${D} [data-testid="ssh-banner-warn"]')?.textContent.includes('authorized_keys') && !document.querySelector('[data-testid="ssh-replace-form"]') && document.querySelector('[data-testid^="ssh-key-tile-"]').textContent.includes(${JSON.stringify(newFingerprint)})`, 'public key change reported, row updated');
        if (!(await app.evaluate(`document.querySelector('${D} [data-testid="ssh-public-key"]').textContent.includes('replacement@check')`))) throw new Error('public key not updated');
        await shot('key-replaced');
        // At 800x500 the details lie over the work.
        await app.cdp('Emulation.setDeviceMetricsOverride', { width: 800, height: 500, deviceScaleFactor: 1, mobile: false });
        await openSshList(app);
        await editHost(app, 'web-1');
        await app.until(labelIs('web-1'), 'host details at 800x500');
        if (await app.evaluate(`(() => { const d = document.querySelector('${D}'); return d.scrollWidth > d.clientWidth + 1; })()`)) throw new Error('the details overflow in a narrow window');
        await shot('narrow');
        await sleep(2500); // state.json is written debounced
      } finally { await app.close(); }
      for (const file of ['state.json', 'ssh/vault.json']) {
        const text = readFileSync(join(root, 'data', file), 'utf8');
        if (text.includes('PRIVATE KEY') || text.includes(replacement.private.split('\n')[1])) throw new Error(`${file} contains private key text`);
      }
    } finally { server.stop(); removeScratch(root); }
  },
  /** Task 11: a saved preset with three SSH cells opens from the palette and connects; the grid dialog lists hosts. */
  async grid() {
    const server = await startTestServer(['--no-auth']);
    const root = scratchRoot('ssh-grid');
    try {
      const host = testHost(server.port, { label: 'lab' });
      const state = sshState({ projectPath: join(root, 'project'), hosts: [host] });
      // Three cells beside each other need room for a line of the greeting.
      Object.assign(state, { sidebarCollapsed: true, snippetsOpen: false });
      state.presets = [{ id: 'preset-ssh', name: 'SSH lab x3', layout: { cols: 3, rows: 1, areas: [0, 1, 2].map((i) => ({ col: i, row: 0, colSpan: 1, rowSpan: 1 })) },
        cells: [0, 1, 2].map(() => ({ profileId: 'shell', worktree: false, sshHostId: host.id })) }];
      writeState(root, state);
      const app = await launchApp(root);
      try {
        await app.click(tid('titlebar-search'));
        await app.setValue('[data-testid="palette-input"]', 'SSH lab x3');
        await app.press('Enter');
        await app.until(`document.querySelectorAll('[data-testid^="cell-"][data-cell-id] [data-testid="ssh-fingerprint"]').length === 3`, 'one shared host key card in three cells');
        await app.click('[data-testid="ssh-card"] button', 'Zaufaj i zapisz');
        await app.until(`document.querySelectorAll('[data-testid^="cell-"][data-cell-id] [data-testid="ssh-card"]').length === 0`, 'all three connected');
        // Every cell's terminal buffer holds the server greeting (nothing lost to the shared prompt or an early write) and no app status line.
        const buffers = CELL_BUFFERS;
        await app.until(`${buffers}.length === 3 && ${buffers}.every((t) => !t.includes('[SSH') && t.includes('unimux test server') && t.includes('$'))`, 'every cell shows the server greeting');
        await app.screenshot('ssh-grid-preset.png');
        // Typing into each cell reaches its own session and the echo comes back.
        for (let i = 0; i < 3; i++) {
          await app.evaluate(`(() => { const s = window.__mc.useStore.getState().s; const p = s.projects.find((x) => x.id === s.activeProjectId); const t = p.tabs.find((x) => x.id === p.activeTabId); window.__mc.terminals.focus(t.cells[${i}].id); return true; })()`);
          await app.insertText(`echo ok${i}`);
          await app.press('Enter');
          await app.until(`${buffers}[${i}].split('\\n').some((l) => l.trim() === 'ok${i}')`, `cell ${i + 1} echoes its command`);
        }
        await app.screenshot('ssh-grid-preset-echo.png');
        await app.click(tid('workspace-tabs-add'));
        await app.until(`!!document.querySelector('${tid('new-menu-grid')}')`, 'a new grid in the menu of the plus');
        await app.click(tid('new-menu-grid'));
        await app.until(`!!document.querySelector('[data-testid="dialog-grid"]')`, 'grid dialog');
        await app.click('[data-testid="dialog-grid-cell"]');
        await app.until(`!!document.querySelector('[data-testid="grid-who-host"]')`, 'the hosts in the menu of a cell');
        await app.screenshot('ssh-grid-dialog.png');
        // M4: choosing a host keeps the cell name empty (the header shows the label once and follows renames).
        await app.click('[data-testid="grid-who-host"]', 'lab');
        await app.click('[data-testid="dialog-grid-names"]');
        await app.until(`document.querySelector('[data-testid="dialog-grid-cell"]')?.textContent.includes('lab') && document.querySelector('[data-testid="dialog-grid-cell-name"]')?.value === ''`, 'host chosen, name left empty');
        const tabs = await app.evaluate(`window.__mc.useStore.getState().s.projects[0].tabs.length`);
        await app.click('[data-testid="dialog-grid-create"]');
        await app.until(`window.__mc.useStore.getState().s.projects[0].tabs.length === ${tabs + 1}`, 'grid opened');
        const named = await app.evaluate(`(() => { const s = window.__mc.useStore.getState().s; const p = s.projects.find((x) => x.id === s.activeProjectId); const t = p.tabs.find((x) => x.id === p.activeTabId); return t.cells.filter((c) => c.ssh).map((c) => c.name ?? null); })()`);
        if (!named.length || named.some((n) => n !== null)) throw new Error(`grid-dialog SSH cells: ${JSON.stringify(named)}`);
        await app.screenshot('ssh-grid-dialog-opened.png');
      } finally { await app.close(); }
    } finally { server.stop(); removeScratch(root); }
  },
  /** W3: a normal grid adds SSH cells from the menu of the plus, like choosing a profile. */
  async gridAdd() {
    const server = await startTestServer();
    const root = scratchRoot('ssh-gridadd');
    try {
      const hosts = [testHost(server.port, { label: 'web-1', group: 'lab' }), testHost(server.port, { label: 'pi' })];
      const state = sshState({ projectPath: join(root, 'project'), hosts });
      const tab = { id: randomUUID(), name: 'Dev', layout: { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] }, cells: [{ id: randomUUID(), profileId: 'shell' }] };
      state.projects[0].tabs = [tab];
      state.projects[0].activeTabId = tab.id;
      writeState(root, state);
      const app = await launchApp(root);
      // The servers are a menu inside the menu of the plus.
      const menuHas = (text) => `[...document.querySelectorAll('[data-testid="context-menu-sub"] [data-testid="context-menu-header"], [data-testid="context-menu-sub"] [data-testid="context-menu-item"]')].some((e) => e.textContent.includes(${JSON.stringify(text)}))`;
      /** Exact label match: "pi" is a substring of some. */
      const clickExact = (label) => app.evaluate(`(() => { const el = [...document.querySelectorAll('[data-testid="context-menu-sub"] [data-testid="context-menu-item"]')].find((e) => (e.firstChild?.textContent ?? e.textContent) === ${JSON.stringify(label)}); if (!el) throw new Error('menu item not found: ' + ${JSON.stringify(label)}); el.click(); return true; })()`);
      try {
        await app.until(`document.querySelectorAll('[data-testid^="cell-"][data-cell-id]').length === 1`, 'one shell cell');
        const openServers = async () => {
          await app.click(tid('workspace-tabs-add'));
          await app.until(`!!document.querySelector('${tid('new-menu-ssh')}')`, 'the servers in the menu of the plus');
          await app.click(tid('new-menu-ssh'));
        };
        await openServers();
        await app.until(menuHas('web-1') + ` && ` + menuHas('pi'), 'the list of the servers');
        await app.screenshot('091-grid-add-menu.png');
        await clickExact('web-1');
        await app.until(`document.querySelectorAll('[data-testid^="cell-"][data-cell-id]').length === 2 && document.querySelectorAll('[data-testid^="cell-"][data-cell-id] [data-testid^="cell-head-"] [data-testid="ssh-host"]').length === 1`, 'an SSH cell joined the grid');
        await openServers();
        await app.until(menuHas('pi'), 'the list of the servers again');
        await clickExact('pi');
        await app.until(`document.querySelectorAll('[data-testid^="cell-"][data-cell-id]').length === 3 && document.querySelectorAll('[data-testid^="cell-"][data-cell-id] [data-testid^="cell-head-"] [data-testid="ssh-host"]').length === 2`, 'a second SSH cell');
        await app.screenshot('091-grid-add-cells.png');
      } finally { await app.close(); }
    } finally { server.stop(); removeScratch(root); }
  },
  /** Task 12: a 3-cell grid opened from the 'lab' group, one command broadcast to all three (read from each terminal buffer), then one disconnected cell is disabled and skipped. */
  async broadcast() {
    const server = await startTestServer(['--no-auth']);
    const root = scratchRoot('ssh-broadcast');
    try {
      const hosts = ['web-1', 'web-2', 'web-3'].map((label) => testHost(server.port, { label, group: 'lab' }));
      writeState(root, sshState({ projectPath: join(root, 'project'), hosts }));
      writeKnownHost(root, server);
      const app = await launchApp(root);
      try {
        await openSshList(app);
        await app.click('[data-testid="ssh-group-head"] [data-testid="ssh-group-open"]');
        await connected(app, 3);
        await app.until(`${CELL_BUFFERS}.length === 3 && ${CELL_BUFFERS}.every((t) => !t.includes('[SSH') && t.includes('$'))`, 'three cells with a prompt');
        // The palette sends to the grid in front.
        await palette(app, 'SSH: wysyłanie masowe');
        await app.until(`document.querySelector('[data-testid="dialog-ssh-broadcast-title"]')?.textContent.startsWith('Wysyłanie masowe: jedno polecenie do wielu sesji')`, 'bulk send dialog title');
        await app.until(`!!document.querySelector('[data-testid="dialog-ssh-broadcast"] textarea')`, 'broadcast dialog');
        await app.until(`document.querySelectorAll('[data-testid="ssh-targets"] li').length === 3 && document.querySelectorAll('[data-testid="ssh-targets"] li[data-state="disabled"]').length === 0 && [...document.querySelectorAll('[data-testid="ssh-targets"] [role="checkbox"]')].every((i) => i.getAttribute('aria-checked') === 'true')`, 'three connected cells, all checked');
        if (await app.evaluate(`document.querySelector('[data-testid="dialog-ssh-broadcast-send"]').disabled`) !== true) throw new Error('send button is enabled for an empty command');
        await app.setValue('[data-testid="dialog-ssh-broadcast"] textarea', 'echo hi');
        await app.until(`document.querySelector('[data-testid="dialog-ssh-broadcast-send"]').textContent === 'Wyślij do 3' && !document.querySelector('[data-testid="dialog-ssh-broadcast-send"]').disabled`, 'send button counts three');
        await app.click('[data-testid="dialog-ssh-broadcast-send"]');
        await app.until(`[...document.querySelectorAll('[data-testid="ssh-target-state"]')].filter((e) => e.textContent === 'wysłano').length === 3`, 'sent to three');
        // The terminals themselves print the output (L23): "hi" on its own line in every cell.
        for (let i = 0; i < 3; i++) await app.until(hasLine(i, 'hi'), `cell ${i + 1} printed hi`);
        if (await app.evaluate(`document.querySelector('[data-testid="dialog-ssh-broadcast"] textarea').value`) !== '') throw new Error('the text was not cleared after sending');
        await app.screenshot('ssh-broadcast-sent.png');
        // The dialog stays open; Arrow Up in the empty field recalls the command.
        await app.evaluate(`document.querySelector('[data-testid="dialog-ssh-broadcast"] textarea').focus()`);
        await app.press('ArrowUp');
        await app.until(`document.querySelector('[data-testid="dialog-ssh-broadcast"] textarea').value === 'echo hi'`, 'history recall');
        // An escape sequence is refused and disables sending.
        await app.setValue('[data-testid="dialog-ssh-broadcast"] textarea', 'ls \u001b[A');
        await app.until(`!!document.querySelector('[data-testid="dialog-ssh-broadcast"] [role=alert]') && document.querySelector('[data-testid="dialog-ssh-broadcast-send"]').disabled`, 'control characters refused');
        await app.press('Escape');
        await app.until(`!document.querySelector('[data-testid="dialog-ssh-broadcast"]')`, 'dialog closed by Escape');
        // Disconnect the first cell through its host chip menu.
        await showGrid(app, 'lab');
        await app.click('[data-testid^="cell-head-"] [data-testid="ssh-host"]');
        await app.click('[data-testid="context-menu"] [data-testid="context-menu-item"]', 'Rozłącz');
        await app.until(`document.querySelectorAll('[data-testid^="cell-"][data-cell-id] [data-testid="ssh-card"][data-state~="disconnected"]').length === 1`, 'first cell disconnected');
        await palette(app, 'SSH: wysyłanie masowe');
        await app.until(`document.querySelectorAll('[data-testid="ssh-targets"] li').length === 3 && document.querySelectorAll('[data-testid="ssh-targets"] li[data-state="disabled"]').length === 1`, 'disconnected cell disabled in the dialog');
        const reason = await app.evaluate(`document.querySelector('[data-testid="ssh-targets"] li[data-state="disabled"] [data-testid="ssh-target-state"]').textContent`);
        if (reason !== 'rozłączono') throw new Error(`disabled row reason: ${reason}`);
        await app.setValue('[data-testid="dialog-ssh-broadcast"] textarea', 'echo again');
        await app.until(`document.querySelector('[data-testid="dialog-ssh-broadcast-send"]').textContent === 'Wyślij do 2'`, 'send button counts two');
        await app.screenshot('ssh-broadcast-disabled.png');
        await app.press('Enter', 2); // Ctrl+Enter sends
        await app.until(`[...document.querySelectorAll('[data-testid="ssh-target-state"]')].filter((e) => e.textContent === 'wysłano').length === 2`, 'sent to the two connected cells');
        await app.until(`${hasLine(1, 'again')} && ${hasLine(2, 'again')}`, 'cells 2 and 3 printed again');
        if (await app.evaluate(hasLine(0, 'again'))) throw new Error('the disconnected cell received the command');
        await app.press('Escape');
      } finally { await app.close(); }
    } finally { server.stop(); removeScratch(root); }
  },
  /** Task 13: Settings > Advanced shows the storage; the SSH tool has the known host and removes it. */
  async settings() {
    const server = await startTestServer(['--no-auth']);
    const root = scratchRoot('ssh-settings');
    try {
      writeState(root, sshState({ projectPath: join(root, 'project') }));
      writeKnownHost(root, server);
      const app = await launchApp(root);
      try {
        await app.click('button[aria-label="Ustawienia"]');
        await app.until(`!!document.querySelector('[data-testid="settings-nav"] [role=tab]')`, 'settings page');
        await app.click('[data-testid="settings-section-advanced"]');
        await app.until(`!!document.querySelector('[data-settings-row="advanced.ssh-vault"]')`, 'the row of the vault');
        const storage = await app.evaluate(`document.querySelector('[data-settings-row="advanced.ssh-vault"]').textContent`);
        if (!/Windows \(DPAPI\)|pęk kluczy macOS/.test(storage)) throw new Error(`storage row: ${storage}`);
        if (storage.includes('tylko do odczytu')) throw new Error('a healthy store is shown as read-only');
        await showVault(app);
        await app.screenshot('ssh-settings.png');
        // The known hosts are in the SSH tool.
        await openKnownHosts(app);
        await app.until(`document.querySelectorAll('[data-testid="ssh-known-row"]').length === 1`, 'known hosts list');
        await app.click('[data-testid="ssh-known-row"] button[aria-label^="Usuń"]');
        await app.until(`!document.querySelector('[data-testid="ssh-known-row"]')`, 'known host removed');
      } finally { await app.close(); }
    } finally { server.stop(); removeScratch(root); }
  },
  /** Task 13 (a)-(c): a vault and a known hosts file of a newer format open read-only: Settings and the SSH tool say so, and neither file is touched. */
  async settingsReadOnly() {
    const server = await startTestServer(['--no-auth']);
    const root = scratchRoot('ssh-settings-ro');
    try {
      writeState(root, sshState({ projectPath: join(root, 'project') }));
      writeKnownHost(root, server);
      const vaultFile = join(root, 'data', 'ssh', 'vault.json'), hostsFile = join(root, 'data', 'ssh', 'known_hosts.json');
      writeFileSync(vaultFile, '{"version":99,"keys":[],"passwords":[]}');
      const damaged = readFileSync(hostsFile, 'utf8').replace('"version":1', '"version":99'); // newer format: the entry is listed, nothing can change
      writeFileSync(hostsFile, damaged);
      const app = await launchApp(root);
      try {
        await app.click('button[aria-label="Ustawienia"]');
        await app.until(`!!document.querySelector('[data-testid="settings-nav"] [role=tab]')`, 'settings page');
        await app.click('[data-testid="settings-section-advanced"]');
        await app.until(`!!document.querySelector('[data-settings-row="advanced.ssh-vault"] [data-testid="ssh-banner-warn"]')`, 'the read-only note of the vault');
        const text = await app.evaluate(`document.querySelector('[data-settings-row="advanced.ssh-vault"]').textContent`);
        for (const needle of ['Sejf SSH jest tylko do odczytu', vaultFile]) if (!text.includes(needle)) throw new Error(`Settings text misses: ${needle}`);
        await showVault(app);
        await app.screenshot('ssh-settings-readonly.png');
        await openKnownHosts(app);
        await app.until(`document.querySelectorAll('[data-testid="ssh-known-row"]').length === 1`, 'known hosts list');
        const note = await app.evaluate(`document.querySelector('[data-testid="ssh-known-hosts"] [data-testid="ssh-banner-warn"]')?.textContent ?? ''`);
        if (!note.includes('tylko do odczytu') || !note.includes(hostsFile)) throw new Error(`the known hosts do not say that they are read-only: ${note}`);
        if (!(await app.evaluate(`[...document.querySelectorAll('[data-testid="ssh-known-row"] button')].every((b) => b.disabled)`))) throw new Error('remove buttons are enabled on a read-only store');
      } finally { await app.close(); }
      if (readFileSync(vaultFile, 'utf8') !== '{"version":99,"keys":[],"passwords":[]}') throw new Error('the vault file was modified');
      if (readFileSync(hostsFile, 'utf8') !== damaged) throw new Error('the known hosts file was modified');
    } finally { server.stop(); removeScratch(root); }
  },
  /** Spec 14: after a restart of the app the cell shows "Połącz" (D5); a new host key on the same port gives the red card (incl. the changed host key, L13). */
  async restart() {
    let server = await startTestServer();
    const root = scratchRoot('ssh-restart');
    const passwords = [server.password];
    try {
      const host = testHost(server.port);
      writeState(root, sshState({ projectPath: join(root, 'project'), hosts: [host], cells: [host.id] }));
      let app = await launchApp(root);
      try {
        await app.click('[data-testid="ssh-card"] button', 'Połącz');
        await app.until(`!!document.querySelector('[data-testid="ssh-fingerprint"]')`, 'host key');
        await app.click('[data-testid="ssh-card"] button', 'Zaufaj i zapisz');
        await connectWithPassword(app, server.password, { save: true });
        await connected(app, 1);
        await sleep(2500); // state.json is written debounced
      } finally { await app.close(); }
      app = await launchApp(root);
      try {
        await app.until(`document.querySelector('[data-testid="ssh-card"] button')?.textContent === 'Połącz'`, 'not restored after restart');
        await app.screenshot('ssh-after-restart.png');
      } finally { await app.close(); }
      const port = server.port;
      server.stop();
      await sleep(500); // the port is free again
      server = await startTestServer(['--port', String(port)]);
      passwords.push(server.password);
      if (server.port !== port) throw new Error('test server did not come back on the same port');
      app = await launchApp(root);
      try {
        await app.click('[data-testid="ssh-card"] button', 'Połącz');
        await app.until(`!!document.querySelector('[data-testid="ssh-card"][data-state~="danger"]')`, 'changed host key card');
        const shown = await app.evaluate(`document.querySelector('[data-testid="ssh-card"][data-state~="danger"]').textContent`);
        if (!shown.includes(server.fingerprint)) throw new Error('the red card does not show the new fingerprint');
        await app.until(`document.querySelector('[data-testid="ssh-card"][data-state~="danger"] [data-testid="ssh-hostkey-replace"]')?.disabled === true`, 'replace disabled until confirmed');
        await app.screenshot('ssh-hostkey-changed.png');
        await app.click('[data-testid="ssh-card"][data-state~="danger"] button', 'Rozłącz');
        await app.until(`!!document.querySelector('[data-testid="ssh-card"][data-state~="failed"]')`, 'hostKeyChanged card');
        await app.screenshot('ssh-hostkey-changed-refused.png');
      } finally { await app.close(); }
      const files = ['state.json', 'ssh/vault.json', 'ssh/known_hosts.json'].map((f) => join(root, 'data', f)).filter(existsSync);
      if (files.length !== 3) throw new Error(`expected state, vault and known hosts files, found ${files.length}`);
      for (const file of files) {
        const text = readFileSync(file, 'utf8');
        for (const secret of [...passwords, 'PRIVATE KEY']) if (text.includes(secret)) throw new Error(`${file} contains a secret`);
      }
    } finally { server.stop(); removeScratch(root); }
  },
  /**
   * 0.9.6 F3: "Łącz ponownie po uruchomieniu aplikacji" set in the host form reconnects the host's cell when the app starts
   * again (not after a reload); a host without it stays idle. "Połącz ponownie" in the menu of the tab and in the palette connects
   * only the idle, ended or failed SSH cells and is hidden while none is left.
   */
  async reconnectOnStart() {
    const server = await startTestServer(['--no-auth']);
    const root = scratchRoot('reconnect');
    try {
      const on = testHost(server.port, { label: 'auto-host' });
      const off = testHost(server.port, { label: 'manual-host' });
      writeKnownHost(root, server);
      const state = sshState({ projectPath: join(root, 'project'), hosts: [on, off], cells: [on.id, off.id] });
      writeState(root, state);
      const [autoCell, manualCell] = state.projects[0].tabs[0].cells.map((c) => c.id);
      const cellIs = (cellId, what) => {
        const cell = `document.querySelector('[data-testid="cell-${cellId}"]')`;
        if (what === 'connected') return `(() => { const c = ${cell}; return !!c && !c.querySelector('[data-testid="ssh-card"]') && !c.querySelector('[data-testid="status-ssh"]'); })()`;
        if (what === 'card') return `${cell}?.querySelector('[data-testid="ssh-card"] button')?.textContent === 'Połącz'`;
        return `!!${cell}?.querySelector('[data-testid="ssh-card"][data-state~="ended"]')`; // ended
      };
      const tabMenu = async () => {
        await app.evaluate(`document.querySelector('[data-testid="workspace-tabs"] [data-testid^="workspace-tab-"][data-kind="grid"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 40 }))`);
        await app.until(`!!document.querySelector('[data-testid="context-menu"] [data-testid="context-menu-item"]')`, 'tab menu');
        const items = await app.evaluate(`[...document.querySelectorAll('[data-testid="context-menu"] [data-testid="context-menu-item"]')].map((e) => e.textContent)`);
        return items;
      };
      const closeMenu = () => app.press('Escape');
      let app = await launchApp(root);
      try {
        // Option off everywhere: D5, both cells wait for "Połącz".
        await app.until(`${cellIs(autoCell, 'card')} && ${cellIs(manualCell, 'card')}`, 'both cells idle at the first start');
        // "Połącz ponownie" is offered (two idle cells) and connects both.
        if (!(await tabMenu()).includes('Połącz ponownie')) throw new Error('tab menu lacks "Połącz ponownie" with idle cells');
        await app.screenshot('ssh-reconnect-all-menu.png');
        await app.click('[data-testid="context-menu"] [data-testid="context-menu-item"]', 'Połącz ponownie');
        await app.until(`${cellIs(autoCell, 'connected')} && ${cellIs(manualCell, 'connected')}`, 'reconnect all connected both cells');
        if ((await tabMenu()).includes('Połącz ponownie')) throw new Error('"Połącz ponownie" still offered with every cell connected');
        await closeMenu();
        // One cell ends: the palette offers the action and it connects only that one. A marker in the connected cell shows it
        // is not touched (a new connect would start on a clean terminal, 1.0.5).
        await app.evaluate(`window.__mc.terminals.post({ t: 'write', id: ${JSON.stringify(autoCell)}, data: 'keep-auto' + String.fromCharCode(13) }), true`);
        await app.until(`${CELL_BUFFERS}[0].includes('keep-auto')`, 'marker in the connected cell');
        await app.evaluate(`window.mc.killCell(${JSON.stringify(manualCell)}), true`);
        await app.until(cellIs(manualCell, 'ended'), 'manual cell ended');
        await app.click(tid('titlebar-search'));
        await app.until(`!!document.querySelector('[data-testid="palette-input"]')`, 'palette');
        await app.setValue('[data-testid="palette-input"]', 'SSH: połącz ponownie wszystkie');
        await app.until(`document.querySelector('[data-testid="palette-item"] [role="option"][aria-selected="true"] [data-testid="palette-item-title"]')?.textContent === 'SSH: połącz ponownie wszystkie'`, 'palette entry');
        await app.press('Enter');
        await app.until(`${cellIs(autoCell, 'connected')} && ${cellIs(manualCell, 'connected')}`, 'palette reconnected the ended cell');
        const after = await app.evaluate(`${CELL_BUFFERS}.map((t) => [t.includes('keep-auto'), t.includes('[SSH')])`);
        if (!after[0][0] || after.some(([, bracket]) => bracket)) throw new Error(`after the palette reconnect: ${JSON.stringify(after)} (the connected cell must not be touched, no [SSH lines)`);
        // The option in the details of the host.
        await openSshList(app);
        await app.until(`document.querySelectorAll('[data-testid^="ssh-tile-"]').length === 2`, 'the hosts');
        await editHost(app, 'auto-host');
        await app.until(`!!document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-form-more"]')`, 'host form');
        await app.click('[data-testid="ssh-detail"] [data-testid="ssh-form-more"]');
        await app.until(`!!document.querySelector('[data-testid="ssh-detail"] [data-field=reconnectOnStart]')`, 'reconnect option in the host form');
        if (await app.evaluate(`document.querySelector('[data-testid="ssh-detail"] [data-field=reconnectOnStart]').getAttribute('aria-checked') === 'true'`)) throw new Error('the option is on by default');
        await app.click('[data-testid="ssh-detail"] [data-field=reconnectOnStart]');
        await app.evaluate(`document.querySelector('[data-testid="ssh-detail"] [data-field=reconnectOnStart]').scrollIntoView({ block: 'center' }), true`);
        await app.screenshot('ssh-reconnect-option.png');
        await app.click('[data-testid="ssh-detail"] [data-testid="ssh-editor-save"]', 'Zapisz');
        await app.until(`window.__mc.useStore.getState().s.sshHosts.find((h) => h.label === 'auto-host')?.reconnectOnStart === true`, 'option saved');
        await app.evaluate(`document.querySelector('[data-testid="workspace-tabs"] [data-testid^="workspace-tab-"][data-kind="grid"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))`);
        // A renderer reload is not an app start: both sessions end first, and after the reload nothing connects by itself.
        await app.evaluate(`(window.mc.killCell(${JSON.stringify(autoCell)}), window.mc.killCell(${JSON.stringify(manualCell)}), true)`);
        await app.until(`${cellIs(autoCell, 'ended')} && ${cellIs(manualCell, 'ended')}`, 'both ended before the reload');
        await sleep(2500); // state.json is written debounced
        await app.cdp('Page.reload');
        await app.until(`!!document.querySelector('[data-testid="workspace-tabs"]') && !!document.querySelector('[data-testid="cell-${autoCell}"] [data-testid^="cell-head-"] [data-testid="ssh-host"]')`, 'app after the reload');
        await sleep(3000);
        if (await app.evaluate(cellIs(autoCell, 'connected'))) throw new Error('the cell connected by itself after a renderer reload');
      } finally { await app.close(); }
      if (!JSON.parse(readFileSync(join(root, 'data', 'state.json'), 'utf8')).sshHosts.find((h) => h.id === on.id)?.reconnectOnStart) throw new Error('state.json lacks the option');
      // App start with the same data dir: the host with the option connects by itself, the other one waits for "Połącz".
      app = await launchApp(root);
      try {
        await app.until(cellIs(autoCell, 'connected'), 'auto cell reconnected at app start');
        await app.until(`${CELL_BUFFERS}[0].includes('$') && !${CELL_BUFFERS}[0].includes('[SSH')`, 'shell prompt without app status lines in the auto cell');
        await sleep(2500);
        if (!(await app.evaluate(cellIs(manualCell, 'card')))) throw new Error('the cell of the host without the option did not stay idle');
        await app.screenshot('ssh-reconnect-at-start.png');
      } finally { await app.close(); }
    } finally { server.stop(); removeScratch(root); }
  },
  /** D8: with MC_SSH_NO_SAFESTORAGE=1 the banner shows, a saved password works for the session, nothing secret is written. */
  async noSafeStorage() {
    const server = await startTestServer();
    const root = scratchRoot('ssh-nosafe');
    try {
      const host = testHost(server.port);
      writeState(root, sshState({ projectPath: join(root, 'project'), hosts: [host], cells: [host.id] }));
      const app = await launchApp(root, { MC_SSH_NO_SAFESTORAGE: '1' });
      try {
        await openSshList(app);
        await app.until(`!!document.querySelector('[data-testid="ssh-panel"] [data-testid="ssh-banner-warn"]')`, 'unavailable banner');
        await app.screenshot('ssh-no-safestorage.png');
        await app.click('[data-testid="ssh-card"] button', 'Połącz');
        await app.until(`!!document.querySelector('[data-testid="ssh-fingerprint"]')`, 'host key');
        await app.click('[data-testid="ssh-card"] button', 'Zaufaj i zapisz');
        await connectWithPassword(app, server.password, { save: true });
        await connected(app, 1);
        // The password is kept in memory for the session: a reconnect does not ask again.
        await app.click('[data-testid^="cell-head-"] [data-testid="ssh-host"]');
        await app.click('[data-testid="context-menu"] [data-testid="context-menu-item"]', 'Rozłącz');
        await app.until(`document.querySelector('[data-testid="ssh-card"][data-state~="ended"] [data-testid="ssh-card-reconnect"]')?.textContent === 'Połącz'`, 'disconnected card');
        await app.click('[data-testid="ssh-card-reconnect"]', 'Połącz');
        await connected(app, 1);
        await sleep(2500); // state.json is written debounced
      } finally { await app.close(); }
      if (existsSync(join(root, 'data', 'ssh', 'vault.json'))) throw new Error('vault.json written although safeStorage was unavailable');
      if (readFileSync(join(root, 'data', 'state.json'), 'utf8').includes(server.password)) throw new Error('state.json contains the password');
    } finally { server.stop(); removeScratch(root); }
  },
};

const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(PARTS);
for (const name of wanted) {
  if (!PARTS[name]) throw new Error(`unknown part ${name}`);
  process.stdout.write(`-- ${name}\n`);
  await PARTS[name]();
  process.stdout.write(`OK ${name}\n`);
}
