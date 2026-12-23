// @vitest-environment jsdom
// An editor that appears behind an open dialog (an agent opened a file, a query or a note) leaves the keyboard in the form.
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mount, type Mounted } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
let h: any; let Dialog: any; let LibraryEditor: any;
let editors: Record<string, any>;
beforeAll(async () => {
  vi.stubGlobal('mc', new Proxy({ platform: 'win32', on: () => () => undefined } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => new Promise(() => undefined)) }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  h = (await import('react')).createElement;
  Dialog = (await load('ui/Dialog')).Dialog;
  const { CodeEditor } = await load('components/CodeEditor');
  const { SqlEditor } = await load('components/db/SqlEditor');
  const TextCodeEditor = (await load('components/TextCodeEditor')).default;
  LibraryEditor = (await load('library/LibraryEditor')).LibraryEditor;
  const onChange = () => undefined;
  editors = {
    file: h(CodeEditor, { key: 'e', id: 'f', path: 'a.ts', text: 'x', wrap: false, onChange }),
    query: h(SqlEditor, { key: 'e', text: 'select 1', label: 'SQL 1', onChange }),
    note: h(TextCodeEditor, { key: 'e', value: 'x', language: 'text', ariaLabel: 'Note', autoFocus: true, onChange }),
  };
}, 120_000);

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; });

const form = (...children: unknown[]) => h(Dialog, { key: 'd', open: true, onClose: () => undefined, title: 'Form' }, h('input', { 'data-testid': 'field' }), ...children);
const field = () => document.querySelector<HTMLElement>('[data-testid="field"]')!;
const content = () => document.querySelector<HTMLElement>('.cm-content')!;

describe('an editor that appears', () => {
  it.each(['file', 'query', 'note'])('leaves the keyboard in a form on screen (%s)', async (kind) => {
    mounted = await mount(h('div', null, form()));
    await act(async () => { field().focus(); });
    await mounted.rerender(h('div', null, form(), editors[kind]));
    expect(content()).not.toBeNull();
    expect(document.activeElement).toBe(field());
  });

  it.each(['file', 'query', 'note'])('takes it without a form, and in its own one (%s)', async (kind) => {
    mounted = await mount(h('div', null, editors[kind]));
    expect(document.activeElement).toBe(content());
    await mounted.unmount();
    mounted = await mount(h('div', null, form()));
    await mounted.rerender(h('div', null, form(editors[kind])));
    expect(document.activeElement).toBe(content());
  });

  it('a note that is on screen already leaves it there too when it is opened again', async () => {
    const item = { kind: 'note', note: { id: 'n', name: 'N', text: '', updatedAt: 1 } };
    const note = (focusSeq: number) => h(LibraryEditor, { key: 'n', item, variant: 'panel', focusSeq });
    mounted = await mount(h('div', null, note(0)));
    await vi.waitFor(async () => { await act(async () => undefined); expect(content()).not.toBeNull(); });
    await mounted.rerender(h('div', null, note(1)));
    expect(document.activeElement).toBe(content());
    await mounted.rerender(h('div', null, note(1), form()));
    await act(async () => { field().focus(); });
    await mounted.rerender(h('div', null, note(2), form()));
    expect(document.activeElement).toBe(field());
  });
});
