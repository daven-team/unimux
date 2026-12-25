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
import { tid } from './testids.mjs';

/** Expression: the xterm buffer text of every cell of the active tab, in cell order (what the terminal really shows, not a screenshot). */
const CELL_BUFFERS = `(() => { const s = window.__mc.useStore.getState().s; const p = s.projects.find((x) => x.id === s.activeProjectId); const t = p.tabs.find((x) => x.id === p.activeTabId);
  return t.cells.map((c) => { const b = window.__mc.terminals.entries.get(c.id)?.term.buffer.active; if (!b) return ''; let text = ''; for (let i = 0; i < b.length; i++) text += (b.getLine(i)?.translateToString(true) ?? '') + '\\n'; return text; }); })()`;
const hasLine = (index, line) => `${CELL_BUFFERS}[${index}].split('\\n').some((l) => l.trim() === ${JSON.stringify(line)})`;
/** UI texts the checks click on or wait for, per language of SSH_CHECK_LANGUAGE (only the `cell` part is language-aware). */
const TEXT = {
  pl: { connect: 'Połącz', trust: 'Zaufaj i zapisz', disconnect: 'Rozłącz', reconnect: 'Połącz ponownie', crashed: 'Proces terminali został uruchomiony ponownie', crashedShort: 'Proces terminali', restartToast: 'Proces terminali się zrestartował', resumeToast: 'wznawiam rozmowy' },
  en: { connect: 'Connect', trust: 'Trust and save', disconnect: 'Disconnect', reconnect: 'Reconnect', crashed: 'The terminal process was restarted', crashedShort: 'The terminal process', restartToast: 'The terminal process restarted', resumeToast: 'resuming conversations' },
}[LANGUAGE];
if (!TEXT) throw new Error(`SSH_CHECK_LANGUAGE=${LANGUAGE} has no TEXT entry`);
/** Host cards work like Termius: a click only picks a card, its pencil opens the host editor in the details pane. */
const editHost = (app, name) => app.evaluate(`(() => { const tile = [...document.querySelectorAll('[data-testid^="ssh-tile-"]')].find((t) => t.textContent.includes(${JSON.stringify(name)})); tile.parentElement.querySelector('[data-testid="ssh-host-edit"]').click(); return true; })()`);
/** The less used host options sit under "Pokaż więcej" in the host editor. */
const showMore = (app) => app.evaluate(`(() => { const b = document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-he-more"]'); if (b?.getAttribute('aria-expanded') === 'false') b.click(); return true; })()`);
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
        // R11 (1.0.5): after "Rozłącz" the card says Rozłączono with Połącz ponownie and Zamknij komórkę.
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
        // D5 after a Pty Host crash: the cell ends in the error bar and never connects by itself; "Połącz ponownie" works.
        // The pty engine runs inside the app process (no Pty Host child to kill): the check build's test bridge makes its
        // supervised actor crash, which restarts it like 1.1.4's utility process.
        await app.bridge('pty', { action: 'panic', message: 'verify-ssh-ui pty host crash' });
        await app.until(`document.querySelector('[data-testid="ssh-card"][data-state~="failed"]')?.textContent.includes(${JSON.stringify(TEXT.crashed)})`, 'crash card');
        // D1: only an SSH cell was live, so the toast does not promise resumed conversations.
        await app.until(`[...document.querySelectorAll('[data-testid="toast"]')].some((t) => t.textContent === ${JSON.stringify(TEXT.restartToast)})`, 'restart toast without resuming');
        if (await app.evaluate(`[...document.querySelectorAll('[data-testid="toast"]')].some((t) => t.textContent.includes(${JSON.stringify(TEXT.resumeToast)}))`)) throw new Error('the crash toast promises resumed conversations');
        await sleep(3000);
        const after = await app.evaluate(`[!!document.querySelector('[data-testid="ssh-card"][data-state~="failed"]'), !!document.querySelector('[data-testid="ssh-card"]:not([data-kind="connect"])'), document.querySelector('[data-testid="status-ssh"]')?.textContent ?? '']`);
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
  /** Task 9, W3: new host from the palette in the SSH view's details pane, save and connect; generate a key and copy its public key; import by drop and by paste. */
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
        const palette = async (title) => {
          await app.click(tid('titlebar-search')); // the title bar button that opens the palette
          await app.until(`!!document.querySelector('[data-testid="palette-input"]')`, 'palette');
          await app.setValue('[data-testid="palette-input"]', title);
          await app.until(`document.querySelector('[data-testid="palette-item"] [role="option"][aria-selected="true"] [data-testid="palette-item-title"]')?.textContent === ${JSON.stringify(title)}`, `palette entry ${title}`);
          await app.press('Enter');
        };
        const D = '[data-testid="ssh-detail"]';
        const fieldValues = () => app.evaluate(`[...document.querySelectorAll('${D} input[data-field], ${D} textarea[data-field]')].map((e) => e.value).join('|')`);
        const hidden = `getComputedStyle(document.querySelector('[data-testid="ssh-workspace"]')).display === 'none'`;
        const showGrid = () => app.evaluate(`document.querySelector('[data-testid="workspace-tabs"] [data-testid^="workspace-tab-"][data-kind="grid"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))`);
        await palette('SSH: nowy host');
        await app.until(`!!document.querySelector('${D} [data-field=address]') && getComputedStyle(document.querySelector('[data-testid="ssh-workspace"]')).display !== 'none'`, 'host form in the SSH view');
        await app.setValue(`${D} [data-field=label]`, 'local test');
        await app.setValue(`${D} [data-field=address]`, '127.0.0.1');
        // A half-filled host form survives Settings in front (the view stays mounted).
        await app.click('button[aria-label="Ustawienia"]');
        await app.until(hidden, 'settings in front');
        await app.click('[data-testid="rail-tile-ssh"]');
        await app.until(`!!document.querySelector('${D} [data-field=address]') && !(${hidden})`, 'host form after settings');
        if (await fieldValues() !== '127.0.0.1|local test||22|') throw new Error(`host form lost its input: ${await fieldValues()}`);
        await app.setValue(`${D} [data-field=port]`, String(server.port));
        await app.setValue(`${D} [data-field=username]`, 'alice');
        await app.screenshot('ssh-host-editor.png');
        await app.click(`${D} [data-testid="ssh-editor"] button`, 'Zapisz i połącz');
        await app.until(`!!document.querySelector('[data-testid^="cell-"][data-cell-id] [data-testid="ssh-fingerprint"]')`, 'host key prompt in the new cell');
        await app.click('[data-testid="ssh-card"] button', 'Zaufaj i zapisz');
        await connectWithPassword(app, server.password);
        await connected(app, 1);
        // Back in the view: the pane edits the saved host and its tile shows it connected.
        await app.click('[data-testid="rail-tile-ssh"]');
        await app.until(`document.querySelector('${D} [data-testid="ssh-detail-title"]')?.textContent === 'local test' && !!document.querySelector('[data-testid^="ssh-tile-"] [data-testid="ssh-state"][data-state="connected"]')`, 'saved host with a connected tile');
        await app.screenshot('ssh-view-host.png');
        // D4: a typed passphrase does not survive the view going to the background; the label does.
        await app.click('[data-testid="ssh-view-head"] button', 'Nowy klucz');
        await app.click('[data-testid="context-menu"] [role=menuitem]', 'Wygeneruj klucz');
        await app.until(`!!document.querySelector('${D} [data-testid="ssh-segmented"]')`, 'new key form');
        await app.setValue(`${D} [data-field=newKeyLabel]`, 'check key');
        await app.setValue(`${D} input[type=password]`, 'typed-secret');
        await showGrid();
        await app.until(hidden, 'grid in front');
        await app.click('[data-testid="rail-tile-ssh"]');
        await app.until(`document.querySelector('${D} [data-field=newKeyLabel]')?.value === 'check key'`, 'label kept');
        if (await app.evaluate(`[...document.querySelectorAll('${D} input[type=password]')].some((e) => e.value)`)) throw new Error('a hidden pane still held a typed secret');
        await app.screenshot('ssh-newkey-editor.png');
        // The two password fields are level, also where the longer label wraps.
        for (const [width, height] of [[800, 500], [1100, 700], [1400, 900]]) {
          await app.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
          await sleep(500);
          const tops = await app.evaluate(`[...document.querySelectorAll('${D} input[type=password]')].map((e) => Math.round(e.getBoundingClientRect().top))`);
          if (tops.length !== 2 || tops[0] !== tops[1]) throw new Error(`the password fields are not level at ${width}x${height}: ${tops}`);
        }
        await app.cdp('Emulation.clearDeviceMetricsOverride');
        await app.click(`${D} [data-testid="ssh-editor"] [data-testid="ssh-editor-primary"]`, 'Wygeneruj klucz');
        await app.until(`!!document.querySelector('${D} [data-testid="ssh-public-key"]')`, 'key with its public key', 60000);
        const pub = await app.evaluate(`document.querySelector('${D} [data-testid="ssh-public-key"]').textContent`);
        if (!/^ssh-ed25519 \S+ unimux@/.test(pub)) throw new Error(`unexpected public key: ${pub}`);
        await app.click(`${D} [data-testid="ssh-editor"] button`, 'Kopiuj klucz publiczny');
        await app.screenshot('ssh-key-editor.png');
        // Drag and drop of a private key file onto the drop zone; the draft survives a grid in front.
        await palette('SSH: nowy klucz');
        await app.click(`${D} [data-testid="ssh-segmented"] button`, 'Importuj z pliku');
        await app.until(`!!document.querySelector('${D} [data-testid="ssh-drop"]')`, 'drop zone');
        const box = await app.evaluate(`(() => { const r = document.querySelector('${D} [data-testid="ssh-drop"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
        const data = { items: [], files: [keyFile], dragOperationsMask: 1 };
        for (const type of ['dragEnter', 'dragOver', 'drop']) await app.cdp('Input.dispatchDragEvent', { type, x: box.x, y: box.y, data });
        await app.until(`document.querySelector('${D} [data-testid="ssh-facts"] dd')?.textContent === 'ssh-ed25519'`, 'dropped key draft');
        await showGrid();
        await app.until(hidden, 'grid in front again');
        await app.click('[data-testid="rail-tile-ssh"]');
        await app.until(`document.querySelector('${D} [data-testid="ssh-public-key"]')?.textContent.includes('dropped@check')`, 'draft kept after the grid');
        await app.click(`${D} [data-testid="ssh-editor"] [data-testid="ssh-editor-primary"]`, 'Zapisz');
        await app.until(`document.querySelector('${D} [data-testid="ssh-public-key"]')?.textContent.includes('dropped@check') && !document.querySelector('${D} [data-testid="ssh-segmented"]')`, 'dropped key stored');
        // Pasted private key text.
        await palette('SSH: nowy klucz');
        await app.click(`${D} [data-testid="ssh-segmented"] button`, 'Wklej klucz');
        await app.until(`!!document.querySelector('${D} [data-testid="ssh-editor"] textarea')`, 'paste form');
        await app.setValue(`${D} [data-testid="ssh-editor"] textarea`, pasted.private);
        await app.click(`${D} [data-testid="ssh-editor"] [data-testid="ssh-editor-primary"]`, 'Dalej');
        await app.until(`document.querySelector('${D} [data-testid="ssh-facts"] dd')?.textContent === 'ecdsa-sha2-nistp256'`, 'pasted key draft');
        await app.click(`${D} [data-testid="ssh-editor"] [data-testid="ssh-editor-primary"]`, 'Zapisz');
        await app.until(`document.querySelector('${D} [data-testid="ssh-public-key"]')?.textContent.includes('pasted@check') && !document.querySelector('${D} [data-testid="ssh-segmented"]')`, 'pasted key stored');
        const keys = await app.evaluate(`window.mc.ssh.vaultInfo().then((v) => v.keys.map((k) => k.label))`);
        if (keys.length !== 3) throw new Error(`expected 3 keys in the vault, found ${JSON.stringify(keys)}`);
      } finally { await app.close(); }
      const vault = readFileSync(join(root, 'data', 'ssh', 'vault.json'), 'utf8');
      if (vault.includes('PRIVATE KEY') || vault.includes(server.password)) throw new Error('vault.json contains plain secrets');
      const state = readFileSync(join(root, 'data', 'state.json'), 'utf8');
      if (!state.includes('"local test"') || state.includes('PRIVATE KEY') || state.includes(server.password)) throw new Error('state.json: host missing or a secret leaked');
    } finally { server.stop(); removeScratch(root); }
  },
  /** Task 9 fix: with no project at all, the palette still opens the SSH view and a host can be saved. */
  async editorsNoProject() {
    const root = scratchRoot('editors-noproject');
    try {
      writeState(root, { version: 1, settings: { language: 'pl', agentModeIntroDismissed: true }, sshHosts: [], projects: [], activeProjectId: null });
      const app = await launchApp(root);
      try {
        const A = '[data-testid="ssh-detail"]';
        for (const title of ['SSH: nowy klucz', 'SSH: nowy host']) {
          await app.click(tid('titlebar-search'));
          await app.until(`!!document.querySelector('[data-testid="palette-input"]')`, 'palette');
          await app.setValue('[data-testid="palette-input"]', title);
          await app.until(`document.querySelector('[data-testid="palette-item"] [role="option"][aria-selected="true"] [data-testid="palette-item-title"]')?.textContent === ${JSON.stringify(title)}`, `palette entry ${title}`);
          await app.press('Enter');
        }
        await app.until(`!!document.querySelector('${A} [data-field=address]')`, 'host editor without a project');
        await app.setValue(`${A} [data-field=address]`, 'example.invalid');
        await app.setValue(`${A} [data-field=username]`, 'bob');
        await app.click(`${A} [data-testid="ssh-editor"] [data-testid="ssh-editor-primary"]`, 'Zapisz');
        await app.until(`document.querySelector('${A} [data-testid="ssh-detail-title"]')?.textContent === 'example.invalid'`, 'host saved without a project');
        await app.screenshot('ssh-editor-no-project.png');
        await sleep(2500); // state.json is written debounced
      } finally { await app.close(); }
      if (!readFileSync(join(root, 'data', 'state.json'), 'utf8').includes('"example.invalid"')) throw new Error('host not stored');
    } finally { removeScratch(root); }
  },
  /** Task 10, W3: the SSH tile opens the SSH view, hosts are tiles by group and searchable, folding, details and multi-select work, a group opens as a 3-cell grid.
   *  0.9.2 polish: no "Bez grupy" tile and no local shells, the details pane only while a host is chosen, search narrows the selection. */
  async panel() {
    const server = await startTestServer();
    const root = scratchRoot('ssh-panel');
    try {
      const hosts = [testHost(server.port, { label: 'web-1', group: 'lab' }), testHost(server.port, { label: 'web-2', group: 'lab' }), testHost(server.port, { label: 'web-3', group: 'lab' }), testHost(server.port, { label: 'pi' })];
      writeState(root, sshState({ projectPath: join(root, 'project'), hosts }));
      const app = await launchApp(root);
      try {
        await app.click('[data-testid="rail-tile-ssh"]');
        await app.until(`!!document.querySelector('[data-testid="ssh-view"]') && getComputedStyle(document.querySelector('[data-testid="ssh-workspace"]')).display !== 'none'`, 'SSH view in the main area');
        if (await app.evaluate(`!!document.querySelector('[data-testid^="side-panel-"] [data-testid^="ssh-tile-"]')`)) throw new Error('hosts are still listed in the left panel');
        // The SSH tile is one of the tools, whose tiles are the tabs of the side panel: in SSH mode it is the one that is selected (the
        // side panel shows the SSH navigation). Behind Settings the open panel's tile is the selected one again.
        const railState = `(() => { const t = document.querySelector('[data-testid="rail-tile-ssh"]'); return [t.getAttribute('aria-selected'), t.hasAttribute('aria-pressed'), document.querySelectorAll('[data-testid="rail-tiles"] [aria-selected=true]').length].join('|'); })()`;
        if (await app.evaluate(railState) !== 'true|false|1') throw new Error(`rail state with the view in front: ${await app.evaluate(railState)}`);
        await app.click('button[aria-label="Ustawienia"]');
        await app.until(`${railState} === 'false|false|1'`, 'SSH tile not selected behind Settings');
        await app.click('[data-testid="rail-tile-ssh"]');
        await app.until(`${railState} === 'true|false|1'`, 'SSH tile selected again');
        const heads = await app.evaluate(`[...document.querySelectorAll('[data-testid="ssh-group-head"] [data-testid="ssh-group-name"]')].map((e) => e.textContent)`);
        if (JSON.stringify(heads) !== JSON.stringify(['lab', 'Bez grupy'])) throw new Error(`groups: ${heads}`);
        if (await app.evaluate(`document.querySelector('[data-testid="ssh-view"]').textContent.includes('Lokalne powłoki')`)) throw new Error('local shells are still listed in Hosty');
        // Nothing chosen: no details pane, the tiles use the whole width.
        if (await app.evaluate(`!!document.querySelector('[data-testid="ssh-detail"]') || document.querySelector('[data-testid="ssh-view-main"]').getBoundingClientRect().width !== document.querySelector('[data-testid="ssh-view"]').getBoundingClientRect().width`)) throw new Error('a details pane is shown with nothing chosen');
        // Group tiles: the counts (no "Bez grupy" tile), and a click filters to that group (a second click shows every host again).
        const groupTiles = await app.evaluate(`[...document.querySelectorAll('[data-testid="ssh-group-tile"]')].map((e) => e.textContent).join('|')`);
        if (groupTiles !== 'Wszystkie4|lab3') throw new Error(`group tiles: ${groupTiles}`);
        await app.click('[data-testid="ssh-group-tile"][data-group="lab"]');
        await app.until(`document.querySelectorAll('[data-testid^="ssh-tile-"]').length === 3 && document.querySelector('[data-testid="ssh-group-tile"][data-group="lab"]').getAttribute('aria-pressed') === 'true'`, 'filtered to the lab group');
        await app.click('[data-testid="ssh-group-tile"][data-group="lab"]');
        await app.until(`document.querySelectorAll('[data-testid^="ssh-tile-"]').length === 4`, 'group filter off');
        await app.screenshot('ssh-view.png');
        // Search narrows the tiles.
        await app.setValue('[data-testid="ssh-view-head"] [data-testid="ssh-search"] input', 'pi');
        await app.until(`document.querySelectorAll('[data-testid^="ssh-tile-"]').length === 1`, 'search narrows the tiles');
        await app.setValue('[data-testid="ssh-view-head"] [data-testid="ssh-search"] input', '');
        await app.until(`document.querySelectorAll('[data-testid^="ssh-tile-"]').length === 4`, 'all hosts back');
        // Folding a group hides its tiles and is remembered.
        await app.click('[data-testid="ssh-group-head"]', 'lab');
        await app.until(`document.querySelectorAll('[data-testid^="ssh-tile-"]').length === 1 && !!document.querySelector('[data-testid="ssh-group-head"][aria-expanded="false"]')`, 'folded group');
        if (await app.evaluate(`localStorage.getItem('mc-ssh-groups-v1')`) !== '["lab"]') throw new Error('fold state not stored');
        await app.click('[data-testid="ssh-group-head"]', 'lab');
        await app.until(`document.querySelectorAll('[data-testid^="ssh-tile-"]').length === 4`, 'expanded group');
        // A click only picks the card (Termius); its pencil shows the host in the details pane with its actions (Otwórz SFTP since 0.9.8).
        await app.click('[data-testid^="ssh-tile-"]', 'web-1');
        await app.until(`!!document.querySelector('[data-testid^="ssh-tile-"][data-state="picked"]') && !document.querySelector('[data-testid="ssh-detail"]')`, 'a click picked the card without opening the pane');
        await editHost(app, 'web-1');
        await app.until(`document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-detail-title"]')?.textContent === 'web-1' && [...document.querySelectorAll('[data-testid="ssh-detail-actions"] button')].map((b) => b.textContent).join('|') === 'Połącz|Otwórz w nowej siatce|Otwórz SFTP'`, 'host details');
        await app.screenshot('ssh-view-details.png');
        // Ctrl+click selects; the bar counts the selection and clears it.
        await app.evaluate(`(() => { for (const tile of [...document.querySelectorAll('[data-testid^="ssh-tile-"]')].filter((t) => /web-1|pi/.test(t.textContent))) tile.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true })); return true; })()`);
        await app.until(`document.querySelectorAll('[data-testid^="ssh-tile-"][aria-pressed="true"]').length === 2 && document.querySelector('[data-testid="ssh-open-grid"]')?.textContent === 'Otwórz jako siatkę (2)'`, 'two hosts selected');
        await app.screenshot('ssh-view-selected.png');
        if (await app.evaluate(`[...document.querySelectorAll('[data-testid^="ssh-tile-"][aria-pressed=true]')].length + '|' + document.querySelector('[data-testid^="ssh-tile-"][aria-current=true]')?.textContent.includes('web-1')`) !== '2|true') throw new Error('aria-pressed / aria-current of the tiles');
        // Typing in the search keeps only the selected hosts that stay visible: the grid button counts what is shown.
        await app.setValue('[data-testid="ssh-view-head"] [data-testid="ssh-search"] input', 'pi');
        await app.until(`document.querySelectorAll('[data-testid^="ssh-tile-"]').length === 1 && document.querySelector('[data-testid="ssh-open-grid"]')?.textContent === 'Otwórz jako siatkę (1)'`, 'search narrowed the selection');
        await app.setValue('[data-testid="ssh-view-head"] [data-testid="ssh-search"] input', '');
        await app.until(`document.querySelectorAll('[data-testid^="ssh-tile-"]').length === 4 && document.querySelectorAll('[data-testid^="ssh-tile-"][aria-pressed="true"]').length === 1`, 'the hidden host stays unselected');
        await app.click('[data-testid="ssh-view-selection"] button', 'Wyczyść zaznaczenie');
        await app.until(`!document.querySelector('[data-testid="ssh-open-grid"]') && !document.querySelector('[data-testid^="ssh-tile-"][aria-pressed="true"]')`, 'selection cleared');
        // Esc clears a selection too (focus on a tile).
        await app.evaluate(`(() => { const t = [...document.querySelectorAll('[data-testid^="ssh-tile-"]')].find((e) => e.textContent.includes('pi')); t.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true })); t.focus(); return true; })()`);
        await app.until(`document.querySelectorAll('[data-testid^="ssh-tile-"][aria-pressed="true"]').length === 1`, 'one host selected');
        await app.press('Escape');
        await app.until(`!document.querySelector('[data-testid^="ssh-tile-"][aria-pressed="true"]') && document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-detail-title"]')?.textContent === 'web-1'`, 'Esc cleared the selection, details kept');
        // The pane closes: Esc with the focus in it, the X. Each time the tiles get the whole width back; a click on a card keeps it.
        const paneGone = `!document.querySelector('[data-testid="ssh-detail"]') && document.querySelector('[data-testid="ssh-view-main"]').getBoundingClientRect().width === document.querySelector('[data-testid="ssh-view"]').getBoundingClientRect().width`;
        await app.evaluate(`document.querySelector('[data-testid="ssh-detail"] [data-field=label]').focus()`);
        await app.press('Escape');
        await app.until(`${paneGone} && document.activeElement?.dataset.hostId === [...document.querySelectorAll('[data-testid^="ssh-tile-"]')].find((t) => t.textContent.includes('web-1'))?.dataset.hostId`, 'Esc in the pane closed it, focus back on the tile');
        await editHost(app, 'web-1');
        await app.until(`document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-detail-title"]')?.textContent === 'web-1'`, 'pane open again');
        await app.click('[data-testid^="ssh-tile-"]', 'pi');
        await app.until(`document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-detail-title"]')?.textContent === 'web-1' && document.querySelector('[data-testid^="ssh-tile-"][data-state="picked"]')?.textContent.includes('pi')`, 'a click on another card keeps the pane');
        await editHost(app, 'web-1');
        await app.until(`!!document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-detail-close"]')`, 'pane with its X');
        await app.click('[data-testid="ssh-detail"] [data-testid="ssh-detail-close"]');
        await app.until(paneGone, 'the X closed the pane');
        // "Nowy klucz > mode" always switches an open new-key pane to that mode, also after the mode was changed inside it.
        // Nowy klucz from Hosty switches to Klucze (the key forms belong there); Klucze has its own Nowy klucz button.
        const pickKey = async (mode) => { await app.click('[data-testid="ssh-view-main"] [data-testid="ssh-view-actions"] button', 'Nowy klucz'); await app.click('[data-testid="context-menu"] [role=menuitem]', mode); };
        await pickKey('Wklej klucz');
        await app.until(`!!document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-editor"] textarea')`, 'paste mode');
        await app.click('[data-testid="ssh-detail"] [data-testid="ssh-segmented"] button', 'Wygeneruj klucz');
        await app.until(`!document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-editor"] textarea')`, 'generate chosen in the pane');
        await pickKey('Wklej klucz');
        await app.until(`!!document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-editor"] textarea')`, 'paste mode again from the header');
        await pickKey('Importuj z pliku');
        await app.until(`!!document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-drop"]')`, 'file mode from the header');
        if (await app.evaluate(`document.querySelector('[data-testid^="ssh-nav-"][aria-selected="true"]')?.dataset.section`) !== 'keys') throw new Error('a new key did not switch to Klucze');
        await app.click('[data-testid="ssh-nav-hosts"]');
        await app.until(`!!document.querySelector('[data-testid="ssh-view-group"]') && !document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-drop"]')`, 'back in Hosty, the new-key draft dropped');
        // A group opens as an SSH-only grid named after it; the SSH tab stays open.
        await app.evaluate(`(() => { const group = [...document.querySelectorAll('[data-testid="ssh-view-group"]')].find((g) => g.querySelector('[data-testid="ssh-group-head"]')?.textContent.includes('lab')); group.querySelector('[data-testid="ssh-group-open"]').click(); return true; })()`);
        await app.until(`document.querySelectorAll('[data-testid^="cell-"][data-cell-id] [data-testid="ssh-fingerprint"]').length === 3`, 'host key prompt in all three cells');
        await app.until(`document.querySelector('[data-testid="workspace-tabs"] [data-testid^="workspace-tab-"][data-kind="grid"][aria-selected="true"] [data-testid="tab-label"]')?.textContent === 'lab' && !!document.querySelector('[data-testid="ssh-workspace"]') && !document.querySelector('[data-testid="workspace-tabs"] [data-testid^="workspace-tab-"][data-kind="ssh"]')`, 'tab named after the group, SSH view kept in the background');
        await app.screenshot('ssh-group-grid.png');
      } finally { await app.close(); }
    } finally { server.stop(); removeScratch(root); }
  },
  /** 0.9.2 SSH mode: the side panel shows Hosty, Klucze, Znane hosty and SFTP (enabled in 0.9.8) while the SSH view is in front; Projects brings the normal panel back. */
  async sshMode() {
    const server = await startTestServer(['--no-auth']);
    const root = scratchRoot('ssh-mode');
    const shot = (name) => app.screenshot(`092-ssh-mode-${name}.png`);
    let app;
    try {
      const hosts = [testHost(server.port, { label: 'web-1', group: 'lab' }), testHost(server.port, { label: 'web-2', group: 'lab' }), testHost(server.port, { label: 'db', group: 'prod' }), testHost(server.port, { label: 'pi' })];
      // The side panel starts folded; one grid tab (an idle SSH cell) and one file in the project.
      const state = sshState({ projectPath: join(root, 'project'), hosts, cells: [hosts[3].id] });
      state.sidebarCollapsed = true;
      writeState(root, state);
      writeFileSync(join(root, 'project', 'notes.txt'), 'notes\n');
      writeKnownHost(root, server);
      app = await launchApp(root);
      try {
        // A roomy window first (the narrow one comes at the end).
        await app.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
        const navState = `[...document.querySelectorAll('[data-testid^="side-panel-"] [data-testid^="ssh-nav-"]')].map((b) => b.dataset.section + (b.disabled ? ':off' : '') + (b.getAttribute('aria-selected') === 'true' ? ':on' : '')).join('|')`;
        const folded = `window.__mc.useStore.getState().s.sidebarCollapsed === true`;
        const sshHidden = `getComputedStyle(document.querySelector('[data-testid="ssh-workspace"]')).display === 'none'`;
        const showGrid = () => app.evaluate(`document.querySelector('[data-testid="workspace-tabs"] [data-testid^="workspace-tab-"][data-kind="grid"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))`);
        // Entering SSH mode from the tile keeps a folded side panel folded: the view shows its sections as a row instead.
        await app.click('[data-testid="rail-tile-ssh"]');
        await app.until(`!!document.querySelector('[data-testid="ssh-view"] [data-testid^="ssh-tile-"]') && !document.querySelector('[data-testid^="side-panel-"]') && !!document.querySelector('[data-testid="ssh-view-main"] [data-testid="ssh-nav"][aria-orientation="horizontal"]') && ${folded}`, 'SSH mode with the side panel still folded');
        await showGrid();
        await app.until(`${sshHidden} && ${folded}`, 'left SSH mode, the fold unchanged');
        await app.click('[data-testid="rail-tile-ssh"]');
        await app.until(`!!document.querySelector('[data-testid="ssh-nav"][aria-orientation="horizontal"]') && ${folded}`, 'SSH mode from the rail again, still folded');
        // In SSH mode the SSH tile unfolds the side panel (and folds it again later).
        await app.click('[data-testid="rail-tile-ssh"]');
        await app.until(`!!document.querySelector('[data-testid="ssh-view"] [data-testid^="ssh-tile-"]') && !!document.querySelector('[data-testid^="side-panel-"] [data-testid="ssh-nav"]')`, 'SSH mode with its navigation in the side panel');
        if (await app.evaluate(navState) !== 'hosts:on|keys|knownHosts|sftp') throw new Error(`side panel entries: ${await app.evaluate(navState)}`);
        if (await app.evaluate(`document.querySelector('[data-testid="ssh-nav-sftp"]').textContent.includes('wkrótce')`)) throw new Error('SFTP still has the coming-soon note');
        if (await app.evaluate(`!!document.querySelector('[data-testid="side-panel-projects"]')`)) throw new Error('the projects panel is still shown in SSH mode');
        // 0.9.8: SFTP is a section: it shows the SFTP view (the host tiles go), Hosty brings them back.
        await app.click('[data-testid="ssh-nav-sftp"]');
        await app.until(`${navState} === 'hosts|keys|knownHosts|sftp:on' && !!document.querySelector('[data-testid="sftp-view"] [data-testid="sftp-connect"]') && getComputedStyle(document.querySelector('[data-testid="ssh-view"]')).display === 'none'`, 'SFTP section');
        await app.click('[data-testid="ssh-nav-hosts"]');
        await app.until(`${navState} === 'hosts:on|keys|knownHosts|sftp' && getComputedStyle(document.querySelector('[data-testid="sftp-host"]')).display === 'none'`, 'Hosty again');
        await app.until(`document.querySelectorAll('[data-testid="ssh-group-tile"]').length === 3 && !document.querySelector('[data-testid="ssh-detail"]')`, 'group tiles, no details pane');
        await shot('hosts');
        // Klucze: the empty state, then a generated key as a tile with its editor.
        await app.click('[data-testid="ssh-nav-keys"]');
        await app.until(`!!document.querySelector('[data-testid="ssh-view-main"] [data-testid="ssh-empty"]') && !document.querySelector('[data-testid="ssh-view-head"]')`, 'empty Klucze');
        await shot('keys-empty');
        const generated = await app.evaluate(`window.mc.ssh.generateKey({ label: 'deploy', type: 'ed25519', savePassphrase: false })`);
        if (!generated.ok) throw new Error(`key generation failed: ${JSON.stringify(generated)}`);
        await app.until(`document.querySelectorAll('[data-testid^="ssh-key-tile-"]').length === 1`, 'key tile');
        await app.click('[data-testid^="ssh-key-tile-"]', 'deploy');
        await app.until(`document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-detail-title"]')?.textContent === 'deploy' && !!document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-public-key"]')`, 'key editor');
        if (!(await app.evaluate(`document.querySelector('[data-testid^="ssh-key-tile-"]').textContent.includes('SHA256:')`))) throw new Error('the key tile shows no fingerprint');
        await shot('keys');
        // A host link in the key editor would switch back to Hosty; Znane hosty lists the trusted test server.
        await app.click('[data-testid="ssh-nav-knownHosts"]');
        await app.until(`document.querySelectorAll('[data-testid="ssh-known-row"]').length === 1 && !document.querySelector('[data-testid="ssh-detail"]')`, 'known hosts list without a details pane');
        const row = await app.evaluate(`document.querySelector('[data-testid="ssh-known-row"]').textContent`);
        if (!row.includes(server.fingerprint) || !row.includes(String(server.port))) throw new Error(`known host row: ${row}`);
        await shot('known-hosts');
        // Keyboard: arrows move through the enabled entries only.
        await app.evaluate(`document.querySelector('[data-testid^="ssh-nav-"][aria-selected="true"]').focus()`);
        await app.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
        await app.until(`document.querySelector('[data-testid^="ssh-nav-"][aria-selected="true"]')?.dataset.section === 'sftp' && document.activeElement?.dataset.section === 'sftp'`, 'ArrowDown goes on to SFTP');
        await app.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
        await app.until(`document.querySelector('[data-testid^="ssh-nav-"][aria-selected="true"]')?.dataset.section === 'hosts' && document.activeElement?.dataset.section === 'hosts'`, 'ArrowDown wraps from SFTP to Hosty');
        // Folded side panel: the SSH tile folds it, the view offers the sections itself.
        await app.click('[data-testid="rail-tile-ssh"]');
        await app.until(`!document.querySelector('[data-testid^="side-panel-"]') && !!document.querySelector('[data-testid="ssh-view-main"] [data-testid="ssh-nav"][aria-orientation="horizontal"]')`, 'compact sections in the folded state');
        await app.click('[data-testid="ssh-view-main"] [data-testid="ssh-nav"][aria-orientation="horizontal"] [data-testid^="ssh-nav-"]', 'Klucze');
        await app.until(`document.querySelectorAll('[data-testid^="ssh-key-tile-"]').length === 1`, 'Klucze from the compact row');
        await shot('collapsed');
        await app.click('[data-testid="rail-tile-ssh"]');
        await app.until(`!!document.querySelector('[data-testid^="side-panel-"] [data-testid="ssh-nav"]') && !document.querySelector('[data-testid="ssh-nav"][aria-orientation="horizontal"]')`, 'side panel back');
        await app.click('[data-testid="ssh-nav-hosts"]');
        // A narrow window (1100x700) with the side panel open.
        await app.cdp('Emulation.setDeviceMetricsOverride', { width: 1100, height: 700, deviceScaleFactor: 1, mobile: false });
        await sleep(400);
        await editHost(app, 'web-1');
        await app.until(`document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-detail-title"]')?.textContent === 'web-1'`, 'host details in the narrow window');
        const overflow = await app.evaluate(`(() => { const m = document.querySelector('[data-testid="ssh-view-main"]'); return m.scrollWidth > m.clientWidth + 1; })()`);
        if (overflow) throw new Error('the host column overflows in a narrow window');
        await shot('narrow');
        // Leaving SSH mode: the Projects tile brings the normal side panel and the grid back; the SSH view stays open in the background (no tab in the strip since 1.0.4).
        await app.click('[data-testid="rail-tile-projects"]');
        await app.until(`!document.querySelector('[data-testid="ssh-nav"]') && !!document.querySelector('#sidebar-projects') && getComputedStyle(document.querySelector('[data-testid="ssh-workspace"]')).display === 'none' && !!document.querySelector('[data-testid="ssh-workspace"]') && !document.querySelector('[data-testid="workspace-tabs"] [data-testid^="workspace-tab-"][data-kind="ssh"]')`, 'normal side panel back');
        const rail = await app.evaluate(`[document.querySelector('[data-testid="rail-tile-ssh"]').getAttribute('aria-selected'), document.querySelector('[data-testid="rail-tile-projects"]').getAttribute('aria-selected')].join('|')`);
        if (rail !== 'false|true') throw new Error(`rail after leaving SSH mode: ${rail}`);
        // The SSH tile brings SSH mode back on the section that was chosen; a grid tab ends it again.
        await app.click('[data-testid="rail-tile-ssh"]');
        await app.until(`document.querySelector('[data-testid^="side-panel-"] [data-testid^="ssh-nav-"][aria-selected="true"]')?.dataset.section === 'hosts'`, 'SSH mode again from the rail');
        await shot('back');
        // "Pokaż w panelu plików" on a file tab ends SSH mode and reveals the file in the Files panel.
        await showGrid();
        await app.click('[data-testid="rail-tile-files"]');
        await app.until(`!!document.querySelector('[data-testid="explorer-row-notes.txt"]')`, 'file in the Files panel');
        await app.click('[data-testid="explorer-row-notes.txt"]');
        await app.until(`!!document.querySelector('[data-testid="workspace-tabs"] [data-testid^="workspace-tab-"][data-kind="file"]')`, 'file tab');
        await app.click('[data-testid="rail-tile-ssh"]');
        await app.until(`!!document.querySelector('[data-testid^="side-panel-"] [data-testid="ssh-nav"]')`, 'SSH mode before the reveal');
        await app.evaluate(`document.querySelector('[data-testid="workspace-tabs"] [data-testid^="workspace-tab-"][data-kind="file"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 400, clientY: 50 }))`);
        await app.click('[data-testid="context-menu"] [data-testid="context-menu-item"]', 'Pokaż w panelu plików');
        await app.until(`!document.querySelector('[data-testid^="side-panel-"] [data-testid="ssh-nav"]') && !!document.querySelector('#sidebar-files [data-testid="explorer-row-notes.txt"]') && ${sshHidden}`, 'file revealed, SSH mode ended');
      } finally { await app.close(); }
    } finally { server.stop(); removeScratch(root); }
  },
  /** 0.9.2 polish: the details pane only while something is chosen, the calmer Hosty, "Pokaż klucz prywatny" and "Zastąp klucz prywatny". */
  async polish() {
    const root = scratchRoot('polish');
    const shot = (name) => app.screenshot(`092-polish-${name}.png`);
    let app;
    try {
      const hosts = [testHost(2222, { label: 'web-1', group: 'lab' }), testHost(2222, { label: 'web-2', group: 'lab' }), testHost(2222, { label: 'db', group: 'prod' }), testHost(2222, { label: 'pi' }), testHost(2222, { label: 'nas' })];
      // One grid tab with an idle SSH cell (it never connects by itself, D5), so the view can go to the background.
      writeState(root, sshState({ projectPath: join(root, 'project'), hosts, cells: [hosts[4].id] }));
      // A throwaway key for the replacement (never a real key of anybody).
      const replacement = ssh2.utils.generateKeyPairSync('ed25519', { comment: 'replacement@check' });
      const parsed = ssh2.utils.parseKey(replacement.public);
      const newFingerprint = `SHA256:${createHash('sha256').update((Array.isArray(parsed) ? parsed[0] : parsed).getPublicSSH()).digest('base64').replace(/=+$/, '')}`;
      app = await launchApp(root);
      try {
        await app.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
        const fullWidth = `!document.querySelector('[data-testid="ssh-detail"]') && document.querySelector('[data-testid="ssh-view-main"]').getBoundingClientRect().width === document.querySelector('[data-testid="ssh-view"]').getBoundingClientRect().width`;
        const showGrid = () => app.evaluate(`document.querySelector('[data-testid="workspace-tabs"] [data-testid^="workspace-tab-"][data-kind="grid"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))`);
        await app.click('[data-testid="rail-tile-ssh"]');
        await app.until(`document.querySelectorAll('[data-testid="ssh-view"] [data-testid^="ssh-tile-"]').length === 5 && ${fullWidth}`, 'Hosty at full width without a pane');
        const tiles = await app.evaluate(`[...document.querySelectorAll('[data-testid="ssh-group-tile"]')].map((e) => e.textContent).join('|')`);
        if (tiles !== 'Wszystkie5|lab2|prod1') throw new Error(`group tiles: ${tiles}`);
        const heads = await app.evaluate(`[...document.querySelectorAll('[data-testid="ssh-group-head"] [data-testid="ssh-group-name"]')].map((e) => e.textContent).join('|')`);
        if (heads !== 'lab|prod|Bez grupy') throw new Error(`group headings: ${heads}`);
        if (await app.evaluate(`document.querySelector('[data-testid="ssh-broadcast-open"]').textContent`) !== 'Wysyłanie masowe (1)') throw new Error('bulk send button label');
        await shot('hosts-empty');
        await app.click('[data-testid^="ssh-tile-"]', 'web-1');
        await app.until(`!!document.querySelector('[data-testid^="ssh-tile-"][data-state="picked"]') && ${fullWidth}`, 'a click only picks the card');
        await editHost(app, 'web-1');
        await app.until(`document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-detail-title"]')?.textContent === 'web-1' && document.querySelector('[data-testid="ssh-view-main"]').getBoundingClientRect().width < document.querySelector('[data-testid="ssh-view"]').getBoundingClientRect().width`, 'pane next to the tiles');
        await shot('host-selected');
        await app.click('[data-testid="ssh-detail"] [data-testid="ssh-detail-close"]');
        await app.until(fullWidth, 'pane closed by its X');
        // Unsaved edits are never dropped silently: Esc and the X ask; "Anuluj" keeps the edit, "Odrzuć zmiany" closes.
        const discardAsked = `[...document.querySelectorAll('[data-testid="dialog-confirm-foot"] button')].some((b) => b.textContent === 'Odrzuć zmiany')`;
        await editHost(app, 'web-1');
        await app.until(`!!document.querySelector('[data-testid="ssh-detail"] [data-field=label]')`, 'host form');
        await app.setValue('[data-testid="ssh-detail"] [data-field=label]', 'web-1 edited');
        await app.press('Escape');
        await app.until(discardAsked, 'Esc asks before dropping the edit');
        await app.click('[data-testid="dialog-confirm-foot"] button', 'Anuluj');
        await app.until(`!document.querySelector('[data-testid="dialog-confirm-foot"]') && document.querySelector('[data-testid="ssh-detail"] [data-field=label]')?.value === 'web-1 edited'`, 'edit kept after Anuluj');
        await app.click('[data-testid="ssh-detail"] [data-testid="ssh-detail-close"]');
        await app.until(discardAsked, 'the X asks too');
        await app.click('[data-testid="dialog-confirm-foot"] button', 'Odrzuć zmiany');
        await app.until(fullWidth, 'pane closed after discarding');
        // 0.9.3: another tile or another section with unsaved edits asks too; "Anuluj" keeps the item and the edit.
        const labelIs = (v) => `document.querySelector('[data-testid="ssh-detail"] [data-field=label]')?.value === ${JSON.stringify(v)}`;
        const noModal = `!document.querySelector('[data-testid="dialog-confirm-foot"]')`;
        await editHost(app, 'web-1');
        await app.until(labelIs('web-1'), 'host form for the switch');
        await app.setValue('[data-testid="ssh-detail"] [data-field=label]', 'web-1 edited');
        await editHost(app, 'web-2');
        await app.until(discardAsked, 'another tile asks before dropping the edit');
        await app.click('[data-testid="dialog-confirm-foot"] button', 'Anuluj');
        await app.until(`${noModal} && ${labelIs('web-1 edited')} && document.querySelector('[data-testid^="ssh-tile-"][aria-current="true"]')?.textContent.includes('web-1')`, 'Anuluj keeps the item and the edit');
        await app.click('[data-testid="ssh-nav-keys"]');
        await app.until(discardAsked, 'another section asks too');
        await app.click('[data-testid="dialog-confirm-foot"] button', 'Anuluj');
        await app.until(`${noModal} && ${labelIs('web-1 edited')} && document.querySelector('[data-testid^="ssh-nav-"][aria-selected="true"]')?.dataset.section === 'hosts'`, 'Anuluj keeps the section');
        await editHost(app, 'web-2');
        await app.until(discardAsked, 'asked again');
        await app.click('[data-testid="dialog-confirm-foot"] button', 'Odrzuć zmiany');
        await app.until(`${noModal} && ${labelIs('web-2')}`, 'the other tile after discarding');
        // A clean form switches without a question.
        await editHost(app, 'web-1');
        await app.until(`${noModal} && ${labelIs('web-1')}`, 'clean form switched silently');
        // The view going to the background (a grid tab) does not ask and keeps the edit, as in 0.9.2.
        const sshShown = `getComputedStyle(document.querySelector('[data-testid="ssh-workspace"]')).display !== 'none'`;
        await app.setValue('[data-testid="ssh-detail"] [data-field=label]', 'web-1 edited');
        await showGrid();
        await app.until(`${noModal} && !(${sshShown})`, 'grid in front without a question');
        await app.click('[data-testid="rail-tile-ssh"]');
        await app.until(`${noModal} && ${sshShown} && ${labelIs('web-1 edited')}`, 'back in the view with the edit');
        // 1.0.4: the SSH view has no tab in the strip to close; closing the edited pane asks, "Odrzuć zmiany" closes it.
        await app.until(`!document.querySelector('[data-testid="workspace-tabs"] [data-testid^="workspace-tab-"][data-kind="ssh"]')`, 'no SSH tab in the strip');
        await app.click('[data-testid="ssh-detail"] [data-testid="ssh-detail-close"]');
        await app.until(discardAsked, 'closing the edited pane asks');
        await app.click('[data-testid="dialog-confirm-foot"] button', 'Odrzuć zmiany');
        await app.until(`${noModal} && ${sshShown} && ${fullWidth}`, 'the discarded pane closed');
        await editHost(app, 'web-1');
        await app.until(labelIs('web-1'), 'clean host form again');
        await app.click('[data-testid="ssh-detail"] [data-testid="ssh-detail-close"]');
        await app.until(fullWidth, 'pane closed after the switch checks');
        // A clean form closes without a question.
        await editHost(app, 'web-1');
        await app.until(`document.querySelector('[data-testid="ssh-detail"] [data-field=label]')?.value === 'web-1'`, 'clean host form');
        await app.evaluate(`document.querySelector('[data-testid="ssh-detail"] [data-field=label]').focus()`);
        await app.press('Escape');
        await app.until(`${fullWidth} && !document.querySelector('[data-testid="dialog-confirm-foot"]')`, 'clean form closed by Esc without asking');
        // "Nowy host" opens the pane too.
        await app.click('[data-testid="ssh-view-actions"] button', 'Nowy host');
        await app.until(`!!document.querySelector('[data-testid="ssh-detail"] [data-field=address]')`, 'new host form in the pane');
        await app.click('[data-testid="ssh-detail"] [data-testid="ssh-detail-close"]');
        await app.until(fullWidth, 'new host form closed');
        // Klucze: a generated key; the pane only after a click on its tile.
        const generated = await app.evaluate(`window.mc.ssh.generateKey({ label: 'deploy', type: 'ed25519', savePassphrase: false })`);
        if (!generated.ok) throw new Error(`key generation failed: ${JSON.stringify(generated)}`);
        await app.click('[data-testid="ssh-nav-keys"]');
        await app.until(`document.querySelectorAll('[data-testid^="ssh-key-tile-"]').length === 1 && ${fullWidth}`, 'Klucze at full width');
        const openKey = async () => { await app.click('[data-testid^="ssh-key-tile-"]', 'deploy'); await app.until(`document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-detail-title"]')?.textContent === 'deploy' && !!document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-reveal"]')`, 'key editor'); };
        const revealed = `document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-private-text"]')?.value ?? ''`;
        const reveal = async () => {
          await app.click('[data-testid="ssh-detail"] [data-testid="ssh-reveal"]');
          await app.until(`[...document.querySelectorAll('[data-testid="dialog-confirm-foot"] button')].some((b) => b.textContent === 'Pokaż')`, 'reveal confirmation');
          await app.click('[data-testid="dialog-confirm-foot"] button', 'Pokaż');
          await app.until(`${revealed}.includes('BEGIN OPENSSH PRIVATE KEY')`, 'private key shown');
        };
        await openKey();
        // Cancelling the confirmation shows nothing.
        await app.click('[data-testid="ssh-detail"] [data-testid="ssh-reveal"]');
        await app.until(`!!document.querySelector('[data-testid="dialog-confirm-foot"]')`, 'confirmation');
        await app.click('[data-testid="dialog-confirm-foot"] button', 'Anuluj');
        await sleep(300);
        if (await app.evaluate(`!!document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-private-text"]')`)) throw new Error('the key was shown without the confirmation');
        await reveal();
        const stored = await app.evaluate(`window.mc.ssh.revealPrivateKey(${JSON.stringify(generated.key.id)}).then((r) => r.privateKey)`);
        if (await app.evaluate(revealed) !== stored) throw new Error('the shown text is not the stored key');
        await shot('keys-revealed');
        await app.click('[data-testid="ssh-detail"] [data-testid="ssh-hide"]');
        await app.until(`!document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-private-text"]')`, 'Ukryj klucz hides it');
        // A section change drops it (the pane closes); the key reopened shows no text.
        await reveal();
        await app.click('[data-testid="ssh-nav-hosts"]');
        await app.until(`!!document.querySelector('[data-testid="ssh-view"] [data-testid^="ssh-tile-"]') && !document.querySelector('[data-testid="ssh-private-text"]')`, 'section change cleared it');
        await app.click('[data-testid="ssh-nav-keys"]');
        await openKey();
        if (await app.evaluate(`!!document.querySelector('[data-testid="ssh-private-text"]')`)) throw new Error('the private key came back after a section change');
        // The view in the background drops it too.
        await reveal();
        await showGrid();
        await app.until(`getComputedStyle(document.querySelector('[data-testid="ssh-workspace"]')).display === 'none'`, 'grid in front');
        await app.click('[data-testid="rail-tile-ssh"]');
        await app.until(`document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-detail-title"]')?.textContent === 'deploy' && !document.querySelector('[data-testid="ssh-private-text"]')`, 'hidden pane cleared it');
        // Esc in the pane closes it and drops the text.
        await reveal();
        await app.evaluate(`document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-private-text"]').focus()`);
        await app.press('Escape');
        await app.until(`${fullWidth} && !document.querySelector('[data-testid="ssh-private-text"]')`, 'Esc closed the pane with the key');
        // "Zastąp klucz prywatny" with a fresh test key: the fingerprint changes and the editor says the public key is different.
        await openKey();
        const before = await app.evaluate(`document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-fingerprint"]').textContent`);
        await app.click('[data-testid="ssh-detail"] [data-testid="ssh-replace"]');
        await app.until(`!!document.querySelector('[data-testid="ssh-replace-form"] textarea')`, 'replace form');
        await app.setValue('[data-testid="ssh-replace-form"] textarea', replacement.private);
        await app.click('[data-testid="ssh-replace-form"] [data-testid="ssh-editor-primary"]');
        await app.until(`[...document.querySelectorAll('[data-testid="dialog-confirm-foot"] button')].some((b) => b.textContent === 'Zastąp klucz')`, 'replace confirmation');
        await app.click('[data-testid="dialog-confirm-foot"] button', 'Zastąp klucz');
        await app.until(`document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-fingerprint"]')?.textContent === ${JSON.stringify(newFingerprint)}`, 'fingerprint of the replacement');
        if (before === newFingerprint) throw new Error('the fingerprint did not change');
        await app.until(`document.querySelector('[data-testid="ssh-detail"] [role=status] [data-testid="ssh-banner-warn"]')?.textContent.includes('authorized_keys') && !document.querySelector('[data-testid="ssh-replace-form"]') && document.querySelector('[data-testid^="ssh-key-tile-"]').textContent.includes(${JSON.stringify(newFingerprint)})`, 'public key change reported, tile updated');
        if (!(await app.evaluate(`document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-public-key"]').textContent.includes('replacement@check')`))) throw new Error('public key not updated');
        await shot('key-replaced');
        // A narrow window (1100x700): Hosty with and without the pane.
        await app.cdp('Emulation.setDeviceMetricsOverride', { width: 1100, height: 700, deviceScaleFactor: 1, mobile: false });
        await app.click('[data-testid="ssh-nav-hosts"]');
        await sleep(400);
        await shot('narrow-empty');
        await editHost(app, 'web-1');
        await app.until(`document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-detail-title"]')?.textContent === 'web-1'`, 'host details in the narrow window');
        if (await app.evaluate(`(() => { const m = document.querySelector('[data-testid="ssh-view-main"]'); return m.scrollWidth > m.clientWidth + 1; })()`)) throw new Error('the host column overflows in a narrow window');
        // Narrow: the search has its own line, the buttons sit under it; the Library column is open next to the pane.
        const layout = await app.evaluate(`(() => { const s = document.querySelector('[data-testid="ssh-view-head"] [data-testid="ssh-search"]').getBoundingClientRect(); const b = document.querySelector('[data-testid="ssh-view-head"] [data-testid="ssh-view-actions"] button').getBoundingClientRect(); return [b.top >= s.bottom, document.querySelector('[data-testid="library-panel"]')?.getBoundingClientRect().width > 0, Math.round(document.querySelector('[data-testid="ssh-detail"]').getBoundingClientRect().width)]; })()`);
        if (!layout[0] || !layout[1] || layout[2] < 260) throw new Error(`narrow layout: ${JSON.stringify(layout)}`);
        await shot('narrow');
        await app.screenshot('092-final-narrow.png');
        await sleep(2500); // state.json is written debounced
      } finally { await app.close(); }
      for (const file of ['state.json', 'ssh/vault.json']) {
        const text = readFileSync(join(root, 'data', file), 'utf8');
        if (text.includes('PRIVATE KEY') || text.includes(replacement.private.split('\n')[1])) throw new Error(`${file} contains private key text`);
      }
    } finally { removeScratch(root); }
  },
  /** Task 11: a saved preset with three SSH cells opens from the palette and connects; the grid dialog lists hosts. */
  async grid() {
    const server = await startTestServer(['--no-auth']);
    const root = scratchRoot('ssh-grid');
    try {
      const host = testHost(server.port, { label: 'lab' });
      const state = sshState({ projectPath: join(root, 'project'), hosts: [host] });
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
        await app.click('button[title^="Nowa siatka"]');
        await app.until(`!!document.querySelector('[data-testid="dialog-grid"]')`, 'grid dialog');
        await app.click('[data-testid="dialog-grid-cell-source"]');
        await app.screenshot('ssh-grid-dialog.png');
        // M4: choosing a host keeps the cell name empty (the header shows the label once and follows renames).
        await app.click('[data-testid="select-popup"] [data-testid^="select-option-"]', 'lab');
        await app.until(`document.querySelector('[data-testid="dialog-grid-preview-name"]')?.textContent === 'lab' && document.querySelector('[data-testid="dialog-grid-cell-name"]').value === ''`, 'host chosen, name left empty');
        const tabs = await app.evaluate(`window.__mc.useStore.getState().s.projects[0].tabs.length`);
        await app.click('[data-testid="dialog-grid-create"]');
        // A missing agent CLI in the other cells only arms the banner on the first click.
        if (await app.evaluate(`!!document.querySelector('[data-testid="dialog-grid"]')`)) await app.click('[data-testid="dialog-grid-create"]');
        await app.until(`window.__mc.useStore.getState().s.projects[0].tabs.length === ${tabs + 1}`, 'grid opened');
        const named = await app.evaluate(`(() => { const s = window.__mc.useStore.getState().s; const p = s.projects.find((x) => x.id === s.activeProjectId); const t = p.tabs.find((x) => x.id === p.activeTabId); return t.cells.filter((c) => c.ssh).map((c) => c.name ?? null); })()`);
        if (!named.length || named.some((n) => n !== null)) throw new Error(`grid-dialog SSH cells: ${JSON.stringify(named)}`);
        await app.screenshot('ssh-grid-dialog-opened.png');
      } finally { await app.close(); }
    } finally { server.stop(); removeScratch(root); }
  },
  /** W3: a normal grid adds SSH cells from "Dodaj" and from a cell's menu, like choosing a profile. */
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
      const menuHas = (text) => `[...document.querySelectorAll('[data-testid="context-menu"] [data-testid="context-menu-header"], [data-testid="context-menu"] [data-testid="context-menu-item"]')].some((e) => e.textContent.includes(${JSON.stringify(text)}))`;
      /** Exact label match: the cell menu has many items and "pi" is a substring of some. */
      const clickExact = (label) => app.evaluate(`(() => { const el = [...document.querySelectorAll('[data-testid="context-menu"] [data-testid="context-menu-item"]')].find((e) => (e.firstChild?.textContent ?? e.textContent) === ${JSON.stringify(label)}); if (!el) throw new Error('menu item not found: ' + ${JSON.stringify(label)}); el.click(); return true; })()`);
      try {
        await app.until(`document.querySelectorAll('[data-testid^="cell-"][data-cell-id]').length === 1`, 'one shell cell');
        await app.click('[data-testid="workspace-tabs-add"]');
        await app.until(menuHas('web-1') + ` && ` + menuHas('Komórka SSH'), 'SSH section with the hosts in the Dodaj menu');
        await app.screenshot('091-grid-add-menu.png');
        await clickExact('web-1');
        await app.until(`document.querySelectorAll('[data-testid^="cell-"][data-cell-id]').length === 2 && document.querySelectorAll('[data-testid^="cell-"][data-cell-id] [data-testid^="cell-head-"] [data-testid="ssh-host"]').length === 1`, 'an SSH cell joined the grid');
        await app.evaluate(`(() => { const head = document.querySelector('[data-testid^="cell-"][data-cell-id] [data-testid^="cell-head-"]'); head.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 60 })); return true; })()`);
        await app.until(menuHas('Dodaj komórkę SSH'), 'SSH section in the cell menu');
        await app.screenshot('091-grid-add-cell-menu.png');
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
        await app.click('[data-testid="rail-tile-ssh"]');
        await app.until(`!!document.querySelector('[data-testid="ssh-view"] [data-testid^="ssh-tile-"]')`, 'host tiles');
        await app.click('[data-testid="ssh-view-group"] [data-testid="ssh-group-open"]');
        await connected(app, 3);
        await app.until(`${CELL_BUFFERS}.length === 3 && ${CELL_BUFFERS}.every((t) => !t.includes('[SSH') && t.includes('$'))`, 'three cells with a prompt');
        // "Wysyłanie masowe" in the SSH view's header targets the active grid.
        const showGrid = () => app.evaluate(`[...document.querySelectorAll('[data-testid="workspace-tabs"] [data-testid^="workspace-tab-"][data-kind="grid"]')].find((t) => t.textContent.includes('lab')).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))`);
        await app.click('[data-testid="rail-tile-ssh"]');
        await app.click('[data-testid="ssh-view-head"] [data-testid="ssh-broadcast-open"]', 'Wysyłanie masowe (3)');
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
        await showGrid();
        await app.until(`getComputedStyle(document.querySelector('[data-testid="ssh-workspace"]')).display === 'none'`, 'grid in front');
        await app.click('[data-testid^="cell-head-"] [data-testid="ssh-host"]');
        await app.click('[data-testid="context-menu"] [data-testid="context-menu-item"]', 'Rozłącz');
        await app.until(`document.querySelectorAll('[data-testid^="cell-"][data-cell-id] [data-testid="ssh-card"][data-state~="disconnected"]').length === 1`, 'first cell disconnected');
        await app.click('[data-testid="rail-tile-ssh"]');
        await app.click('[data-testid="ssh-view-head"] [data-testid="ssh-broadcast-open"]', 'Wysyłanie masowe');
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
  /** Task 13: Settings > SSH shows the storage and the known host, and removes it. */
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
        await app.click('[data-testid="settings-nav"] [role=tab]', 'SSH');
        await app.until(`!!document.querySelector('[data-testid="ssh-known"]')`, 'known hosts table');
        const storage = await app.evaluate(`document.querySelector('[data-testid="settings-content"]').textContent`);
        if (!/Szyfrowanie: (Windows \(DPAPI\)|pęk kluczy macOS)/.test(storage)) throw new Error('storage line missing');
        if (storage.includes('tylko do odczytu:')) throw new Error('a healthy store is shown as read-only');
        if (!storage.includes(join(root, 'data', 'ssh', 'known_hosts.json'))) throw new Error('known hosts file path missing');
        await app.screenshot('ssh-settings.png');
        await app.click('[data-testid="ssh-known"] button', 'Usuń');
        await app.until(`document.querySelector('[data-testid="settings-content"]').textContent.includes('Brak znanych hostów')`, 'known host removed');
      } finally { await app.close(); }
    } finally { server.stop(); removeScratch(root); }
  },
  /** Task 13 (a)-(c): a vault and a known hosts file of a newer format open read-only; Settings says so, shows both paths, and neither file is touched. */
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
        await app.click('[data-testid="settings-nav"] [role=tab]', 'SSH');
        await app.until(`document.querySelectorAll('[data-testid="settings-content"] [data-testid="ssh-banner-warn"]').length === 2`, 'two read-only notes');
        const text = await app.evaluate(`document.querySelector('[data-testid="settings-content"]').textContent`);
        for (const needle of ['Sejf SSH jest tylko do odczytu', vaultFile, 'Lista znanych hostów jest tylko do odczytu', hostsFile, 'Zaufaj i zapisz', 'Zastąp zapisany klucz']) {
          if (!text.includes(needle)) throw new Error(`Settings text misses: ${needle}`);
        }
        if (!(await app.evaluate(`[...document.querySelectorAll('[data-testid="ssh-known"] button')].every((b) => b.disabled)`))) throw new Error('remove buttons are enabled on a read-only store');
        await app.screenshot('ssh-settings-readonly.png');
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
   * again (not after a reload); a host without it stays idle. "Połącz ponownie wszystkie SSH" (tab menu, palette) connects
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
        // "Połącz ponownie wszystkie SSH" is offered (two idle cells) and connects both.
        if (!(await tabMenu()).includes('Połącz ponownie wszystkie SSH')) throw new Error('tab menu lacks "Połącz ponownie wszystkie SSH" with idle cells');
        await app.screenshot('ssh-reconnect-all-menu.png');
        await app.click('[data-testid="context-menu"] [data-testid="context-menu-item"]', 'Połącz ponownie wszystkie SSH');
        await app.until(`${cellIs(autoCell, 'connected')} && ${cellIs(manualCell, 'connected')}`, 'reconnect all connected both cells');
        if ((await tabMenu()).includes('Połącz ponownie wszystkie SSH')) throw new Error('"Połącz ponownie wszystkie SSH" still offered with every cell connected');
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
        // The option in the host form of the SSH view.
        await app.click('[data-testid="rail-tile-ssh"]');
        await app.until(`document.querySelectorAll('[data-testid="ssh-view"] [data-testid^="ssh-tile-"]').length === 2`, 'host tiles');
        await editHost(app, 'auto-host');
        await app.until(`!!document.querySelector('[data-testid="ssh-detail"] [data-testid="ssh-he-more"]')`, 'host form');
        await showMore(app);
        await app.until(`!!document.querySelector('[data-testid="ssh-detail"] [data-field=reconnectOnStart]')`, 'reconnect option in the host form');
        if (await app.evaluate(`document.querySelector('[data-testid="ssh-detail"] [data-field=reconnectOnStart]').getAttribute('aria-checked') === 'true'`)) throw new Error('the option is on by default');
        await app.click('[data-testid="ssh-detail"] [data-field=reconnectOnStart]');
        await app.evaluate(`document.querySelector('[data-testid="ssh-detail"] [data-field=reconnectOnStart]').scrollIntoView({ block: 'center' }), true`);
        await app.screenshot('ssh-reconnect-option.png');
        await app.click('[data-testid="ssh-detail"] [data-testid="ssh-editor"] [data-testid="ssh-editor-primary"]', 'Zapisz');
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
        await app.click('[data-testid="rail-tile-ssh"]');
        await app.until(`!!document.querySelector('[data-testid="ssh-view"] [data-testid="ssh-banner-warn"]')`, 'unavailable banner');
        await app.screenshot('ssh-no-safestorage.png');
        // Back to the grid with the SSH cell (grid tabs select on mousedown).
        await app.evaluate(`document.querySelector('[data-testid="workspace-tabs"] [data-testid^="workspace-tab-"][data-kind="grid"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))`);
        await app.until(`getComputedStyle(document.querySelector('[data-testid="ssh-workspace"]')).display === 'none'`, 'grid in front');
        await app.click('[data-testid="ssh-card"] button', 'Połącz');
        await app.until(`!!document.querySelector('[data-testid="ssh-fingerprint"]')`, 'host key');
        await app.click('[data-testid="ssh-card"] button', 'Zaufaj i zapisz');
        await connectWithPassword(app, server.password, { save: true });
        await connected(app, 1);
        // The password is kept in memory for the session: a reconnect does not ask again.
        await app.click('[data-testid^="cell-head-"] [data-testid="ssh-host"]');
        await app.click('[data-testid="context-menu"] [data-testid="context-menu-item"]', 'Rozłącz');
        await app.until(`document.querySelector('[data-testid="ssh-card"][data-state~="ended"] [data-testid="ssh-card-reconnect"]')?.textContent === 'Połącz ponownie'`, 'disconnected card');
        await app.click('[data-testid="ssh-card-reconnect"]', 'Połącz ponownie');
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
