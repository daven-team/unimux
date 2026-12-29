// @vitest-environment jsdom
// Settings, "Zapamiętane zgody": what the user allowed for good, and the way back.
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Consent } from '../src/shared/chat';
import { axeViolations, mount, type Mounted } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const consents = vi.fn(); const removeConsent = vi.fn();
let React: any; let Page: any; let toastRows: any; let store: any;
let mounted: Mounted;

const base = { projectId: 'p', root: 'C:\\p', at: 1 };
const ALL: Consent[] = [
  { ...base, id: '1', kind: 'command', command: 'node a.mjs && node b.mjs\u200B', shell: 'posix', folder: '.' },
  { ...base, id: '2', kind: 'commands', rule: 'npm run', folder: 'web' },
  { ...base, id: '3', kind: 'edits' },
  { ...base, id: '4', kind: 'tool', provider: 'claude', tool: 'mcp__db__query', name: 'db: query', projectId: 'gone' },
  { ...base, id: '5', kind: 'toolCall', provider: 'claude', tool: 'mcp__db__run', name: 'db: run', input: { sql: 'select 1' } },
];

beforeAll(async () => {
  Object.assign(window, { mc: { platform: 'win32', chat: { consents, removeConsent }, applyStateEdit: () => new Promise(() => undefined) } });
  const load = (path: string) => import(/* @vite-ignore */ src + path);
  React = await import('react');
  ({ ConsentsPage: Page } = await load('agent/ConsentsPage'));
  ({ toastRows } = await load('ui/Toast'));
  store = await load('store');
  store.update((s: any) => ({ ...s, projects: [{ id: 'p', name: 'Atlas', path: 'C:\\p', tabs: [] }], settings: { ...s.settings, language: 'en' } }));
});
afterEach(() => mounted.unmount());

const rows = () => [...document.querySelectorAll('[data-testid="consent"]')].map((el) => [...el.querySelector('.consent')!.children].map((part) => part.textContent));
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });

describe('remembered permissions in the settings', () => {
  it('says what each one allows and where, and takes one back', async () => {
    consents.mockResolvedValue(ALL);
    mounted = await mount(React.createElement(Page));
    expect(rows()).toEqual([
      ['node a.mjs && node b.mjs<U+200B>', 'Atlas'], ['npm run ...', 'Atlas, web'], ['Changes to project files', 'Atlas'], ['db: query', 'C:\\p'], ['db: run {"sql":"select 1"}', 'Atlas'],
    ]);
    expect(await axeViolations(mounted.container)).toEqual([]);
    const remove = () => document.querySelector('[aria-label="Take back the permission: npm run ..."]')!;
    removeConsent.mockResolvedValueOnce({ ok: false, code: 'failed', message: 'disk full' });
    await click(remove());
    expect(rows()).toHaveLength(5);
    expect(toastRows().at(-1).text).toBe('The permission could not be taken back: disk full');
    removeConsent.mockResolvedValueOnce({ ok: true });
    consents.mockResolvedValue(ALL.filter(({ id }) => id !== '2'));
    await click(remove());
    expect(removeConsent).toHaveBeenLastCalledWith('2');
    expect(rows()).toHaveLength(4);
  });

  it('says when there are none, and a list that cannot be read is no empty one', async () => {
    consents.mockResolvedValue([]);
    mounted = await mount(React.createElement(Page));
    expect(mounted.container.textContent).toContain('No remembered permissions');
    await mounted.unmount();
    consents.mockRejectedValue(new Error('disk'));
    mounted = await mount(React.createElement(Page));
    expect(mounted.container.textContent).toContain('This screen could not be loaded.');
  });
});
