// @vitest-environment jsdom
/** What is written in the composers over a restart, and the pictures it names. */
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatComposerMessages } from '../src/shared/chatComposerMessages';

const src = '../src/renderer/src/agent/';
const KEY = 'unimux.composerDrafts';
const remove = vi.fn(async () => ({ ok: true, removed: true }));
const keepDrafts = vi.fn(async () => ({ ok: true }));
const draftThreads = vi.fn(async (_ids: string[]) => ({ ok: true }));
const listeners: Record<string, ((change: any) => void)[]> = {};
const picture = { kind: 'image', path: 'a.png', mime: 'image/png', media: { id: 'm1' }, small: { id: 'm2' }, draft: 'd1' };
const saved = () => JSON.parse(localStorage.getItem(KEY) ?? '{}');
const load = (path: string): Promise<any> => import(/* @vite-ignore */ src + path);
let content: any; let drafts: any; let trust: any; let store: any;

/** The next run of the window on the same storage. */
async function start(): Promise<void> {
  vi.resetModules();
  for (const channel of Object.keys(listeners)) delete listeners[channel];
  content = await load('composerContent');
  drafts = await load('composerDrafts');
  trust = await load('folderTrust');
  store = await load('../store');
}

beforeAll(() => {
  Object.assign(window, {
    mc: {
      platform: 'win32',
      on: (channel: string, cb: (change: unknown) => void) => { (listeners[channel] ??= []).push(cb); return () => {}; },
      chat: { media: { remove, keepDrafts }, draftThreads, list: async () => [] },
      applyStateEdit: () => new Promise(() => undefined),
    },
  });
});
beforeEach(async () => {
  vi.useRealTimers();
  localStorage.clear();
  remove.mockClear();
  keepDrafts.mockClear();
  draftThreads.mockClear();
  await start();
});

it('keeps what is on its way to the other window until that one has it', async () => {
  content.changeContent('t9', { text: 'added', leaving: { text: 'on its way', attachments: [] } });
  expect(content.isEmptyContent('t9')).toBe(false);
  drafts.flushComposerDrafts();
  expect(saved().t9.text).toBe('on its way\nadded');
  content.changeContent('t9', { text: '', leaving: undefined });
  drafts.flushComposerDrafts();
  expect(saved().t9).toBeUndefined();
});

describe('drafts of the two windows', () => {
  const SMALL = 'unimux.composerDrafts.small';
  const draftWith = (text: string, draft: string) => ({ text, attachments: [{ ...picture, draft }], at: 1 });
  const page = (path: string) => window.history.replaceState(null, '', path);
  beforeEach(() => {
    localStorage.setItem(KEY, JSON.stringify({ t1: draftWith('main', 'd1'), 'draft:a:p': draftWith('empty chat', 'd2') }));
    localStorage.setItem(SMALL, JSON.stringify({ t2: draftWith('small', 'd3') }));
  });

  it('are kept apart, and neither window writes over the other', async () => {
    page('/desk/desk-chat.html');
    try {
      await start();
      expect([content.contentOf('t2').text, content.contentOf('t1').text]).toEqual(['small', '']);
      content.changeContent('t2', { text: 'small, longer' });
      drafts.flushComposerDrafts();
      expect(JSON.parse(localStorage.getItem(SMALL)!).t2.text).toBe('small, longer');
      expect(saved().t1.text).toBe('main');
      expect(draftThreads).toHaveBeenLastCalledWith(['t1', 't2']);
    } finally {
      page('/');
    }
  });

  it('have their pictures kept by the main window, which reads both', async () => {
    await start();
    await content.keepLastDrafts();
    expect(keepDrafts.mock.calls).toEqual([[['d1', 'd2', 'd3']]]);
    content.changeContent('t1', { text: '', attachments: [] });
    drafts.flushComposerDrafts();
    expect(draftThreads, 'a chat with a text in the small window is not put away either').toHaveBeenLastCalledWith(['t2']);
    expect(JSON.parse(localStorage.getItem(SMALL)!)).toHaveProperty('t2');
  });
});

describe('drafts of the composers', () => {
  it('come back after a restart, with their pictures', async () => {
    vi.useFakeTimers();
    content.changeContent('t1', { text: 'half', attachments: [picture], failure: { code: 'failed' }, adding: 1 });
    content.changeContent('t2', { text: '' });
    expect(saved()).toEqual({});
    vi.advanceTimersByTime(600);
    expect(saved()).toEqual({ t1: { text: 'half', attachments: [picture], at: expect.any(Number) } });
    vi.useRealTimers();
    await start();
    expect(content.contentOf('t1')).toEqual({ text: 'half', attachments: [picture] });
    content.changeContent('t1', { text: 'half more' });
    for (const quit of listeners['app:before-quit']) quit(undefined);
    expect(saved().t1.text).toBe('half more');
    content.changeContent('t1', { text: '', attachments: [] });
    drafts.flushComposerDrafts();
    expect(saved()).toEqual({});
  });

  it('have their quotes with them, also those of a message that waits for an answer about its folder', async () => {
    content.changeContent('t1', { text: 'words' });
    content.addQuote('t1', ' said ');
    content.addQuote('t1', 'said');
    content.addQuote('t2', 'only this');
    drafts.flushComposerDrafts();
    expect(saved()).toMatchObject({ t1: { text: 'words', quotes: ['said'] }, t2: { text: '', quotes: ['only this'] } });
    await start();
    expect(content.contentOf('t1')).toEqual({ text: 'words', attachments: [], quotes: ['said'] });
    expect([content.isEmptyContent('t2'), content.isEmptyContent('t3')]).toEqual([false, true]);
    content.changeContent('t1', { sending: { text: '> before\n\nsent', attachments: [] } });
    trust.useTrustQuestion.setState({ isOpen: true });
    drafts.flushComposerDrafts();
    expect(saved().t1).toMatchObject({ text: 'sent\nwords', quotes: ['before', 'said'] });
    trust.useTrustQuestion.setState({ isOpen: false });
    // What waits behind a message on its way is nowhere else yet.
    content.changeContent('t2', { starting: true, later: 'for later' });
    drafts.flushComposerDrafts();
    expect(saved().t2.text).toBe('for later');
    content.changeContent('t2', { starting: false, later: undefined });
    content.removeQuote('t2', 0);
    drafts.flushComposerDrafts();
    expect(Object.keys(saved())).toEqual(['t1']);
    expect(content.parseDrafts('{"a":{"text":"x","quotes":[1,"q",""]},"b":{"text":"y","quotes":"q"}}'))
      .toEqual({ a: { text: 'x', attachments: [], quotes: ['q'], at: 0 }, b: { text: 'y', attachments: [], at: 0 } });
  });

  it('keep their threads out of the archive: the service hears which have one, first of all that none has', () => {
    const calls = () => draftThreads.mock.calls.map(([ids]) => ids);
    expect(calls()).toEqual([[]]);
    content.changeContent('t2', { text: 'half' });
    content.addQuote('t1', 'said');
    content.changeContent('draft:builtin:claude:p', { text: 'new' });
    drafts.flushComposerDrafts();
    content.changeContent('t2', { text: 'half more' });
    drafts.flushComposerDrafts();
    expect(calls()).toEqual([[], ['t1', 't2']]);
    content.changeContent('t2', { text: '' });
    drafts.flushComposerDrafts();
    expect(calls().at(-1)).toEqual(['t1']);
  });

  it('are named to the service when the threads are read, so it does not clear their pictures up', async () => {
    content.changeContent('t1', { text: '', attachments: [picture, { ...picture, draft: 'd2' }] });
    content.changeContent('t2', { text: 'words', attachments: [] });
    drafts.flushComposerDrafts();
    await start();
    // No composer was opened in this run.
    const index = await load('threadIndex');
    await load('chatBoot');
    expect(keepDrafts).not.toHaveBeenCalled();
    await index.initThreadIndex();
    await vi.waitFor(() => expect(keepDrafts).toHaveBeenCalled());
    expect(keepDrafts.mock.calls).toEqual([[['d1', 'd2']]]);
  });

  it.each([['the main window', 1, '/'], ['another window that lists the chats', 0, '/?detached=w1']])('are named to the service by the main window only: %s', async (_, times, url) => {
    content.changeContent('t1', { text: '', attachments: [picture] });
    drafts.flushComposerDrafts();
    window.history.replaceState(null, '', url);
    try {
      await start();
      const index = await load('threadIndex');
      await load('chatBoot');
      await index.initThreadIndex();
      await index.initThreadIndex();
      await import('../src/renderer/src/agent/composerContent');
      await new Promise((done) => setTimeout(done, 20));
      expect(keepDrafts).toHaveBeenCalledTimes(times);
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('do not hold a message that is on its way, unless the user is asked first', () => {
    content.changeContent('t1', { text: 'next', sending: { text: 'sent', attachments: [picture] } });
    content.changeContent('draft:builtin:claude:p', { text: 'first', starting: true });
    drafts.flushComposerDrafts();
    expect(Object.entries(saved()).map(([key, { text }]: any) => [key, text])).toEqual([['t1', 'next']]);
    trust.useTrustQuestion.setState({ isOpen: true });
    expect(saved().t1).toMatchObject({ text: 'sent\nnext', attachments: [picture] });
    expect(saved()['draft:builtin:claude:p'].text).toBe('first');
    trust.useTrustQuestion.setState({ isOpen: false });
    expect(Object.keys(saved())).toEqual(['t1']);
    expect(saved().t1.text).toBe('next');
  });

  it('go with their thread and their project, and take their pictures along', () => {
    vi.useFakeTimers();
    store.update((s: any) => ({ ...s, projects: [{ ...s.projects[0], id: 'p' }, { ...s.projects[0], id: 'q' }] }));
    content.changeContent('t1', { text: 'a', attachments: [picture] });
    for (const key of ['t2', 'draft:builtin:claude:p', 'draft:builtin:claude:q']) content.changeContent(key, { text: 'b' });
    for (const tell of listeners['chat:threads']) tell({ upserts: [], removed: ['t1'] });
    // The text of a refused start is on its way back.
    expect(content.contentOf('t1').text).toBe('a');
    vi.advanceTimersByTime(31_000);
    expect(content.contentOf('t1').text).toBe('');
    expect(remove.mock.calls).toEqual([[{ draft: 'd1' }, 'm1'], [{ draft: 'd1' }, 'm2']]);
    store.update((s: any) => ({ ...s, projects: s.projects.filter((p: any) => p.id !== 'p') }));
    expect(Object.keys(saved()).sort()).toEqual(['draft:builtin:claude:q', 't2']);
  });

  it('read what is damaged as nothing and keep the newest when there is too much', () => {
    expect(content.parseDrafts('{')).toEqual({});
    expect(content.parseDrafts('{"a":{"text":1},"b":null,"c":{"text":"x","attachments":[1]}}')).toEqual({ c: { text: 'x', attachments: [], at: 0 } });
    const many = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`t${i}`, { text: 'x', attachments: [], at: i }]));
    const fit = drafts.fitDrafts(many);
    expect([Object.keys(fit).length, 't0' in fit]).toEqual([100, false]);
    const large = (at: number) => ({ text: 'x'.repeat(1_200_000), attachments: [], at });
    expect(Object.keys(drafts.fitDrafts({ old: large(1), new: large(2) }))).toEqual(['new']);
  });

  it('are there for whoever fills a composer before the chat is loaded', async () => {
    const key = 'draft:builtin:claude:p';
    localStorage.setItem(KEY, JSON.stringify({ [key]: { text: 'half a message', attachments: [picture], at: 1 } }));
    vi.resetModules();
    const early = await load('composerContent');
    expect(early.contentOf(key).text).toBe('half a message');
    // Written before the drafts are followed: it is saved all the same.
    early.changeContent('t1', { text: 'early' });
    await load('composerDrafts');
    expect(saved()).toMatchObject({ [key]: { text: 'half a message', attachments: [picture] }, t1: { text: 'early' } });
  });

  it('take a text from elsewhere below what is written', () => {
    content.appendToComposer('t1', 'one');
    content.appendToComposer('t1', 'two');
    expect(content.contentOf('t1').text).toBe('one\ntwo');
  });
});

describe('the copy of a picture for the agent', () => {
  it('is made when the picture is large, never of one that moves', async () => {
    const { smallerSize, AGENT_BYTES } = await load('pictureCopy');
    expect(smallerSize({ size: 10, width: 2000, height: 900 })).toBeNull();
    expect(smallerSize({ size: 10, width: 4000, height: 1000 })).toEqual({ width: 2000, height: 500 });
    expect(smallerSize({ size: AGENT_BYTES + 1, width: 1000, height: 900 })).toEqual({ width: 1000, height: 900 });
    expect(smallerSize({ size: 10, width: 4000, height: 1000, frames: 3 })).toBeNull();
    expect(smallerSize({ size: AGENT_BYTES + 1, width: 100, height: 100, frames: 3 })).toBe('tooLarge');
    const rust = readFileSync('src-tauri/crates/unimux-chat/src/media/agent.rs', 'utf8');
    expect(rust).toContain(`AGENT_PICTURE_BYTES: u64 = ${AGENT_BYTES / 1024 / 1024} * 1024 * 1024;`);
  });

  it('has a message for every refusal of the chat service', () => {
    const rust = readFileSync('src-tauri/crates/unimux-chat/src/media/agent.rs', 'utf8');
    const texts = [...rust.matchAll(/^pub const [A-Z_]+: &str = "(.*)";$/gm)].map((m) => m[1]);
    expect(texts).toHaveLength(4);
    for (const text of texts) expect(chatComposerMessages).toHaveProperty([text]);
  });
});
