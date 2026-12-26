// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatResult, UntrustedFolder } from '../src/shared/chat';
import { axeViolations, mount, press, type Mounted } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const trustFolder = vi.fn(); const trustedFolders = vi.fn(); const distrustFolder = vi.fn();
let React: any; let host: any; let row: any; let toastRows: any; let store: any;
let withFolderTrust: <T>(call: () => Promise<ChatResult<T>>) => Promise<ChatResult<T>>;
let mounted: Mounted;

beforeAll(async () => {
  Object.assign(window, { mc: { platform: 'win32', chat: { trustFolder, trustedFolders, distrustFolder }, applyStateEdit: () => new Promise(() => undefined) } });
  const load = (path: string) => import(/* @vite-ignore */ src + path);
  React = await import('react');
  ({ ConfirmHost: host } = await load('ui/ConfirmDialog'));
  ({ withFolderTrust } = await load('agent/folderTrust'));
  ({ TrustedFoldersPage: row } = await load('agent/TrustedFoldersPage'));
  ({ toastRows } = await load('ui/Toast'));
  store = await load('store');
  store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en' } }));
});
beforeEach(() => {
  trustFolder.mockReset().mockResolvedValue({ ok: true });
  distrustFolder.mockReset().mockResolvedValue({ ok: true });
});
afterEach(() => mounted.unmount());

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const refused = (folder: UntrustedFolder) => ({ ok: false as const, code: 'folderUntrusted' as const, message: 'x', key: 'x', folder });
const app: UntrustedFolder = { path: 'C:\\p\\app', files: ['.claude/settings.json', '.mcp.json'] };

/** Sends once; `answers` are what the service says, one after another. */
async function sending(...answers: ChatResult<object>[]) {
  mounted = await mount(React.createElement(host));
  const call = vi.fn();
  for (const answer of answers) call.mockResolvedValueOnce(answer);
  let result: Promise<ChatResult<object>>;
  await act(async () => { result = withFolderTrust(call); });
  return { call, result: result! };
}

describe('a request that goes on with a chat', () => {
  it('starts the server of unimux again first when it is down', async () => {
    const retryMcp = vi.fn(async () => ({ running: true }));
    Object.assign((window as any).mc, { retryMcp });
    store.setUi({ mcpInfo: { running: false } });
    try {
      const { call, result } = await sending({ ok: true });
      expect(await result).toEqual({ ok: true });
      expect([retryMcp.mock.invocationCallOrder[0] < call.mock.invocationCallOrder[0], store.getUi().mcpInfo]).toEqual([true, { running: true }]);
    } finally { delete (window as any).mc.retryMcp; store.setUi({ mcpInfo: { running: false } }); }
  });
});

describe('the question about a folder', () => {
  it('shows the folder and its files, opens on Cancel and sends again after a yes', async () => {
    const { call, result } = await sending(refused(app), { ok: true });
    expect(q('dialog-confirm').textContent).toContain('Do you trust this folder?');
    expect(q('folder-trust-path').textContent).toBe(app.path);
    expect([...q('folder-trust-files').querySelectorAll('li')].map((li) => li.textContent)).toEqual(app.files);
    expect(document.activeElement).toBe(q('confirm-cancel'));
    expect(await axeViolations(q('dialog-confirm'))).toEqual([]);
    // An Enter typed as the dialog appears, anywhere but on the button.
    await press(q('folder-trust-path'), 'Enter');
    expect(trustFolder).not.toHaveBeenCalled();
    await click(q('confirm-ok'));
    expect(await result).toEqual({ ok: true });
    expect(trustFolder.mock.calls).toEqual([[app.path]]);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('starts nothing after a no', async () => {
    const { call, result } = await sending(refused({ path: 'C:\\p\\a\u202Etxt', files: [] }));
    expect(q('folder-trust-path').textContent).toBe('C:\\p\\a<U+202E>txt');
    expect(q('folder-trust-files')).toBeNull();
    await click(q('confirm-cancel'));
    expect(await result).toEqual({ ok: false, code: 'folderUntrusted' });
    expect(call).toHaveBeenCalledTimes(1);
    expect(trustFolder).not.toHaveBeenCalled();
  });

  it('asks about a second folder too, and about the same one only once', async () => {
    const root = { path: 'C:\\p', files: [] };
    const { call, result } = await sending(refused(app), refused(root), refused(root));
    await click(q('confirm-ok'));
    expect(q('folder-trust-path').textContent).toBe(root.path);
    await click(q('confirm-ok'));
    expect(await result).toEqual(refused(root));
    expect(call).toHaveBeenCalledTimes(3);
    expect(q('dialog-confirm')).toBeNull();
  });

  it('starts nothing when the answer could not be kept', async () => {
    const failed = { ok: false, code: 'failed', message: 'disk full' };
    trustFolder.mockResolvedValue(failed);
    const { call, result } = await sending(refused(app));
    await click(q('confirm-ok'));
    expect(await result).toEqual(failed);
    expect(call).toHaveBeenCalledTimes(1);
  });
});

describe('trusted folders in the settings', () => {
  const rows = () => [...document.querySelectorAll('[data-testid="trusted-folder"]')].map((el) => el.textContent);

  it('lists them and takes one back', async () => {
    trustedFolders.mockResolvedValue(['C:\\p\\app', 'C:\\p\\two']);
    mounted = await mount(React.createElement(row));
    expect(rows()).toEqual(['C:\\p\\app', 'C:\\p\\two']);
    expect(await axeViolations(mounted.container)).toEqual([]);
    const remove = () => document.querySelector('[aria-label="Stop trusting the folder C:\\\\p\\\\app"]')!;
    distrustFolder.mockResolvedValueOnce({ ok: false, code: 'failed', message: 'disk full' });
    await click(remove());
    expect(rows()).toHaveLength(2);
    expect(toastRows().at(-1).text).toBe('Could not save the trusted folders: disk full');
    trustedFolders.mockResolvedValue(['C:\\p\\two']);
    await click(remove());
    expect(distrustFolder).toHaveBeenLastCalledWith('C:\\p\\app');
    expect(rows()).toEqual(['C:\\p\\two']);
  });

  it('says when there are none', async () => {
    trustedFolders.mockResolvedValue([]);
    mounted = await mount(React.createElement(row));
    expect(mounted.container.textContent).toContain('No trusted folders');
  });

  it('a list that cannot be read is no empty one, and is read once more', async () => {
    trustedFolders.mockRejectedValueOnce(new Error('disk'));
    mounted = await mount(React.createElement(row));
    expect(mounted.container.textContent).toContain('This screen could not be loaded.');
    expect(mounted.container.textContent).not.toContain('No trusted folders');
    trustedFolders.mockResolvedValue(['C:\\p\\app']);
    await click(mounted.container.querySelector('button')!);
    expect(rows()).toEqual(['C:\\p\\app']);
  });

  it('is read again when Settings comes back to the front', async () => {
    trustedFolders.mockResolvedValue([]);
    mounted = await mount(React.createElement(row));
    trustedFolders.mockResolvedValue(['C:\\p\\app']);
    await act(async () => store.setUi({ settingsActive: true }));
    expect(rows()).toEqual(['C:\\p\\app']);
    await act(async () => store.setUi({ settingsActive: false }));
  });
});
