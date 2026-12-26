// 1.2.8 MCP app tools, group `ssh`, the main window's part (src/renderer/src/mcpApp/ssh.ts): hosts and identities change the
// state exactly like the SSH view's forms (validateHostDraft, upsertSshIdentity, removeSshIdentity), results carry no vault
// data but `hasPassword`, and `open` adds an SSH cell to a grid (or a new grid of the caller's project) and shows it.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { hostToDraft, validateHostDraft } from '../src/shared/ssh';

// The terminals need a DOM; the SSH cell paths only ask them for sizes and focus here.
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }),
}));

type Handler = (args: Record<string, unknown>, ctx: { cellId: string; projectId: string | null }) => Promise<any>;

const KEY = '00000000-0000-4000-8000-0000000000c1';
const H1 = '00000000-0000-4000-8000-0000000000a1';
const H2 = '00000000-0000-4000-8000-0000000000a2';
const I1 = '00000000-0000-4000-8000-0000000000b1';
const CTX = { cellId: 'agent', projectId: 'p1' };

let actions: Record<string, Handler>;
let store: any;
let sshMod: any;
const connects: Array<Record<string, unknown>> = [];
const vault = {
  storage: 'dpapi', readOnly: false, lockedPasswords: [], lockedIdentityPasswords: [],
  keys: [{ id: KEY, label: 'deploy', type: 'ssh-ed25519', bits: 256, fingerprint: 'SHA256:x', publicKey: 'ssh-ed25519 AAAA deploy', comment: '', encrypted: false, passphraseSaved: false, source: 'generated', ephemeral: false, locked: false, createdAt: 1 }],
  savedPasswords: [H1], savedIdentityPasswords: [I1],
};

beforeAll(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal('navigator', { languages: ['en-US'], language: 'en-US' });
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 0));
  vi.stubGlobal('window', {
    mc: {
      platform: 'linux',
      applyStateEdit: (edit: { id: string }) => Promise.resolve({ revision: 0, editId: edit.id }),
      loadSnapshot: () => new Promise(() => undefined),
      on: () => () => undefined,
      ssh: {
        vaultInfo: async () => vault,
        connect: async (req: Record<string, unknown>) => { connects.push(req); return { ok: true }; },
      },
      detach: { focus: () => undefined },
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    setTimeout, clearTimeout,
  });
  // The renderer is not part of the node tsconfig: loaded through variables, so tsc does not follow the imports.
  const storePath = '../src/renderer/src/store';
  const sshPath = '../src/renderer/src/ssh';
  const appPath = '../src/renderer/src/mcpApp/ssh';
  store = await import(/* @vite-ignore */ storePath);
  sshMod = await import(/* @vite-ignore */ sshPath);
  actions = (await import(/* @vite-ignore */ appPath)).sshActions;
});

const host = (id: string, label: string, extra: Record<string, unknown> = {}) =>
  ({ id, label, address: '10.0.0.5', port: 22, username: 'root', createdAt: 1, updatedAt: 1, ...extra });

beforeEach(() => {
  connects.length = 0;
  const s = store.getS();
  const project = {
    id: 'p1', name: 'Shop', path: '/shop', activeTabId: 't1', archive: [],
    tabs: [{ id: 't1', name: 'Main', layout: { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] }, cells: [{ id: 'agent', profileId: 'claude', name: 'Dev' }] }],
  };
  store.useStore.setState({ s: {
    ...s, projects: [project], activeProjectId: 'p1',
    sshHosts: [host(H1, 'web', { keyId: KEY }), host(H2, 'db', { identityId: I1, username: 'ops' })],
    sshIdentities: [{ id: I1, label: 'Ops', username: 'ops', createdAt: 1, updatedAt: 1 }],
  } });
});

const run = (action: string, args: Record<string, unknown> = {}) => actions[action]({ action, ...args }, CTX);
const stored = (id: string) => store.getS().sshHosts.find((h: { id: string }) => h.id === id);

describe('mcp ssh hosts', () => {
  it('add_host_matches_ui_validation: the host form problems come back in English, nothing is stored', async () => {
    const before = store.getS().sshHosts;
    const draft = { ...hostToDraft(undefined), label: 'web2', address: 'host:22', username: 'root' };
    // The form refuses it the same way.
    const ui = validateHostDraft(draft);
    expect(ui.ok ? null : ui.errors.address).toBe('Port wpisz w polu Port');
    await expect(run('addHost', { label: 'web2', address: 'host:22', username: 'root' })).rejects.toThrow(/Port field/);
    await expect(run('addHost', { label: 'web2', address: 'a b', port: 70000 })).rejects.toThrow(/address: invalid host address.*port: the port must be 1-65535.*username/);
    expect(store.getS().sshHosts).toBe(before);
  });

  it('adds a host exactly as the host form stores it', async () => {
    const r = await run('addHost', { label: ' api ', address: 'API.example.com', port: 2222, username: 'deploy', keyId: KEY, tags: ['Prod', 'prod'], color: '#112233' });
    const ui = validateHostDraft({ ...hostToDraft(undefined), label: ' api ', address: 'API.example.com', port: '2222', username: 'deploy', keyId: KEY, tags: ['Prod', 'prod'], color: '#112233' });
    if (!ui.ok) throw new Error('the form refused it');
    const { id, createdAt, updatedAt, ...saved } = stored(r.hostId);
    expect(saved).toEqual(ui.value);
    expect(createdAt).toBe(updatedAt);
    expect(r.host).toMatchObject({ hostId: id, label: 'api', address: 'api.example.com', port: 2222, keyId: KEY, hasPassword: false });
    // A key or identity it names must exist.
    await expect(run('addHost', { label: 'x', address: 'x', username: 'u', keyId: 'nope' })).rejects.toThrow(/SSH key not found/);
    await expect(run('addHost', { label: 'x', address: 'x', identityId: 'nope' })).rejects.toThrow(/SSH identity not found/);
  });

  it('an identity replaces the user name; a stray secret field never reaches the state', async () => {
    // (the MCP server refuses such fields before anything runs: unimux-mcp apptools rejects_secret_fields)
    const r = await run('addHost', { label: 'x', address: 'x.example', identityId: I1, password: 'hunter2' });
    expect(stored(r.hostId)).toMatchObject({ identityId: I1, username: 'ops' });
    expect(JSON.stringify(store.getS())).not.toContain('hunter2');
    expect(r.host.hasPassword).toBe(true);
  });

  it('lists hosts with hasPassword only, never vault data', async () => {
    const r = await run('hosts');
    expect(r.hosts.map((h: { hostId: string; hasPassword: boolean }) => [h.hostId, h.hasPassword])).toEqual([[H1, true], [H2, true]]);
    const text = JSON.stringify(r);
    expect(text).not.toContain('publicKey');
    expect(text).not.toContain('savedPasswords');
    expect((await run('getHost', { hostId: H2 })).host).toMatchObject({ label: 'db', username: 'ops', identityId: I1 });
    await expect(run('getHost', { hostId: 'nope' })).rejects.toThrow(/SSH host not found/);
  });

  it('updates like the form: a field passed changes, "" clears, the rest stays', async () => {
    store.update((s: any) => ({ ...s, sshHosts: s.sshHosts.map((h: any) => (h.id === H1 ? { ...h, sftpSudo: true, group: 'prod' } : h)) }));
    const r = await run('updateHost', { hostId: H1, port: 2200, keyId: '', group: '' });
    expect(stored(H1)).toMatchObject({ port: 2200, sftpSudo: true, address: '10.0.0.5' });
    expect(stored(H1).keyId).toBeUndefined();
    expect(stored(H1).group).toBeUndefined();
    expect(r.host.port).toBe(2200);
    await expect(run('updateHost', { hostId: H1, port: 0 })).rejects.toThrow(/port must be 1-65535/);
    // A key on a host that signs in with an identity is not what it uses.
    expect((await run('updateHost', { hostId: H2, keyId: KEY })).note).toMatch(/identity/);
  });

  it('changes a host only as the user was asked about it', async () => {
    const host = stored(H1);
    const asked = (address: string) => [[H1, address, host.port, host.identityId ?? null, host.startupCommand ?? null]];
    await expect(run('updateHost', { hostId: H1, label: 'x', agreedHosts: asked('old.example') })).rejects.toThrow(/changed while the user was asked/);
    expect(stored(H1)).toEqual(host);
    await run('updateHost', { hostId: H1, label: 'x', agreedHosts: asked(host.address) });
    expect(stored(H1).label).toBe('x');
    expect(stored(H1)).not.toHaveProperty('agreedHosts');
    await expect(run('removeIdentity', { identityId: I1, agreedHosts: [] })).rejects.toThrow(/changed while the user was asked/);
  });

  it('removes a host (the user already allowed it) and says how many SSH cells pointed to it', async () => {
    store.update((s: any) => ({ ...s, projects: s.projects.map((p: any) => ({ ...p, tabs: p.tabs.map((t: any) => ({ ...t, cells: [...t.cells, { id: 'sshc', profileId: 'shell', ssh: { hostId: H1 } }] })) })) }));
    const r = await run('removeHost', { hostId: H1 });
    expect(r).toEqual({ removed: true, hostId: H1, label: 'web', sshCellsLeft: 1 });
    expect(stored(H1)).toBeUndefined();
  });
});

describe('mcp ssh identities', () => {
  it('adds, updates (hosts mirror the user name) and removes (hosts detached) like the identity form', async () => {
    const added = await run('addIdentity', { name: 'Deploy', username: 'deploy', keyId: KEY });
    expect(added.identity).toMatchObject({ name: 'Deploy', username: 'deploy', keyId: KEY, hasPassword: false, hosts: 0 });
    await expect(run('addIdentity', { name: 'x', username: 'two words' })).rejects.toThrow(/username/);
    const r = await run('updateIdentity', { identityId: I1, username: 'admin' });
    expect(r.identity).toMatchObject({ identityId: I1, name: 'Ops', username: 'admin', hasPassword: true, hosts: 1 });
    expect(stored(H2).username).toBe('admin');
    const list = await run('identities');
    expect(list.identities.map((i: { name: string }) => i.name)).toEqual(['Ops', 'Deploy']);
    const removed = await run('removeIdentity', { identityId: I1 });
    expect(removed).toEqual({ removed: true, identityId: I1, name: 'Ops', hostsDetached: [{ hostId: H2, label: 'db' }] });
    expect(stored(H2).identityId).toBeUndefined();
    expect(stored(H2).username).toBe('admin');
    await expect(run('removeIdentity', { identityId: I1 })).rejects.toThrow(/SSH identity not found/);
  });
});

describe('mcp ssh open', () => {
  it('open_adds_ssh_cell_and_shows_grid: a new cell in the given grid connects on mount and is shown', async () => {
    store.update((s: any) => ({ ...s, activeProjectId: null }));
    const r = await run('open', { hostId: H1, gridId: 't1' });
    expect(r).toMatchObject({ gridId: 't1', projectId: 'p1', created: 'cell', host: 'web' });
    const tab = store.getS().projects[0].tabs[0];
    const cell = tab.cells.find((c: { id: string }) => c.id === r.cellId);
    expect(cell.ssh).toEqual({ hostId: H1 });
    expect(store.getS().profiles.find((p: { id: string }) => p.id === cell.profileId).cli).toBe('shell');
    expect(sshMod.connectOnMount.has(r.cellId)).toBe(true);
    // Shown: its project and grid are in front.
    expect(store.getS().activeProjectId).toBe('p1');
    expect(store.getS().projects[0].activeTabId).toBe('t1');
    expect(store.getUi().focusedCellId).toBe(r.cellId);
  });

  it('without a grid opens a new grid in the caller\'s project and shows it', async () => {
    const r = await run('open', { hostId: H2 });
    expect(r.created).toBe('grid');
    const project = store.getS().projects[0];
    expect(project.tabs).toHaveLength(2);
    expect(project.activeTabId).toBe(r.gridId);
    expect(project.tabs.find((t: { id: string }) => t.id === r.gridId).cells).toMatchObject([{ id: r.cellId, ssh: { hostId: H2 } }]);
    expect(sshMod.connectOnMount.has(r.cellId)).toBe(true);
  });

  it('a folder to start in connects at once and goes back into it; bad input is a readable error', async () => {
    const r = await run('open', { hostId: H1, cwd: '/var/www' });
    const cell = store.getS().projects[0].tabs.find((t: { id: string }) => t.id === r.gridId).cells[0];
    expect(cell.ssh).toEqual({ hostId: H1, cwd: '/var/www' });
    expect(sshMod.connectOnMount.has(r.cellId)).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(connects).toMatchObject([{ cellId: r.cellId, hostId: H1, restoreCwd: true }]);
    await expect(run('open', { hostId: H1, cwd: 'www' })).rejects.toThrow(/absolute folder/);
    await expect(run('open', { hostId: 'nope' })).rejects.toThrow(/SSH host not found/);
    await expect(run('open', { hostId: H1, gridId: 'nope' })).rejects.toThrow(/Grid not found/);
    await expect(actions.open({ action: 'open', hostId: H1 }, { cellId: 'x', projectId: null })).rejects.toThrow(/pass gridId/);
  });

  it('refuses a full grid', async () => {
    const cells = Array.from({ length: 20 }, (_, i) => ({ id: `c${i}`, profileId: 'claude' }));
    store.update((s: any) => ({ ...s, projects: s.projects.map((p: any) => ({ ...p, tabs: [{ ...p.tabs[0], cells }] })) }));
    await expect(run('open', { hostId: H1, gridId: 't1' })).rejects.toThrow(/20 cells/);
  });
});
