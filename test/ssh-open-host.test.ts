// "Połącz" of a host: the cell comes up whatever stands in the way - no project yet, or a grid that is full.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }), statusLog: { size: 0 } }));
const role = vi.hoisted(() => ({ detachedId: null as string | null }));
vi.mock('../src/renderer/src/windowRole', async (original) => ({ ...await original<any>(), get detachedId() { return role.detachedId; } }));

const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
const pickFolder = vi.fn(async (): Promise<string | null> => null);
let store: any; let ssh: any;
beforeAll(async () => {
  const known: Record<string, unknown> = { platform: 'win32', on: () => () => undefined, pickFolder, applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined) };
  const mc = new Proxy(known, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal('navigator', { languages: ['pl'] });
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('document', { activeElement: null, querySelector: () => null, querySelectorAll: () => [], addEventListener: () => undefined, body: null });
  vi.stubGlobal('window', { mc, addEventListener: () => undefined, setTimeout, clearTimeout });
  store = await load('store');
  ssh = await load('ssh');
}, 120000);

const cellsOf = (tab: any) => tab.cells.map((c: any) => c.ssh?.hostId ?? null);
const tabs = () => store.getS().projects.flatMap((p: any) => p.tabs).map(cellsOf);
beforeEach(() => {
  role.detachedId = null;
  pickFolder.mockReset();
  pickFolder.mockResolvedValue(null);
  ssh.connectOnMount.clear();
  store.useStore.setState((st: any) => ({ ready: true, s: { ...st.s, projects: [], activeProjectId: null, sshHosts: ['a', 'b'].map((id) => ({ id, label: id, address: `${id}.lan`, port: 22, username: 'u', createdAt: 1, updatedAt: 1 })) } }));
});

describe('without a project', () => {
  it('asks for its folder and goes on to the host', async () => {
    pickFolder.mockResolvedValue('C:\\work');
    expect(await ssh.openHostInCell('a', 'cell')).toBe(true);
    expect([tabs().flat().filter(Boolean), ssh.connectOnMount.size]).toEqual([['a'], 1]);
  });
  it('says that nothing came up when no folder is picked', async () => {
    expect([await ssh.openHostInCell('a', 'cell'), store.getS().projects]).toEqual([false, []]);
  });
  it('opens several hosts after the folder too', async () => {
    pickFolder.mockResolvedValue('C:\\work');
    await ssh.openHostsAsGrid(['a', 'b']);
    expect(tabs()).toContainEqual(['a', 'b']);
  });
});

describe('a full grid', () => {
  beforeEach(async () => {
    pickFolder.mockResolvedValue('C:\\work');
    await ssh.openHostInCell('a', 'tab');
    for (let i = 1; i < 20; i++) await ssh.openHostInCell('a', 'cell');
    expect(tabs().at(-1)).toHaveLength(20);
  });
  it('gets a new one beside it', async () => {
    expect(await ssh.openHostInCell('b', 'cell')).toBe(true);
    expect([tabs().at(-2).length, tabs().at(-1)]).toEqual([20, ['b']]);
  });
  it('stays as it is in a window of its own, which has no other', async () => {
    const before = tabs();
    role.detachedId = 'd1';
    expect(await ssh.openHostInCell('b', 'cell')).toBe(false);
    expect(tabs()).toEqual(before);
  });
});
