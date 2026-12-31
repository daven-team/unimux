// 1.3.0: Agent mode belongs to the main window. A detached window shows its grid whatever the mode, so an SSH cell that asks
// something there is on screen and needs no toast.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadInOrder } from './helpers/load';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }) }));
vi.mock('../src/renderer/src/features', () => ({ featureOn: () => true, useFeature: () => true, featureFlags: () => ({}), useFeatureFlags: () => ({}), loadFeatures: async () => undefined }));

/** The toasts a window shows when the SSH cell of its active grid asks for the host key while the app is in Agent mode. */
async function toastsOf(search: string, asking = 'c'): Promise<string[]> {
  const handlers: Record<string, (...args: unknown[]) => void> = {};
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal('navigator', { languages: ['en-US'], language: 'en-US' });
  vi.stubGlobal('window', {
    location: { search },
    mc: {
      platform: 'linux', loadSnapshot: () => new Promise(() => undefined), applyStateEdit: () => new Promise(() => undefined),
      on: (name: string, run: (...args: unknown[]) => void) => { handlers[name] = run; return () => undefined; },
      ssh: {
        vaultInfo: async () => ({ storage: 'dpapi', keys: [], savedPasswords: [], lockedPasswords: [], readOnly: false }),
        sessions: async () => ({ sessions: [], prompts: [] }),
      },
    },
    addEventListener: () => undefined, removeEventListener: () => undefined, setTimeout, clearTimeout,
  });
  vi.resetModules();
  // The renderer is not part of the node tsconfig: loaded through variables, so tsc does not follow the imports.
  const paths = ['../src/renderer/src/store', '../src/renderer/src/ssh', '../src/renderer/src/ui/Toast'];
  const [store, ssh, toastUi] = await loadInOrder((p) => import(/* @vite-ignore */ p), paths);
  const s = store.getS();
  const tab = { id: 't', name: 'Servers', layout: { cols: 1, rows: 1, areas: [] }, cells: [{ id: 'c', profileId: 'shell', name: 'web', ssh: { hostId: 'h' } }] };
  store.useStore.setState({ s: { ...s, projects: [{ id: 'p', name: 'P', path: '/p', activeTabId: 't', tabs: [tab], archive: [] }], activeProjectId: 'p', settings: { ...s.settings, appMode: 'agent' } } });
  await ssh.initSsh();
  handlers['ssh:prompt'](asking, { id: 'q1', kind: 'hostKey', endpoint: 'h:22', keyType: 'ssh-ed25519', fingerprint: 'SHA256:x', reason: 'unknown', knownFingerprints: [], knownTypes: [] });
  return toastUi.toastRows().map((t: { text: string }) => t.text);
}

describe('an SSH cell that asks something in Agent mode', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it('is announced in the main window, where the chat covers the grid', async () => {
    expect(await toastsOf('')).toEqual(['SSH: web is waiting for your decision']);
  });
  it('is not announced in a detached window that shows it', async () => {
    expect(await toastsOf('?detached=w1')).toEqual([]);
  });
  it('is not announced once its cell is closed: there is nowhere left to decide', async () => {
    expect(await toastsOf('', 'closed')).toEqual([]);
  });
});
