// 1.2.8 MCP app tools, group `ssh`, the main window's part (Task 6): hosts and identities through src/shared/ssh.ts
// (validateHostDraft: the same field problems the host form shows) and sshIdentity.ts, and `open` (an SSH cell in a grid,
// shown). Results never carry vault data, only `hasPassword`. Keys, known hosts, test and installKey run in the core.
import { hostToDraft, keepableCwd, SSH_LIMITS, validateHostDraft, type HostDraftField, type SshHost, type SshHostDraft, type SshVaultInfo } from '../../../shared/ssh';
import {
  hostLogin, hostsUsingIdentity, IDENTITY_LIMIT, identityToDraft, removeSshIdentity, upsertSshIdentity, validateIdentityDraft, type SshIdentity,
} from '../../../shared/sshIdentity';
import { addCell, addSshHost, ensureShellProfile, findCell, removeSshHost, uid, updateCell, updateSshHost } from '../../../shared/state';
import type { AppState, Project, Tab } from '../../../shared/types';
import { focusCell } from '../actions';
import { connectCell, connectOnMount, openSshTab } from '../ssh';
import { getS, update } from '../store';
import type { GroupHandlers, McpAppContext } from './types';

type Args = Record<string, unknown>;

const HOST_NOT_FOUND = 'SSH host not found. List the hosts with {"action":"hosts"}.';
const IDENTITY_NOT_FOUND = 'SSH identity not found. List them with {"action":"identities"}.';
const KEY_NOT_FOUND = 'SSH key not found. List the keys with {"action":"keys"}.';
const MAX_CELLS = 20;

/**
 * The host form's field problems (Polish keys of shared/ssh.ts) in plain English for the agent: the renderer holds only the
 * user's language, and MCP answers are English. A key missing here falls back to a generic text, never to Polish.
 */
const FIELD_PROBLEMS: Readonly<Record<string, string>> = {
  'Podaj adres hosta': 'enter the host address',
  'Nieprawidłowy adres hosta': 'invalid host address (a host name or an IP address, without user@ or a port)',
  'Port wpisz w polu Port': 'put the port in the Port field (port), not in the address',
  'Nieprawidłowy port': 'the port must be 1-65535',
  'Podaj nazwę użytkownika': 'enter a user name without spaces (or pass identityId)',
  'Polecenie startowe jest za długie': `the startup command is too long (at most ${SSH_LIMITS.startup} characters)`,
  'Polecenie zawiera znaki sterujące': 'the command contains control characters',
  'Polecenie jest za długie': 'the command is too long',
};
const FIELD_NAMES: Readonly<Record<HostDraftField, string>> = {
  address: 'address', port: 'port', username: 'username', startupCommand: 'startupCommand', sftpCommand: 'sftpCommand',
};

function draftError(what: string, errors: Partial<Record<string, string>>): Error {
  const parts = Object.entries(errors).filter(([, key]) => key)
    .map(([field, key]) => `${FIELD_NAMES[field as HostDraftField] ?? field}: ${FIELD_PROBLEMS[key!] ?? 'invalid value'}`);
  return new Error(`${what} was not saved. ${parts.join('; ')}.`);
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** The vault as main has it now (key IDs and which logins have a saved password; never a secret itself). */
const vaultInfo = (): Promise<SshVaultInfo> => window.mc.ssh.vaultInfo();

function hostOf(s: AppState, hostId: unknown): SshHost {
  const host = s.sshHosts.find((h) => h.id === hostId);
  if (!host) throw new Error(HOST_NOT_FOUND);
  return host;
}

/** The user was asked about the hosts as they were then: the core sends them along (mcp_app/guard.rs makes the same list). */
function checkAgreed(agreed: unknown, hosts: readonly SshHost[]): void {
  const now = hosts.map((h) => [h.id, h.address, h.port, h.identityId, h.startupCommand].map((value) => value ?? null));
  if (agreed !== undefined && JSON.stringify(agreed) !== JSON.stringify(now)) {
    throw new Error('The host changed while the user was asked, so nothing was saved. Call it again: the user is then asked about it as it is now.');
  }
}

/** A host as the agent sees it: its fields and whether its login (its own or its identity's) has a saved password. */
function hostView(h: SshHost, s: AppState, vault: SshVaultInfo, full = false) {
  const login = hostLogin(h, s.sshIdentities ?? []);
  const saved = login.secret.kind === 'identity' ? vault.savedIdentityPasswords ?? [] : vault.savedPasswords;
  return {
    hostId: h.id, label: h.label, address: h.address, port: h.port, username: login.username,
    ...(h.group ? { group: h.group } : {}), ...(h.tags?.length ? { tags: h.tags } : {}),
    ...(h.keyId ? { keyId: h.keyId } : {}), ...(h.identityId ? { identityId: h.identityId } : {}),
    ...(full && h.startupCommand ? { startupCommand: h.startupCommand } : {}),
    ...(h.color ? { color: h.color } : {}), ...(h.reconnectOnStart ? { reconnectOnStart: true } : {}),
    hasPassword: saved.includes(login.secret.id),
  };
}

function identityView(i: SshIdentity, s: AppState, vault: SshVaultInfo) {
  return {
    identityId: i.id, name: i.label, username: i.username, ...(i.keyId ? { keyId: i.keyId } : {}),
    hasPassword: (vault.savedIdentityPasswords ?? []).includes(i.id), hosts: hostsUsingIdentity(s.sshHosts, i.id).length,
  };
}

/** A key or identity named by an argument must exist ("" clears the reference and needs nothing). */
function checkRefs(a: Args, s: AppState, vault: SshVaultInfo): void {
  const keyId = str(a.keyId);
  if (keyId && !vault.keys.some((k) => k.id === keyId)) throw new Error(KEY_NOT_FOUND);
  const identityId = str(a.identityId);
  if (identityId && !(s.sshIdentities ?? []).some((i) => i.id === identityId)) throw new Error(IDENTITY_NOT_FOUND);
}

/** The host form's draft with the fields the agent passed ("" clears keyId, identityId and color). */
function withArgs(d: SshHostDraft, a: Args): SshHostDraft {
  const next: SshHostDraft = { ...d };
  for (const k of ['label', 'address', 'username', 'group', 'startupCommand'] as const) {
    const v = str(a[k]);
    if (v !== undefined) next[k] = v;
  }
  if (typeof a.port === 'number') next.port = String(a.port);
  if (Array.isArray(a.tags)) next.tags = a.tags.filter((t): t is string => typeof t === 'string');
  for (const k of ['keyId', 'identityId', 'color'] as const) if (a[k] !== undefined) next[k] = str(a[k]) || undefined;
  if (typeof a.reconnectOnStart === 'boolean') next.reconnectOnStart = a.reconnectOnStart;
  return next;
}

/** The host form's save: a picked identity decides the user name the host mirrors; the rest is validateHostDraft. */
function validated(draft: SshHostDraft, s: AppState) {
  const identity = draft.identityId ? (s.sshIdentities ?? []).find((i) => i.id === draft.identityId) : undefined;
  const r = validateHostDraft(identity ? { ...draft, username: identity.username } : { ...draft, identityId: undefined });
  if (!r.ok) throw draftError('The host', r.errors);
  return r.value;
}

/** The grid of an ID in any project. */
function gridOf(s: AppState, gridId: string): { project: Project; tab: Tab } {
  for (const project of s.projects) {
    const tab = project.tabs.find((t) => t.id === gridId);
    if (tab) return { project, tab };
  }
  throw new Error('Grid not found. List the grids with grids {"action":"list"}.');
}

/** A folder on the server to start in: absolute, one line (keepableCwd of shared/ssh.ts, the folder a restore goes back to). */
function cwdOf(a: Args): string | undefined {
  const cwd = str(a.cwd);
  if (cwd === undefined || cwd === '') return undefined;
  if (!keepableCwd(cwd)) throw new Error('cwd must be an absolute folder on the server, like /var/www (at most 1024 characters, no backslashes).');
  return cwd;
}

/** An SSH cell to the host: in the given grid (a new cell, like "Add to grid"), else a new grid in the caller's project. */
async function open(a: Args, ctx: McpAppContext) {
  const host = hostOf(getS(), a.hostId);
  const cwd = cwdOf(a);
  const ssh = { hostId: host.id, ...(cwd ? { cwd } : {}) };
  let cellId: string | undefined;
  let created: 'cell' | 'grid';
  const gridId = str(a.gridId);
  if (gridId) {
    const { project, tab } = gridOf(getS(), gridId);
    if (tab.cells.length >= MAX_CELLS) throw new Error(`The grid already has ${MAX_CELLS} cells, the most a grid holds.`);
    const before = new Set(tab.cells.map((c) => c.id));
    update((s) => { const r = ensureShellProfile(s); return addCell(r.s, project.id, tab.id, r.profileId, { ssh }); });
    cellId = getS().projects.find((p) => p.id === project.id)?.tabs.find((t) => t.id === tab.id)?.cells.find((c) => !before.has(c.id))?.id;
    if (!cellId) throw new Error('The grid has no room for another cell.');
    created = 'cell';
    if (!cwd) connectOnMount.add(cellId);
    focusCell(cellId);
  } else {
    const project = getS().projects.find((p) => p.id === ctx.projectId);
    if (!project) throw new Error('Your cell has no project here: pass gridId.');
    const before = new Set(project.tabs.map((t) => t.id));
    // "Open in a new grid" of the SSH tool: openTab marks the cell to connect when it mounts and shows the grid.
    await openSshTab(project.id, [host.id], host.label);
    cellId = getS().projects.find((p) => p.id === project.id)?.tabs.find((t) => !before.has(t.id))?.cells[0]?.id;
    if (!cellId) throw new Error('unimux could not open the grid.');
    created = 'grid';
    if (cwd) update((s) => updateCell(s, cellId!, { ssh }));
  }
  if (cwd) {
    // The folder is the cell's `ssh.cwd`: the connect types the cd once the shell is up (the session restore's path).
    connectOnMount.delete(cellId);
    void connectCell(cellId, { restoreCwd: true });
  }
  const found = findCell(getS(), cellId);
  return { cellId, gridId: found?.tab.id, projectId: found?.project.id, created, host: host.label };
}

export const sshActions: GroupHandlers = {
  hosts: async () => {
    const s = getS();
    const vault = await vaultInfo();
    return { hosts: s.sshHosts.map((h) => hostView(h, s, vault)) };
  },

  getHost: async (a) => {
    const s = getS();
    const host = hostOf(s, a.hostId);
    return { host: hostView(host, s, await vaultInfo(), true) };
  },

  addHost: async (a) => {
    const vault = await vaultInfo();
    const s = getS();
    checkRefs(a, s, vault);
    const value = validated(withArgs(hostToDraft(undefined), a), s);
    if (s.sshHosts.length >= SSH_LIMITS.hosts) throw new Error(`There are already ${SSH_LIMITS.hosts} SSH hosts, the most unimux keeps.`);
    const now = Date.now();
    const host: SshHost = { id: uid(), ...value, createdAt: now, updatedAt: now };
    update((st) => addSshHost(st, host));
    return { hostId: host.id, host: hostView(host, getS(), vault) };
  },

  updateHost: async (a) => {
    const vault = await vaultInfo();
    const s = getS();
    const host = hostOf(s, a.hostId);
    checkAgreed(a.agreedHosts, [host]);
    checkRefs(a, s, vault);
    const value = validated(withArgs(hostToDraft(host), a), s);
    // The form's "Zapisz": every optional field is replaced by what the draft holds (absent = removed).
    update((st) => updateSshHost(st, host.id, {
      group: undefined, tags: undefined, keyId: undefined, identityId: undefined, startupCommand: undefined, color: undefined,
      reconnectOnStart: undefined, sftpSudo: undefined, sftpCommand: undefined, theme: undefined, ...value,
    }, Date.now()));
    const saved = hostOf(getS(), host.id);
    // An identity replaces the host's own key: a keyId passed for such a host is not what it signs in with.
    const note = str(a.keyId) && saved.identityId ? 'The host signs in with its identity, so its own keyId is not used; set the key on the identity instead.' : undefined;
    return { host: hostView(saved, getS(), vault, true), ...(note ? { note } : {}) };
  },

  // Asked by unimux before it runs (the registry's confirmation), so not asked again here.
  removeHost: async (a) => {
    const s = getS();
    const host = hostOf(s, a.hostId);
    const cells = s.projects.flatMap((p) => p.tabs.flatMap((t) => t.cells)).filter((c) => c.ssh?.hostId === host.id).length;
    update((st) => removeSshHost(st, host.id));
    return { removed: true, hostId: host.id, label: host.label, ...(cells ? { sshCellsLeft: cells } : {}) };
  },

  identities: async () => {
    const s = getS();
    const vault = await vaultInfo();
    return { identities: (s.sshIdentities ?? []).map((i) => identityView(i, s, vault)) };
  },

  addIdentity: async (a) => {
    const vault = await vaultInfo();
    const s = getS();
    checkRefs(a, s, vault);
    const r = validateIdentityDraft({ label: str(a.name) ?? '', username: str(a.username) ?? '', keyId: str(a.keyId) || undefined });
    if (!r.ok) throw draftError('The identity', r.errors);
    if ((s.sshIdentities ?? []).length >= IDENTITY_LIMIT) throw new Error(`There are already ${IDENTITY_LIMIT} SSH identities, the most unimux keeps.`);
    const now = Date.now();
    const identity: SshIdentity = { id: uid(), ...r.value, createdAt: now, updatedAt: now };
    update((st) => upsertSshIdentity(st, identity));
    return { identityId: identity.id, identity: identityView(identity, getS(), vault) };
  },

  updateIdentity: async (a) => {
    const vault = await vaultInfo();
    const s = getS();
    const identity = (s.sshIdentities ?? []).find((i) => i.id === a.identityId);
    if (!identity) throw new Error(IDENTITY_NOT_FOUND);
    checkRefs({ keyId: a.keyId }, s, vault);
    const draft = identityToDraft(identity);
    const r = validateIdentityDraft({
      label: str(a.name) ?? draft.label, username: str(a.username) ?? draft.username,
      keyId: a.keyId === undefined ? draft.keyId : str(a.keyId) || undefined,
    });
    if (!r.ok) throw draftError('The identity', r.errors);
    // upsertSshIdentity also gives the hosts that use it the new user name (they mirror it).
    const next: SshIdentity = { id: identity.id, ...r.value, createdAt: identity.createdAt, updatedAt: Date.now() };
    update((st) => upsertSshIdentity(st, next));
    return { identity: identityView(next, getS(), vault) };
  },

  // Asked by unimux before it runs; the hosts that used it keep its user name (and its key when they have none).
  removeIdentity: async (a) => {
    const s = getS();
    const identity = (s.sshIdentities ?? []).find((i) => i.id === a.identityId);
    if (!identity) throw new Error(IDENTITY_NOT_FOUND);
    checkAgreed(a.agreedHosts, hostsUsingIdentity(s.sshHosts, identity.id));
    const hosts = hostsUsingIdentity(s.sshHosts, identity.id).map((h) => ({ hostId: h.id, label: h.label }));
    update((st) => removeSshIdentity(st, identity.id));
    return { removed: true, identityId: identity.id, name: identity.label, hostsDetached: hosts };
  },

  open,
};
