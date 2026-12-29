// @vitest-environment jsdom
// Typing in the conversation search with a long conversation open: the letter comes first, its marks after it.
import { act, Profiler } from 'react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { ConvHit, ConvTranscript } from '../src/shared/convSearch';
import { mount, typeInto, type Mounted } from './helpers/dom';

/** The messages looked through for marks, by what was looked for. */
const looked: string[] = [];
vi.mock('../src/shared/convSearch', async (load) => {
  const real = await load<typeof import('../src/shared/convSearch')>();
  return { ...real, markText: (text: string, terms: string[]) => { looked.push(terms.join(' ')); return real.markText(text, terms); } };
});

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let ConversationSearch: any; let store: any; let h: any;
let mounted: Mounted | null = null;
const MESSAGES = 6;
const transcript: ConvTranscript = {
  ok: true, capped: false,
  messages: Array.from({ length: MESSAGES }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `The agent reads file ${i}`, ts: 1, cut: false })),
};
const hit: ConvHit = {
  cli: 'claude', id: 'x', cwd: 'C:/p', title: 'Files', titleMarks: [], startedAt: 1, updatedAt: 2, file: 'f', messages: MESSAGES, hits: 1,
  snippets: [3, 4].map((index) => ({ index, role: 'assistant', ts: 1, text: `file ${index}`, marks: [], before: false, after: false })),
};

beforeAll(async () => {
  const conversations = {
    search: async () => ({ hits: [hit], total: 1, conversations: 1, projects: [], indexing: null, tookMs: 1 }),
    transcript: async () => transcript,
  };
  vi.stubGlobal('mc', { platform: 'win32', on: () => () => undefined, conversations, loadSnapshot: () => new Promise(() => undefined) });
  Element.prototype.scrollIntoView = () => undefined;
  h = (await import('react')).createElement;
  store = await import(/* @vite-ignore */ `${src}store`);
  ({ ConversationSearch } = await import(/* @vite-ignore */ `${src}components/ConversationSearch`));
}, 60000);

/** What had been looked for when each new state of the page was there. */
const steps: string[][] = [];
beforeEach(async () => {
  mounted = await mount(h(Profiler, { id: 'search', onRender: () => steps.push(looked.splice(0)) }, h(ConversationSearch)));
  for (let i = 0; i < 100 && !document.querySelector('[data-testid="conv-msg"]'); i++) await act(() => new Promise<void>((done) => { setTimeout(done, 20); }));
  expect(document.querySelectorAll('[data-testid="conv-msg"]')).toHaveLength(MESSAGES);
  looked.length = steps.length = 0;
});
afterEach(async () => { await mounted?.unmount(); mounted = null; });

const query = () => document.querySelector<HTMLInputElement>('input.conv-query, .conv-query input')!;
const marks = () => [...document.querySelectorAll('.conv-msg mark')].map((el) => el.textContent);

it('shows the letter before it looks for the words in the messages', async () => {
  await typeInto(query(), 'agent');
  expect(query().value).toBe('agent');
  expect(steps[0]).toEqual([]);
  expect(steps.flat()).toEqual(Array(MESSAGES).fill('agent'));
  expect(marks()).toEqual(Array(MESSAGES).fill('agent'));
  expect(document.querySelector('[data-state="target"]')!.getAttribute('data-msg')).toBe('3');
});

it('goes to another message without looking through them all again', async () => {
  await act(async () => { document.querySelectorAll('.conv-snippet')[1].dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
  expect(document.querySelector('[data-state="target"]')!.getAttribute('data-msg')).toBe('4');
  expect(steps.flat()).toEqual([]);
});

it('ends what it says about a conversation with a fact, also without a folder', async () => {
  const said = () => document.querySelector('.conv-preview-meta')!.textContent!;
  expect(said()).toMatch(/ · C:\/p$/);
  hit.cwd = '';
  await typeInto(query(), 'file');
  await vi.waitFor(async () => { await act(async () => undefined); expect(said()).not.toContain('C:/p'); });
  expect(said()).not.toMatch(/·\s*$/);
  hit.cwd = 'C:/p';
});

it('leaves the messages alone when something else in the app changes', async () => {
  await act(async () => { store.setUi({ statuses: { c1: 'working' } }); });
  await act(async () => { store.useStore.setState((st: any) => ({ s: { ...st.s } })); });
  expect(steps.length).toBeGreaterThan(0);
  expect(steps.flat()).toEqual([]);
});
