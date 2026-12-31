// 1.3.0 MCP app tools: the main window's `mcpServers` actions (src/renderer/src/mcpApp/mcpServers.ts) over the real renderer
// store with a stubbed window.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadInOrder } from './helpers/load';

vi.mock('../src/renderer/src/errorReport', () => ({ reportError: vi.fn() }));
const { opened } = vi.hoisted(() => ({ opened: vi.fn() }));
vi.mock('../src/renderer/src/catalog/views', () => ({ openMcpServersView: opened }));

let store: any;
let actions: Record<string, (args: Record<string, unknown>, ctx: { cellId: string; projectId: string | null }) => Promise<any>>;

beforeAll(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal('navigator', { languages: ['en-US'], language: 'en-US' });
  vi.stubGlobal('window', {
    mc: { platform: 'linux', applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined), on: () => () => undefined },
    setTimeout, clearTimeout,
  });
  // The renderer is not part of the node tsconfig: loaded through variables, so tsc does not follow the imports.
  const paths = ['../src/renderer/src/store', '../src/renderer/src/mcpApp/mcpServers'];
  [store, { mcpServersActions: actions }] = await loadInOrder((p) => import(/* @vite-ignore */ p), paths);
});

const files = { id: 's1', name: 'files', transport: 'stdio', command: 'npx', secretEnv: ['KEY'], enabled: true, scope: {} };
const search = { id: 's2', name: 'search', transport: 'http', url: 'https://example.com', enabled: false, scope: {} };
const run = (action: string, args: Record<string, unknown>) => actions[action]!({ action, ...args }, { cellId: 'c1', projectId: 'p1' });
const saved = () => store.getS().settings.mcpServers;

beforeEach(() => {
  opened.mockClear();
  const s = store.getS();
  store.useStore.setState({ s: { ...s, settings: { ...s.settings, mcpServers: [files, search] } } });
});

describe('mcpServers', () => {
  it('enable and disable edit settings.mcpServers', async () => {
    expect(await run('enable', { serverId: 's2' })).toEqual({ serverId: 's2', name: 'search', enabled: true });
    expect(await run('disable', { serverId: 's1' })).toEqual({ serverId: 's1', name: 'files', enabled: false });
    expect(saved()).toEqual([{ ...files, enabled: false }, { ...search, enabled: true }]);
    await expect(run('enable', { serverId: 'gone' })).rejects.toThrow('MCP server not found: gone.');
  });

  it('requestAdd opens the draft and leaves settings untouched', async () => {
    const before = saved();
    expect(await run('requestAdd', { name: 'gh', transport: 'stdio', command: ' npx ', args: ['-y', 'pkg'], url: 'https://x', askEnv: ['GH_KEY'] })).toEqual({ opened: true });
    expect(opened).toHaveBeenLastCalledWith({ name: 'gh', transport: 'stdio', command: 'npx', args: ['-y', 'pkg'], askEnv: ['GH_KEY'] });
    await run('requestAdd', { name: 'web', transport: 'http', url: 'https://example.com/mcp', askHeaders: ['Authorization'] });
    expect(opened).toHaveBeenLastCalledWith({ name: 'web', transport: 'http', url: 'https://example.com/mcp', askEnv: [], askHeaders: ['Authorization'] });
    expect(saved()).toBe(before);
  });

  it('requestAdd refuses what the form could not save', async () => {
    const refused: Array<[Record<string, unknown>, string]> = [
      [{ name: 'my server', transport: 'stdio', command: 'npx' }, 'letters, digits'],
      [{ name: 'Unimux', transport: 'stdio', command: 'npx' }, 'reserved'],
      [{ name: 'FILES', transport: 'stdio', command: 'npx' }, 'exists already'],
      [{ name: 'gh', transport: 'stdio' }, 'needs command'],
      [{ name: 'gh', transport: 'http', url: 'ftp://x' }, 'needs url'],
    ];
    for (const [args, error] of refused) await expect(run('requestAdd', args)).rejects.toThrow(error);
    expect(opened).not.toHaveBeenCalled();
  });
});
