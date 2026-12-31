// Who works for a chat, over every level (the same cases as unimux-chat/src/service/requests_tests.rs).
import { describe, expect, it } from 'vitest';
import type { ChatThread } from '../src/shared/chat';
import { busyHelpers, helperTree, isQueuedFor } from '../src/shared/helperTree';

type OwedKind = 'sending' | 'waiting' | 'working' | 'ended';
const root = (threadId: string) => ({ threadId, turnId: `${threadId}:1` });
const owes = (to: string, kind: OwedKind = 'working', of = 'me') => ({ to, batch: `${to}:1`, state: { kind }, root: root(of) });
const thread = (id: string, more: Partial<ChatThread> = {}): ChatThread => ({ id, agentRef: 'unimux:a', projectId: 'p', status: 'idle', createdAt: 1, archived: false, ...more }) as ChatThread;
const by = (byThreadId: string, more: Partial<ChatThread> = {}, at = 1): Partial<ChatThread> => ({ spawn: { byThreadId, depth: 1, at }, ...more });
const ids = (all: ChatThread[]) => helperTree('me', all).map(({ thread: { id } }) => id).sort();
const busy = (all: ChatThread[]) => busyHelpers('me', all).map(({ thread: { id } }) => id);

describe('who works for a chat', () => {
  it('has those it started and those that they started, and nobody of another chat', () => {
    const all = [thread('me'), thread('a', by('me')), thread('b', by('a')), thread('other'), thread('c', by('other')), thread('gone', by('me', { archived: true }))];
    expect(ids(all)).toEqual(['a', 'b']);
  });

  it('has a chat of the user while it has a message of the tree, but not what it does for others', () => {
    const all = [
      thread('me'), thread('a', by('me')), thread('mine', { talk: { owed: [owes('a')] } }),
      // The chat asked these: one for the tree, one for the user before, and one it started long ago.
      thread('x', { talk: { owed: [owes('mine')] } }), thread('y', { talk: { owed: [owes('mine', 'working', 'mine')] } }), thread('z', by('mine')),
    ];
    expect(ids(all)).toEqual(['a', 'mine', 'x']);
    expect(ids([...all.slice(0, 2), thread('mine', { talk: { owed: [owes('a', 'ended')] } })])).toEqual(['a']);
  });

  it('ends in a circle, and never has the chat itself', () => {
    const all = [thread('me', { talk: { owed: [owes('b')] } }), thread('a', by('me')), thread('b', by('a', { talk: { owed: [owes('me')] } }))];
    expect(ids(all)).toEqual(['a', 'b']);
  });

  it('shows only those with something to do, in the order they came, also below one that is done', () => {
    const all = [
      thread('me'), thread('late', by('me', { status: 'working' }, 5)), thread('done', by('me', {}, 1)), thread('deep', by('done', { status: 'needsYou' }, 3)),
      thread('waits', by('me', { waitsForPlace: true }, 4)), thread('mine', { status: 'working', createdAt: 2, talk: { owed: [owes('me', 'waiting')] } }),
    ];
    expect(busy(all)).toEqual(['mine', 'deep', 'waits', 'late']);
    expect(busyHelpers('me', all).filter(isQueuedFor).map((h) => h.thread.id)).toEqual(['mine']);
  });
});
