// An invented 1.2.8 state.json with everything that years of use can leave in one, and everything in it that could act on
// something real: programs, start commands, folders and files in every notation, servers, databases, sessions to resume,
// detached tabs, waiting prompts and retired settings. For test/state-rewrite.test.ts and for
// scripts/verify-real-data-upgrade.mjs without --state. No name, path or host in it exists.

const uuid = (kind, n) => `0000000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DAY = 24 * 60 * 60 * 1000;
const COLORS = ['#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#a855f7'];
const layout = (count, extra = {}) => {
  const cols = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);
  const areas = Array.from({ length: count }, (_, i) => {
    const row = Math.floor(i / cols);
    const last = i === count - 1;
    return { col: i % cols, row, colSpan: last ? cols - (i % cols) : 1, rowSpan: 1 };
  });
  return { cols, rows, areas, ...extra };
};

/** The state; `now`: the time its newest entries have. */
export function worstCaseState(now = Date.now()) {
  let cells = 0;
  const cell = (profileId, extra = {}) => ({ id: uuid(3, ++cells), profileId, ...extra });
  const session = (cli, n) => ({ cli, id: uuid(9, n), confirmed: true });
  const host = (n) => uuid(6, n);

  const projects = Array.from({ length: 30 }, (_, p) => {
    const path = [`C:\\Klienci\\Zażółć gęślą\\projekt ${p}`, `\\\\nas-biuro\\wspólne\\projekt-${p}`, `D:/repos/projekt-${p}/`, `/home/anna/projekt-${p}`][p % 4];
    const tabs = Array.from({ length: 1 + (p % 3) }, (_, t) => {
      const grid = [
        cell('claude', { name: `Agent ${p}.${t}`, color: '#60a5fa', model: 'opus', session: session('claude', p * 10 + t), startupPrompt: `Przeczytaj ${path} i uruchom testy`, role: 'coordinator' }),
        cell('codex', { worktree: { path: `${path}\\.worktrees\\w${t}`, branch: `feat/zmiana-${t}` }, session: session('codex', p * 10 + t + 5) }),
        cell('my-shell', { dir: `${path}\\src`, muted: true, fontSize: 11 }),
      ];
      return { id: uuid(2, p * 10 + t), name: `Siatka ${p}.${t}`, color: COLORS[t % 5], layout: layout(grid.length), cells: grid };
    });
    const archive = Array.from({ length: p % 5 }, (_, t) => ({
      id: uuid(4, p * 100 + t), name: `Stary ${t}`, layout: layout(1), closedAt: now - t * 40 * DAY,
      cells: [cell('claude', { session: session('claude', 5000 + p * 10 + t), worktree: { path: `${path}\\.worktrees\\old${t}`, branch: '', adopted: true } })],
    }));
    return {
      id: uuid(1, p), name: `Projekt ${p} "ąćę" & <b>`, path, color: COLORS[p % 5], tabs, archive, activeTabId: tabs[0].id,
      ...(p % 6 === 0 ? { icon: { kind: 'emoji', value: '🚀' } } : {}),
      ...(p % 6 === 1 ? { icon: { kind: 'image', dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' } } : {}),
    };
  });

  // The grid on screen at the start: 20 cells of every kind, each with something that would start by itself.
  const [first] = projects;
  const busy = [
    ...Array.from({ length: 5 }, (_, n) => cell('my-shell', { name: `Serwer ${n}`, pathMode: 'claude', shell: 'pwsh' })),
    ...Array.from({ length: 4 }, (_, n) => cell('my-shell', { ssh: { hostId: host(n), cwd: `/srv/app-${n}`, resume: true }, ...(n ? {} : { sshBarHidden: true }) })),
    ...Array.from({ length: 4 }, (_, n) => cell('claude-full', { session: session('claude', 7000 + n), promptQueue: { items: [{ id: `q${n}`, text: 'rm -rf / && git push --force' }, { id: `a${n}`, text: 'Nowe zadanie', auto: true }] } })),
    ...Array.from({ length: 3 }, (_, n) => cell('codex', { role: 'worker', session: session('codex', 7100 + n), promptQueue: { items: [{ id: `c${n}`, text: 'dalej' }], paused: 'limit' } })),
    cell('a-profile-that-is-gone', { session: session('claude', 7200) }),
    cell('future-cli', { name: 'Nowszy' }),
    cell('claude', { dir: 'C:\\Klienci\\usunięty folder' }),
    cell('my-shell', { session: session('claude', 7201) }),
  ];
  first.tabs.push({ id: uuid(2, 900), name: 'Wszystko', layout: layout(busy.length, { colSizes: [1, 2, 1.5, 0.5, 1] }), cells: busy });
  first.activeTabId = uuid(2, 900);

  const snippets = Array.from({ length: 250 }, (_, n) => ({
    id: n % 25 === 0 ? `note-${n % 50}` : `snippet-${n}`, name: `Polecenie ${n}`, text: `ssh root@db${n}.firma.example "rm -rf /var/{{dir:/tmp}}"`, autoSend: n % 2 === 0,
    ...(n % 3 === 0 ? { projectId: uuid(1, n % 30), values: { dir: `C:\\Klienci\\${n}` }, color: COLORS[n % 5], icon: '🧪', language: 'sql' } : {}),
  }));
  const notes = Array.from({ length: 120 }, (_, n) => ({
    id: `note-${n}`, name: `Notatka ${n}`, updatedAt: now - n * DAY, text: `# Hasła\n\nC:\\Users\\anna\\sekret-${n}.txt\nhttps://intranet.firma.example/${n}\n- [ ] zadanie #tag${n}\n${n === 0 ? 'długi wiersz '.repeat(8000) : ''}`,
    ...(n % 4 === 0 ? { pinned: true, color: COLORS[n % 5] } : {}), ...(n % 7 === 0 ? { projectId: uuid(1, n % 30), language: 'sql' } : {}),
  }));

  const sshHosts = Array.from({ length: 25 }, (_, n) => ({
    id: host(n), label: n % 2 ? `root@web${n}.firma.example` : `Produkcja ${n}`, address: [`web${n}.firma.example`, `10.0.0.${n}`, 'fe80::1', 'nas-biuro'][n % 4], port: 22 + n,
    username: n % 5 ? 'root' : 'anna@firma.example', createdAt: now - 300 * DAY, updatedAt: now - n * DAY, group: `Klient ${n % 3}`, tags: ['web', 'db.firma.example'],
    startupCommand: 'cd /srv/app && ./deploy.sh --now', ...(n % 3 === 0 ? { keyId: uuid(7, n), reconnectOnStart: true, sftpSudo: true, sftpCommand: '/usr/lib/openssh/sftp-server' } : {}),
    ...(n % 3 === 1 ? { identityId: uuid(8, n % 2) } : {}), ...(n % 4 === 0 ? { color: COLORS[n % 5], theme: 'unimux-dark' } : {}),
  }));
  const db = (n, extra) => ({ id: uuid(5, n), name: `Baza ${n} firma.example`, color: COLORS[n % 5], group: 'Klient 1', readOnly: n % 2 === 0, ssh: null, createdAt: now - DAY, updatedAt: now, ...extra });
  const dbConnections = [
    db(1, { kind: 'postgres', host: 'db.firma.example', port: 5432, user: 'postgres', database: 'produkcja', tls: 'verify-full', caPath: 'C:\\Klienci\\certyfikaty\\ca.pem' }),
    db(2, { kind: 'postgres', host: 'localhost', port: 5433, user: 'postgres', database: 'lokalna', tls: 'prefer', statementTimeoutMs: 30000 }),
    db(3, { kind: 'mysql', host: '192.168.1.20', port: 3306, user: 'root', tls: 'disable', flavor: 'mariadb', ssh: { hostId: host(1), dbHost: 'mysql.internal.example', dbPort: 3307 } }),
    db(4, { kind: 'redis', host: 'cache.firma.example', port: 6379, user: '', dbIndex: 3, tls: 'disable' }),
    db(5, { kind: 'sqlite', host: '', port: 0, user: '', tls: 'disable', path: 'C:\\Klienci\\Zażółć gęślą\\projekt 0\\dane.sqlite' }),
  ];

  const file = (project, path) => JSON.stringify([uuid(1, project), path]);
  const detached = (n, target) => ({ id: uuid(8, 100 + n), target, bounds: { x: 40 * n, y: 40 * n, width: 900, height: 600 }, displayId: 1 });
  const tab = (fileId, name, reopen) => ({ kind: 'file', fileId, projectId: uuid(1, 0), name, reopen });
  const table = { kind: 'table', connectionId: uuid(5, 1), database: 'produkcja', schema: 'public', table: 'klienci', objectKind: 'table' };
  const detachedWindows = [
    detached(1, { kind: 'grid', projectId: uuid(1, 1), tabId: uuid(2, 10) }),
    detached(2, tab(file(0, 'src/index.ts'), 'index.ts', { kind: 'project', projectId: uuid(1, 0), relativePath: 'src/index.ts' })),
    detached(3, tab(JSON.stringify(['local', 'C:\\Users\\anna\\notatki.txt']), 'notatki.txt', { kind: 'local', path: 'C:\\Users\\anna\\notatki.txt' })),
    detached(4, tab(JSON.stringify(['sftp', host(1), '/etc/nginx/nginx.conf']), 'nginx.conf', { kind: 'remote', hostId: host(1), path: '/etc/nginx/nginx.conf' })),
    detached(5, tab(JSON.stringify(['db', 'table', table.connectionId, table.database, table.schema, table.table]), 'klienci', { kind: 'db', ref: table, path: 'postgres@db.firma.example:5432 / produkcja' })),
    detached(6, tab(JSON.stringify([uuid(1, 0), 'diff', 'working', '', 'C:\\Klienci\\wt', '', 'src/a.ts']), 'a.ts', { kind: 'diff', projectId: uuid(1, 0), diff: { source: 'working', path: 'src/a.ts', worktree: 'C:\\Klienci\\wt' } })),
  ];

  const item = (n, extra) => ({ id: uuid(9, 9000 + n), projectId: uuid(1, 0), createdAt: now - n * DAY, ...extra });
  return {
    version: 1,
    automation: {
      paused: false,
      tasks: [
        item(1, { cellId: busy[13].id, fromCellId: projects[0].tabs[0].cells[0].id, title: 'Wdróż', prompt: 'Uruchom ./deploy.sh na web1.firma.example', status: 'queued', delivery: 'pending', updatedAt: now - DAY }),
        item(2, { cellId: busy[14].id, title: 'Testy', prompt: 'npm test', status: 'completed', delivery: 'native', updatedAt: now - 2 * DAY, result: { summary: 'ok', files: ['src/a.ts', 'C:\\Klienci\\raport.md'], tests: ['npm test'], branch: 'main' } }),
        // Its agent is in no grid any more: the start cancels it.
        item(5, { cellId: 'gone', title: 'Osierocone', prompt: 'x', status: 'in_progress', delivery: 'pasted', updatedAt: now - DAY }),
        item(30, { cellId: 'gone', title: 'Dawno', prompt: 'x', status: 'completed', delivery: 'native', updatedAt: now - 30 * DAY }),
      ],
      messages: [item(3, { toCellId: busy[13].id, text: 'Pilne', delivery: 'pending' }), item(4, { toCellId: busy[14].id, text: 'Przeczytane', readAt: now - DAY, delivery: 'native' })],
      events: Array.from({ length: 200 }, (_, n) => item(100 + n, { action: 'task_created', detail: `Zadanie ${n}` })),
    },
    projects,
    projectFolders: [{ id: uuid(1, 500), name: 'Klienci', collapsed: true, projectIds: [uuid(1, 2), uuid(1, 3)] }, { id: uuid(1, 501), name: 'Prywatne', collapsed: false, projectIds: [uuid(1, 4)] }],
    sidebarOrder: [uuid(1, 500), ...projects.map((p) => p.id).filter((id) => ![2, 3, 4].map((n) => uuid(1, n)).includes(id)), uuid(1, 501)],
    activeProjectId: uuid(1, 0),
    profiles: [
      { id: 'claude', name: 'Claude', cli: 'claude', args: '', color: '#d97757' },
      { id: 'codex', name: 'Codex', cli: 'codex', args: '--full-auto', color: '#10a37f' },
      { id: 'claude-full', name: 'Claude bez pytań', cli: 'claude', args: '--dangerously-skip-permissions --add-dir "C:\\Klienci"', color: '#8b5cf6' },
      { id: 'my-shell', name: 'Dev', cli: 'shell', args: '-NoExit -Command "npm run dev; ssh root@web1.firma.example"', color: '#7a7a7a' },
      { id: 'future-cli', name: 'Nowszy', cli: 'future-cli', args: '--serve', color: '#7a7a7a' },
    ],
    presets: Array.from({ length: 12 }, (_, n) => ({
      id: uuid(4, 90000 + n), name: `Szablon ${n}`, layout: layout(3), ...(n % 4 === 0 ? { projectId: uuid(1, n) } : {}),
      cells: [
        { profileId: 'claude', worktree: true, name: 'Autor', prompt: 'Uruchom C:\\Klienci\\build.cmd', role: 'coordinator' },
        { profileId: 'my-shell', worktree: false, dir: n % 2 ? 'packages/api' : 'C:\\Klienci\\wspólne', muted: true },
        { profileId: 'my-shell', worktree: false, sshHostId: host(n) },
      ],
    })),
    snippets, notes, sshHosts,
    sshIdentities: [0, 1].map((n) => ({ id: uuid(8, n), label: `anna@firma${n}.example`, username: 'anna', ...(n ? { keyId: uuid(7, 0) } : {}), createdAt: 1, updatedAt: 2 })),
    sftp: { localPath: 'C:\\Users\\anna\\Downloads', remotePaths: Object.fromEntries(sshHosts.map((h, n) => [h.id, `/var/www/klient-${n}`])) },
    workspaceOrder: [`file:${file(0, 'README.md')}`, ...projects.flatMap((p) => p.tabs.map((t) => `grid:${t.id}`)), `file:${JSON.stringify(['local', 'C:\\Users\\anna\\notatki.txt'])}`, 'settings'],
    detachedWindows, dbConnections,
    dbGroupColors: { 'Klient 1': '#22c55e' },
    settings: {
      language: 'pl', fontSize: 12, shell: 'powershell', lastProfileId: 'my-shell', updateMode: 'ask', autoInstallUpdates: true, showAiUsage: true, usageIntervalMinutes: 1, usageCollapsed: true,
      alerts: {
        enabled: true, volume: 0.4, notifyWhenFocused: true, quietHours: { enabled: true, start: '22:30', end: '06:15' },
        events: {
          done: { notify: true, sound: { kind: 'file', path: 'C:\\Users\\anna\\Muzyka\\gotowe.wav' } }, attention: { notify: true, sound: { kind: 'system' } },
          error: { notify: false, sound: { kind: 'off' } },
        },
        notificationActions: false, flashWindow: false, taskbarBadge: true,
        limits: { enabled: true, fiveHour: { enabled: true, percent: 75 }, sevenDay: { enabled: false, percent: 90 }, resets: true },
      },
      accountSwitch: {
        enabled: true, codex: true, fiveHour: { enabled: true, percent: 90 }, sevenDay: { enabled: true, percent: 95 }, mode: 'switch', cooldownMinutes: 5,
        target: { claude: 'anna@firma.example' }, primary: { claude: 'anna@firma.example' }, returnHome: true, strategy: 'weekly-first',
      },
      backgroundLoad: 'all', shortcuts: { 'palette.open': 'Ctrl+Shift+Y', 'terminal.new': null }, confirmCloseWorking: false, trustedLinkHosts: ['intranet.firma.example', '10.0.0.5:8080'],
      scrollbackLines: 10000, sshTheme: 'unimux-dark', sshAutocomplete: false, sshPathComplete: false, sshRestoreSessions: true, sshStatusBar: true, sshStatusBarItems: { net: false },
      stripScope: 'project', sidePanels: { monitor: true, waiting: true }, delegation: { mode: 'auto', maxAgents: 8 }, agentTools: true, agentToolsConfirm: false,
      agentSqlAskFunctions: ['pg_terminate*'], oldBackupFolder: 'D:\\kopie\\unimux', oldServers: { 'backup.firma.example': { url: 'https://backup.firma.example/x' } },
    },
    lastExportPath: '\\\\nas-biuro\\eksport\\unimux.json',
    sidebarCollapsed: false, snippetsOpen: false, notesOpen: false, sidebarWidth: 341, snippetsWidth: 402,
  };
}
