// A copy of someone's real state.json that cannot act on anything real (scripts/verify-real-data-upgrade.mjs): every folder
// and file of it becomes an own empty one in a scratch folder (the same real path always the same scratch one, ids
// unchanged), every host, address and port the closed port 1 of this computer, and nothing is left that starts by itself.
// Names, notes, snippets and prompts are data: they stay, and nothing runs them.
//
// What to do with a value is a rule per place of the state's type (scripts/state-types.mjs reads it from src/shared);
// test/state-rewrite.test.ts fails while a place has no rule, or a rule no place. `leftovers` then reads the finished copy
// on its own: the app may start on it only when that finds nothing.
import { randomUUID } from 'node:crypto';
import { posix, win32 } from 'node:path';
import { leavesOf, stateType } from './state-types.mjs';

/** Nothing listens on port 1 (tcpmux); the script that starts the app checks it first. */
export const CLOSED_PORT = 1;
export const LOOPBACK = '127.0.0.1';
/** A folder of a server becomes `/unimux-scratch/r<n>`: that path is on no computer. */
export const REMOTE_ROOT = '/unimux-scratch';
/** What a value that is no data and could mean something outside becomes. */
const REMOVED = 'removed';
/** A command of a server: does nothing, in every shell. */
const NO_COMMAND = 'true';

const inCells = (field, rule) => ['tabs', 'archive'].map((list) => [`projects[].${list}[].cells[].${field}`, rule]);
const inGrids = (field, rule) => ['tabs', 'archive'].map((list) => [`projects[].${list}[].${field}`, rule]);

/**
 * [place, rule], the first that matches (`**` at the end: everything below). The rules:
 *   id            kept, always                         text       the user's own words: kept and not searched
 *   keep          kept; one that holds a path or a host becomes "removed"
 *   dir, file     an own folder or file of the scratch dirOrInside a folder, or one relative to the project (kept)
 *   inProject     a path relative to its project       remotePath a folder of a server
 *   documentKey   the id of a file tab                 image      a data: image (anything else goes)
 *   host, port, url, trustedHost                       this computer, the closed port
 *   program       an empty file of the scratch         command    does nothing        blank      ''
 *   { set }       always this value                    unset      the field goes
 */
export const RULES = [
  ['version', 'keep'],
  // The team's tasks and messages: words; nothing delivers them (no cell runs, and the team is paused).
  ['automation.paused', { set: true }],
  ...['tasks[].id', 'tasks[].projectId', 'tasks[].cellId', 'tasks[].fromCellId', 'tasks[].dependsOn[]', 'messages[].id', 'messages[].projectId',
    'messages[].toCellId', 'messages[].fromCellId', 'events[].id', 'events[].projectId', 'events[].cellId'].map((field) => [`automation.${field}`, 'id']),
  ...['tasks[].title', 'tasks[].prompt', 'tasks[].deliveryError', 'tasks[].blockedReason', 'tasks[].cancelReason', 'tasks[].result.summary', 'tasks[].result.tests[]',
    'messages[].text', 'messages[].deliveryError', 'events[].detail'].map((field) => [`automation.${field}`, 'text']),
  ['automation.tasks[].result.files[]', 'dirOrInside'],
  ...['tasks[].status', 'tasks[].delivery', 'tasks[].result.branch', 'tasks[].result.commit', 'messages[].delivery', 'events[].action'].map((field) => [`automation.${field}`, 'keep']),

  ['projects[].id', 'id'], ['projects[].activeTabId', 'id'], ['activeProjectId', 'id'],
  ['projects[].name', 'text'],
  ['projects[].path', 'dir'],
  ['projects[].color', 'keep'], ['projects[].icon.kind', 'keep'],
  ['projects[].icon.value', 'text'], ['projects[].icon.dataUrl', 'image'],
  ...inGrids('id', 'id'), ...inGrids('name', 'text'), ...inGrids('color', 'keep'), ...inGrids('layout.mode', 'keep'),
  ...['id', 'profileId', 'team', 'session.id', 'ssh.hostId', 'promptQueue.items[].id'].flatMap((field) => inCells(field, 'id')),
  ...['name', 'note', 'startupPrompt', 'promptQueue.items[].text'].flatMap((field) => inCells(field, 'text')),
  ...['color', 'role', 'model', 'pathMode', 'shell', 'agentRef', 'session.cli', 'session.confirmed', 'worktree.branch', 'worktree.adopted', 'muted', 'sshBarHidden',
    'promptQueue.items[].auto', 'promptQueue.items[].keep'].flatMap((field) => inCells(field, 'keep')),
  ...inCells('dir', 'dir'), ...inCells('worktree.path', 'dir'), ...inCells('ssh.cwd', 'remotePath'),
  // Only the user starts a cell with this mark, no launch does.
  ...inCells('heldBack', { set: true }),
  ...inCells('promptQueue.paused', { set: 'user' }),
  ...inCells('ssh.resume', 'unset'),
  ['projectFolders[].id', 'id'], ['projectFolders[].projectIds[]', 'id'], ['sidebarOrder[]', 'id'],
  ['projectFolders[].name', 'text'], ['projectFolders[].collapsed', 'keep'],

  ['profiles[].id', 'id'], ['profiles[].name', 'text'], ['profiles[].cli', 'keep'], ['profiles[].color', 'keep'],
  ['profiles[].args', 'blank'],
  ...['id', 'projectId', 'cells[].profileId', 'cells[].sshHostId'].map((field) => [`presets[].${field}`, 'id']),
  ...['name', 'cells[].name', 'cells[].prompt'].map((field) => [`presets[].${field}`, 'text']),
  ['presets[].cells[].dir', 'dirOrInside'],
  ...['layout.mode', 'cells[].color', 'cells[].role', 'cells[].model', 'cells[].worktree', 'cells[].muted'].map((field) => [`presets[].${field}`, 'keep']),

  ['snippets[].id', 'id'], ['snippets[].projectId', 'id'],
  ...['name', 'text', 'icon', 'values{}', 'tags[]'].map((field) => [`snippets[].${field}`, 'text']),
  ...['color', 'language', 'autoSend', 'pinned'].map((field) => [`snippets[].${field}`, 'keep']),
  ['notes[].id', 'id'], ['notes[].projectId', 'id'], ['notes[].name', 'text'], ['notes[].text', 'text'],
  ...['color', 'language', 'pinned'].map((field) => [`notes[].${field}`, 'keep']),

  ...['id', 'keyId', 'identityId'].map((field) => [`sshHosts[].${field}`, 'id']),
  ...['label', 'group', 'tags[]'].map((field) => [`sshHosts[].${field}`, 'text']),
  ['sshHosts[].address', 'host'], ['sshHosts[].port', 'port'],
  ['sshHosts[].startupCommand', 'command'], ['sshHosts[].sftpCommand', 'command'],
  ['sshHosts[].reconnectOnStart', 'unset'],
  ...['username', 'color', 'theme', 'sftpSudo'].map((field) => [`sshHosts[].${field}`, 'keep']),
  ['sshIdentities[].id', 'id'], ['sshIdentities[].keyId', 'id'], ['sshIdentities[].label', 'text'], ['sshIdentities[].username', 'keep'],
  ['sftp.localPath', 'dir'], ['sftp.remotePaths{}', 'remotePath'],
  ['workspaceOrder[]', 'documentKey'],

  ...['id', 'target.projectId', 'target.tabId', 'target.reopen.projectId', 'target.reopen.hostId', 'target.reopen.ref.connectionId', 'target.reopen.ref.uid'].map((field) => [`detachedWindows[].${field}`, 'id']),
  ['detachedWindows[].target.fileId', 'documentKey'],
  // Names in a database: what its tab asks the server for (there is none).
  ...['target.name', 'target.reopen.ref.database', 'target.reopen.ref.schema', 'target.reopen.ref.table', 'target.reopen.ref.name', 'target.reopen.ref.args'].map((field) => [`detachedWindows[].${field}`, 'text']),
  ...['target.reopen.relativePath', 'target.reopen.diff.path', 'target.reopen.diff.oldPath'].map((field) => [`detachedWindows[].${field}`, 'inProject']),
  ['detachedWindows[].target.reopen.diff.worktree', 'dir'],
  ['detachedWindows[].target.reopen.path', 'reopenPath'],
  ...['target.kind', 'target.reopen.kind', 'target.reopen.diff.source', 'target.reopen.diff.hash', 'target.reopen.ref.kind', 'target.reopen.ref.objectKind',
    'target.reopen.ref.view', 'maximized'].map((field) => [`detachedWindows[].${field}`, 'keep']),

  ['dbConnections[].id', 'id'], ['dbConnections[].ssh.hostId', 'id'],
  ...['name', 'group', 'database'].map((field) => [`dbConnections[].${field}`, 'text']),
  ['dbConnections[].host', 'host'], ['dbConnections[].ssh.dbHost', 'host'],
  ['dbConnections[].port', 'port'], ['dbConnections[].ssh.dbPort', 'port'],
  ['dbConnections[].caPath', 'file'], ['dbConnections[].path', 'file'],
  ...['kind', 'color', 'user', 'flavor', 'tls', 'readOnly'].map((field) => [`dbConnections[].${field}`, 'keep']),
  ['dbGroupColors{}', 'keep'],

  ['settings.lastProfileId', 'id'], ['settings.accountSwitch.target.*', 'id'], ['settings.accountSwitch.primary.*', 'id'],
  ...['done', 'attention', 'error'].map((event) => [`settings.alerts.events.${event}.sound.path`, 'file']),
  // A group of accounts would sign the real CLI in to another account when a cell starts: the copy knows the groups and uses none.
  ...inCells('accountGroup', 'unset'), ['settings.agentMode.agents{}.accountGroup', 'unset'], ['settings.accountSwitch.group.*', 'unset'], ['settings.accountSwitch.sessions', 'unset'],
  ['settings.accountSwitch.groups[].id', 'id'], ['settings.accountSwitch.groups[].accounts[]', 'id'], ['settings.accountSwitch.groups[].reserve', 'id'],
  ['settings.accountSwitch.groups[].name', 'text'], ['settings.accountSwitch.groups[].provider', 'keep'], ['settings.accountSwitch.groups[].rule', 'keep'],
  ['settings.accountSwitch.enabled', { set: false }], ['settings.accountSwitch.codex', { set: false }],
  ['settings.resumeAfterLoginChange', { set: false }],
  ['settings.sshRestoreSessions', { set: false }],
  ['settings.backgroundLoad', { set: 'visible' }],
  ['settings.updateMode', { set: 'manual' }],
  ['settings.dashboardScriptsPaused', { set: true }],
  ['settings.routinesEnabled', 'unset'],
  ['settings.webhookPort', 'port'],
  ['settings.trustedLinkHosts[]', 'trustedHost'],
  ...['alerts.enabled', 'alerts.notifyWhenFocused', 'alerts.quietHours.*', 'alerts.events.done.notify', 'alerts.events.attention.notify', 'alerts.events.error.notify',
    'alerts.events.done.sound.kind', 'alerts.events.done.sound.id', 'alerts.events.attention.sound.kind', 'alerts.events.attention.sound.id',
    'alerts.events.error.sound.kind', 'alerts.events.error.sound.id', 'alerts.notificationActions', 'copyOnSelect', 'alerts.flashWindow', 'alerts.taskbarBadge',
    'alerts.limits.enabled', 'alerts.limits.fiveHour.enabled', 'alerts.limits.sevenDay.enabled', 'alerts.limits.resets',
    'accountSwitch.fiveHour.enabled', 'accountSwitch.sevenDay.enabled', 'accountSwitch.returnHome', 'accountSwitch.mode', 'accountSwitch.strategy',
    'language', 'shell', 'copyOnSelect', 'showAiUsage', 'usageCollapsed', 'shortcuts{}', 'modeToggleKey', 'confirmCloseWorking', 'sshTheme', 'sshAutocomplete', 'sshPathComplete', 'sshStatusBar',
    'sshStatusBarItems.*', 'stripScope', 'sidePanels.*', 'delegation.mode', 'agentTools', 'agentToolsConfirm', 'agentSqlAskFunctions[]', 'appMode',
    'agentModeIntroDismissed', 'agentModeNoticeSeen', 'railPins.cli{}', 'railPins.agent{}', 'defaultModel', 'agentMode.defaultPermission', 'agentMode.permissionChosen', 'agentMode.turnSteps', 'agentMode.sendKey',
    'usagePlans{}.planId', 'usagePlans{}.currency', 'appearance.density', 'appearance.theme', 'appearance.startAnimation', 'appearance.movingFaces', 'agentMode.firstSteps',
    'voice.hearModel', 'voice.speaker', 'voice.mode', 'voice.speed', 'voice.pauseMs', 'voice.talkKey', 'voice.language', 'memberWorktrees', 'computerControl', 'computerUse', 'agentBrowser', 'browserSearch'].map((field) => [`settings.${field}`, 'keep']),
  ['settings.voice.microphone.id', 'id'], ['settings.voice.microphone.label', 'text'], ['settings.defaultProvider', 'id'], ['settings.agentMode.openThreads[]', 'id'],
  ['settings.agentMode.shownThreads[]', 'id'],
  ['settings.agentMode.listOrder[]', 'id'], ['settings.agentMode.listFolded[]', 'id'],
  ['settings.agentMode.agents{}.speaker', 'keep'], ['settings.agentMode.agents{}.isQuiet', 'keep'], ['settings.agentMode.agents{}.hidesResults', 'keep'],
  // The copy lets no agent go on by itself.
  ['settings.agentMode.agents{}.onLimit', 'unset'],
  ...['provider', 'model', 'effort', 'at', 'base.model', 'base.effort'].map((field) => [`settings.agentMode.lastChoice{}.${field}`, 'keep']),
  ...['enabled', 'updatesBy', 'defaultModel', 'defaultEffort', 'hiddenModels[]', 'env[].name'].map((field) => [`settings.providers{}.${field}`, 'keep']),
  ['settings.providers{}.binaryPath', 'program'], ['settings.providers{}.env[].value', 'blank'],
  ['settings.customProviders[].id', 'id'], ['settings.customProviders[].name', 'text'], ['settings.customProviders[].command', 'program'],
  ['settings.customProviders[].args[]', 'blank'], ['settings.customProviders[].env[].name', 'keep'], ['settings.customProviders[].env[].value', 'blank'],
  ['settings.customProviders[].mode', 'keep'], ['settings.customProviders[].loginCommand', 'program'],
  ['settings.endpoints[].id', 'id'], ['settings.endpoints[].name', 'text'], ['settings.endpoints[].baseUrl', 'url'],
  ...['api', 'model', 'runsIn', 'secretEnv[]'].map((field) => [`settings.endpoints[].${field}`, 'keep']),
  ['settings.mcpServers[].id', 'id'], ['settings.mcpServers[].scope.*[]', 'id'],
  ['settings.mcpServers[].enabled', { set: false }], ['settings.mcpServers[].command', 'program'], ['settings.mcpServers[].args[]', 'blank'],
  ['settings.mcpServers[].url', 'url'], ['settings.mcpServers[].env[].value', 'blank'],
  ...['name', 'transport', 'env[].name', 'secretEnv[]', 'headersFromEnv[].header', 'headersFromEnv[].env'].map((field) => [`settings.mcpServers[].${field}`, 'keep']),

  ...['sidebarCollapsed', 'snippetsOpen', 'notesOpen', 'libraryOpen'].map((field) => [field, 'keep']),
].map(([place, rule]) => ({ place, rule, matches: new RegExp(`^${place.replace(/[.[\]{}]/g, '\\$&').replace(/\*/g, '\\w+')}$`) }));

const ruleCache = new Map();
/** The rule of a place; a number needs one only when it is a port (undefined: kept). */
export function ruleOf(place) {
  if (!ruleCache.has(place)) ruleCache.set(place, RULES.find((r) => r.matches.test(place))?.rule);
  return ruleCache.get(place);
}

const TYPE = stateType();
/** The places of the state that a rule must cover: everything but plain numbers. */
export const placesToRule = () => leavesOf(TYPE).filter(([place, leaf]) => leaf !== 'number' || /port$/i.test(place)).map(([place]) => place);

/** Lists whose items are read field by field: a field there that the types do not know is not data anyone reads, so it goes. */
const NO_EXTRAS = /^(?:sshHosts|sshIdentities|dbConnections|settings\.(?:customProviders|endpoints|mcpServers))\[\]/;

// ── what a text holds ────────────────────────────────────────────────────────

const ABSOLUTE = /^(?:[a-z]:[\\/]|\\\\[^\\]|~[\\/]|\/(?=[^\s/])|\/$|file:)/i;
/** An absolute path at the start or after a space, a quote or a sign such as `=`. */
const PATH_INSIDE = /(?:^|[\s"'`=(:,;|<>[\]{}])(?:[a-z]:[\\/]|\\\\[^\\\s]|~[\\/]|\/[^\s/])/i;
export const isAbsolutePath = (text) => ABSOLUTE.test(text.trim());

/** `text` holds an absolute path that is not inside `root`. */
export function holdsForeignPath(text, root) {
  if (root && isInside(text, root)) return false;
  return isAbsolutePath(text) || PATH_INSIDE.test(text) || /file:\/\//i.test(text);
}

/** `path` is below `root`, without a way out. */
export function isInside(path, root) {
  const sep = root.includes('\\') ? '\\' : '/';
  return path.startsWith(root + sep) && !path.split(/[\\/]/).includes('..') && !/[\r\n"]/.test(path);
}

const isLoopback = (host) => /^(?:127(?:\.\d{1,3}){3}|localhost|\[?::1\]?)$/i.test(host);
const HOST_NAME = /(?:^|[\s"'=(,;@/])((?:[a-z0-9_-]+\.)+[a-z][a-z0-9-]*[a-z0-9])(?::\d+)?(?=$|[\s"'),;/?#])/gi;

/** `text` names a computer other than this one: an address, a host name with a dot, an IP number. */
export function holdsForeignHost(text) {
  for (const [, authority] of text.matchAll(/[a-z][a-z0-9+.-]*:\/\/([^\s/?#"']*)/gi)) {
    if (!isLoopback(authority.replace(/^.*@/, '').replace(/:\d*$/, ''))) return true;
  }
  for (const [ip] of text.matchAll(/(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?![\d.])/g)) if (!isLoopback(ip)) return true;
  if (/(?:^|[\s[@/])(?!::1\b)(?:[0-9a-f]{1,4}:){3,}[0-9a-f:]*|[0-9a-f]{1,4}::[0-9a-f]/i.test(text)) return true;
  for (const [, name] of text.matchAll(HOST_NAME)) if (!isLoopback(name)) return true;
  return false;
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// ── the scratch folder ───────────────────────────────────────────────────────

/** Gives every real path its own scratch one. `dirs` and `files` are what the caller has to create (empty). */
function scratchPaths(root, platform) {
  const path = platform === 'win32' ? win32 : posix;
  const placed = new Map();
  /** Folders of the projects: [real folder, scratch folder], the deepest first. */
  const projects = [];
  const dirs = [];
  const files = [];
  const keyOf = (real) => {
    const text = platform === 'win32' ? real.trim().replace(/^\\\\\?\\(?=[a-z]:)/i, '') : real.trim();
    const full = path.normalize(text).replace(/(?<=[^:\\/])[\\/]+$/, '');
    return platform === 'win32' ? full.toLowerCase() : full;
  };
  const add = (key, list, scratch) => { list.push(scratch); placed.set(key, scratch); return scratch; };
  const dir = (real) => placed.get(keyOf(real)) ?? add(keyOf(real), dirs, path.join(root, 'dirs', `d${dirs.length + 1}`));
  const file = (real) => {
    const key = keyOf(real);
    const owner = projects.find(([folder]) => key.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep));
    return placed.get(key) ?? add(key, files, path.join(owner ? owner[1] : path.join(root, 'files'), `f${files.length + 1}`));
  };
  return {
    dirs, files, dir, file,
    project(real) {
      projects.push([keyOf(real), dir(real)]);
      projects.sort(([a], [b]) => b.length - a.length);
    },
    /** A path relative to the project folder `project`: a file of its scratch folder, relative again. */
    inProject(project, relative) {
      const folder = dir(project);
      const known = file(isAbsolutePath(relative) ? relative : path.join(project, relative));
      return isInside(known, folder) ? path.relative(folder, known) : path.basename(add(`${keyOf(project)}\0${relative}`, files, path.join(folder, `f${files.length + 1}`)));
    },
  };
}

// ── the rewrite ──────────────────────────────────────────────────────────────

/** Walks `value` next to its type. `leaf(value, place, parents)`; `unknown(value, place)`: a value the types do not have. */
function walkState(value, { leaf, unknown, object = (fields) => fields }) {
  const walk = (v, type, place, parents) => {
    if (v === null || v === undefined) return v;
    if (Array.isArray(v)) return type.items ? v.map((item) => walk(item, type.items, `${place}[]`, parents)) : unknown(v, place);
    if (isRecord(v)) {
      if (!type.fields && !type.values) return unknown(v, place);
      const out = {};
      for (const [key, field] of Object.entries(v)) {
        const known = Object.hasOwn(type.fields ?? {}, key) ? type.fields[key] : null;
        const at = known ? (place ? `${place}.${key}` : key) : `${place}{}`;
        const next = known || type.values ? walk(field, known ?? type.values, at, [...parents, v]) : unknown(field, place);
        if (next !== undefined) out[key] = next;
      }
      return object(out, type, place);
    }
    return type.leaf ? leaf(v, place, parents) : unknown(v, place);
  };
  return walk(value, TYPE, '', []);
}

/** The fields of an object that always get the same value, also when the file does not have them: [name, value]. */
const fixedFields = (type, place) => Object.keys(type.fields ?? {}).flatMap((key) => {
  const rule = ruleOf(place ? `${place}.${key}` : key);
  return isRecord(rule) ? [[key, rule.set]] : [];
});

/**
 * The state rewritten for a run in `root` (an empty scratch folder of the caller). `counts` holds numbers only. `dirs` and
 * `files`: what the caller creates, empty. The state passed in is not changed.
 */
export function rewriteState(state, { root, platform = process.platform }) {
  const paths = scratchPaths(root, platform);
  const counts = { folders: 0, files: 0, serverFolders: 0, hosts: 0, ports: 0, addresses: 0, commands: 0, autoStarts: 0, removed: 0 };
  const remote = new Map();
  let trusted = 0;
  const count = (key, value) => { counts[key]++; return value; };
  const projectPath = new Map();
  for (const project of Array.isArray(state?.projects) ? state.projects : []) {
    if (typeof project?.path === 'string' && project.path.trim()) { projectPath.set(project.id, project.path); paths.project(project.path); }
  }

  const risky = (text) => holdsForeignPath(text) || holdsForeignHost(text);
  const keep = (text) => (typeof text === 'string' && risky(text) ? count('removed', REMOVED) : text);
  const server = (path) => {
    if (!remote.has(path)) remote.set(path, `${REMOTE_ROOT}/r${remote.size + 1}`);
    return remote.get(path);
  };
  const inProject = (id, relative) => (projectPath.has(id) ? paths.inProject(projectPath.get(id), relative) : `f-${randomUUID()}`);

  /** The id of a file tab (`file:<id>`, or the id itself): the same places as in the rules, by the shape of the id. */
  const documentKey = (text) => {
    const prefix = /^(?:file|grid):/.exec(text)?.[0] ?? '';
    if (prefix === 'grid:' || text === 'settings') return text;
    let id = null;
    try { id = JSON.parse(text.slice(prefix.length)); } catch { /* no list */ }
    if (!Array.isArray(id)) return prefix + keep(text.slice(prefix.length));
    const [first, second, third] = id;
    const rest = (from) => id.slice(from).map((part) => (typeof part === 'string' && holdsForeignPath(part) ? count('removed', REMOVED) : part));
    let next = [first, ...rest(1)];
    if (first === 'local' && id.length === 2) next = [first, count('files', paths.file(String(second)))];
    else if (first === 'sftp' && id.length === 3) next = [first, second, count('serverFolders', server(String(third)))];
    else if (second === 'diff' && id.length === 7) {
      const [, , source, hash, worktree, ...sides] = id;
      next = [first, second, source, hash, worktree && count('folders', paths.dir(String(worktree))), ...sides.map((side) => side && count('files', inProject(first, String(side))))];
    } else if (id.length === 2 && projectPath.has(first)) next = [first, count('files', inProject(first, String(second)))];
    return prefix + JSON.stringify(next);
  };

  const rules = {
    id: (v) => v,
    text: (v) => v,
    keep,
    dir: (v) => (v.trim() ? count('folders', paths.dir(v)) : v),
    file: (v) => (v.trim() ? count('files', paths.file(v)) : v),
    dirOrInside: (v) => (isAbsolutePath(v) ? count('folders', paths.dir(v)) : keep(v)),
    inProject: (v, parents) => count('files', inProject(parents.findLast((p) => typeof p.projectId === 'string')?.projectId, v)),
    remotePath: (v) => count('serverFolders', server(v)),
    // `path` of a detached tab: a file of this computer, one of a server, or the tooltip of a database tab.
    reopenPath: (v, parents) => {
      const { kind } = parents.at(-1);
      if (kind === 'local') return rules.file(v);
      return kind === 'remote' ? rules.remotePath(v) : count('removed', REMOVED);
    },
    documentKey,
    image: (v) => (/^data:image\/[\w.+-]+[;,]/.test(v) ? v : count('removed', '')),
    host: (v) => (v ? count('hosts', LOOPBACK) : v),
    port: (v) => (v ? count('ports', CLOSED_PORT) : v),
    url: () => count('addresses', `http://${LOOPBACK}:${CLOSED_PORT}/`),
    trustedHost: () => count('addresses', `${LOOPBACK}:${++trusted}`),
    program: (v) => (v.trim() ? count('commands', paths.file(`${v}\0program`)) : v),
    command: (v) => (v.trim() ? count('commands', NO_COMMAND) : v),
    blank: (v) => (v ? count('commands', '') : v),
    unset: (v) => { if (v) counts.autoStarts++; return undefined; },
  };
  const NUMBER_RULES = new Set(['port', 'unset']);

  /** A value the types do not know: its words stay, its paths and hosts go. */
  const neutral = (v) => {
    if (typeof v === 'string') return keep(v);
    if (Array.isArray(v)) return v.map(neutral);
    if (!isRecord(v)) return v;
    return Object.fromEntries(Object.entries(v).map(([key, item]) => [risky(key) ? count('removed', `${REMOVED}-${counts.removed}`) : key, neutral(item)]));
  };

  const next = walkState(state, {
    leaf: (v, place, parents) => {
      const rule = ruleOf(place);
      if (rule === undefined || isRecord(rule)) return neutral(v);
      return typeof v === 'string' || NUMBER_RULES.has(rule) ? rules[rule](v, parents) : v;
    },
    unknown: (v, place) => {
      if (!NO_EXTRAS.test(place)) return neutral(v);
      counts.removed++;
      return undefined;
    },
    object: (fields, type, place) => {
      for (const [key, value] of fixedFields(type, place)) {
        if (fields[key] !== value) counts.autoStarts++;
        fields[key] = value;
      }
      return fields;
    },
  });
  return { state: next, dirs: paths.dirs, files: paths.files, counts };
}

// ── the check before the start ───────────────────────────────────────────────

/**
 * What in a rewritten state could still act on something real: the places (names of the state's own fields, never a value).
 * Empty = the app may start on it.
 */
export function leftovers(state, { root }) {
  const out = new Set();
  const inRoot = (v) => isInside(v, root);
  const relative = (v) => !isAbsolutePath(v) && !v.split(/[\\/]/).includes('..') && !holdsForeignPath(v, root);
  const onServer = (v) => new RegExp(`^${REMOTE_ROOT}/r\\d+$`).test(v);
  const plain = (v) => !holdsForeignPath(v, root) && !holdsForeignHost(v);
  const fine = {
    text: () => true,
    id: (v) => !holdsForeignPath(v, root) && !/:\/\//.test(v),
    keep: plain,
    dir: (v) => v.trim() === '' || inRoot(v),
    file: (v) => v.trim() === '' || inRoot(v),
    program: (v) => v.trim() === '' || inRoot(v),
    dirOrInside: (v) => inRoot(v) || relative(v),
    inProject: relative,
    remotePath: onServer,
    reopenPath: (v) => v === REMOVED || inRoot(v) || onServer(v),
    documentKey: (v) => {
      let parts = [v.replace(/^file:/, '')];
      try { parts = [JSON.parse(parts[0])].flat(); } catch { /* a plain id */ }
      return parts.every((part) => typeof part !== 'string' || inRoot(part) || onServer(part) || !holdsForeignPath(part, root));
    },
    image: (v) => v === '' || v.startsWith('data:image/'),
    host: (v) => v === '' || v === LOOPBACK,
    port: (v) => v === 0 || v === CLOSED_PORT,
    url: (v) => v === `http://${LOOPBACK}:${CLOSED_PORT}/`,
    trustedHost: (v) => new RegExp(`^${LOOPBACK.replaceAll('.', '\\.')}:\\d+$`).test(v),
    command: (v) => v.trim() === '' || v === NO_COMMAND,
    blank: (v) => v === '',
    unset: () => false,
  };
  const searched = (v) => (typeof v === 'string' ? plain(v) : isRecord(v) || Array.isArray(v) ? Object.entries(v).every(([key, item]) => plain(key) && searched(item)) : true);
  walkState(state, {
    leaf: (v, place) => {
      const rule = ruleOf(place);
      const ok = isRecord(rule) ? v === rule.set : typeof v === 'string' || rule === 'port' || rule === 'unset' ? (rule ? fine[rule](v) : plain(String(v))) : true;
      if (!ok) out.add(place);
      return v;
    },
    unknown: (v, place) => {
      if (NO_EXTRAS.test(place) || !searched(v)) out.add(`${place || 'state'} (a field the types do not know)`);
      return v;
    },
    object: (fields, type, place) => {
      for (const [key, value] of fixedFields(type, place)) if (fields[key] !== value) out.add(place ? `${place}.${key}` : key);
      return fields;
    },
  });
  return [...out];
}
