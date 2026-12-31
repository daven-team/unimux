// What the page of all threads shows, and which threads a main chat tells the results of (shared/threadPage.ts).
import { describe, expect, it } from 'vitest';
import type { ChatThread } from '../src/shared/chat';
import { oldThreads, threadResults, threadSections } from '../src/shared/threadPage';

const thread = (id: string, over: Partial<ChatThread> = {}): ChatThread => ({
  id, title: id, projectId: 'p', provider: 'claude', agentRef: 'unimux:a', status: 'idle', unread: 0, needsYou: false, archived: false, createdAt: 10, updatedAt: 10, ...over,
} as ChatThread);
const said = (at: number, from: 'agent' | 'user' = 'agent') => ({ updatedAt: at, lastMessage: { from, text: 'x', at } });
const ids = (threads: readonly ChatThread[]) => threads.map((t) => t.id);

describe('the page of all threads', () => {
  it('has every thread of every agent once, by what is to be done with it, and no main chat', () => {
    const threads = [
      thread('main', { isMain: true, ...said(99) }), thread('asks', { status: 'needsYou', needsYou: true, updatedAt: 50 }), thread('asks first', { status: 'needsYou', needsYou: true, updatedAt: 20, projectId: 'q' }),
      thread('works', { status: 'working' }), thread('waits 2', { waitsForPlace: true, createdAt: 30 }), thread('waits 1', { waitsForPlace: true, createdAt: 20, agentRef: 'builtin:codex' }),
      thread('limit late', { standstill: 'limit', resumeAt: 900 }), thread('limit soon', { standstill: 'limit', resumeAt: 500 }),
      thread('read', said(80)), thread('new', { ...said(40), unread: 1 }), thread('older', said(30)),
      thread('put', { archived: true }), thread('old main', { archived: true, ...said(5) }), thread('of routine', { automation: { kind: 'routine', id: 'r' } as never }),
    ];
    const { needsYou, working, queued, done, archived } = threadSections(threads, []);
    expect([needsYou, working, queued, done, archived].map(ids)).toEqual([
      ['asks first', 'asks'], ['works'], ['waits 1', 'waits 2', 'limit soon', 'limit late'], ['new', 'read', 'older'], ['put', 'old main'],
    ]);
  });

  it('tidies up only what is read, at rest and older than a week', () => {
    const day = 24 * 60 * 60 * 1000;
    const threads = [thread('old', said(day)), thread('unread', { ...said(day), unread: 1 }), thread('fresh', said(4 * day)), thread('failed', { ...said(day), status: 'error', unseenFailure: 'provider' }), thread('works', { status: 'working', updatedAt: day })];
    expect(ids(oldThreads(threadSections(threads, []), 9 * day))).toEqual(['old']);
  });
});

describe('the results in the main chat', () => {
  const main = thread('main', { isMain: true, createdAt: 100 });
  const told = (...threads: ChatThread[]) => threadResults(main, [main, ...threads]).map((r) => (r.failed ? [r.threadId, r.at, 'failed'] : [r.threadId, r.at]));

  it('are the answers of the threads the user began with the same agent in the same project, the oldest first', () => {
    expect(told(
      thread('b', said(300)), thread('a', said(200)), thread('elsewhere', { ...said(200), projectId: 'q' }), thread('another', { ...said(200), agentRef: 'unimux:b' }), thread('put', { ...said(200), archived: true }),
      thread('asked by an agent', { ...said(200), spawn: { byThreadId: 'x', depth: 1, at: 1 } }), thread('routine', { ...said(200), automation: { kind: 'routine', id: 'r' } as never }), thread('group', { ...said(200), channelId: 'g' }),
    )).toEqual([['a', 200], ['b', 300]]);
    expect(threadResults(thread('t'), [thread('a', said(200))])).toEqual([]);
  });

  it('are none while a thread works, waits or has said nothing yet, nor what was there before the main chat', () => {
    expect(told(
      thread('works', { ...said(200), status: 'working' }), thread('asks', { ...said(200), status: 'needsYou', needsYou: true }), thread('queued', { ...said(200, 'user'), waitsForPlace: true }),
      thread('asked', said(200, 'user')), thread('old', said(50)), thread('branch', { ...said(200), createdAt: 250 }),
    )).toEqual([]);
  });

  it('tell of one that failed', () => {
    expect(told(thread('bad', { ...said(200, 'user'), status: 'error', updatedAt: 210, unseenFailure: undefined }))).toEqual([['bad', 210, 'failed']]);
    // The next start of the app has only the mark of what nobody saw; a limit passes by itself.
    expect(told(
      thread('restarted', { ...said(200), status: 'stopped', updatedAt: 220, unseenFailure: 'process-exited' }),
      thread('limit', { ...said(200), status: 'stopped', updatedAt: 230, unseenFailure: 'limit' }),
    )).toEqual([['restarted', 220, 'failed']]);
  });
});
