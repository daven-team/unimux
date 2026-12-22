import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatThread, PersistedEvent } from '../src/shared/chat';
import { isThreadEvent } from '../src/shared/chatEvents';
import { applyPage, createThreadModel, rowsOf } from '../src/renderer/src/agent/threadModel';
// @ts-expect-error plain ESM script without type declarations
import { seedState, seedThread } from '../scripts/chat-seed.mjs';

let dataDir: string;
beforeEach(() => { dataDir = mkdtempSync(join(tmpdir(), 'unimux-chat-seed-')); });
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

const eventsOf = (id: string): PersistedEvent[] =>
  readFileSync(join(dataDir, 'chat', 'threads', `${id}.jsonl`), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const threads = (): ChatThread[] => JSON.parse(readFileSync(join(dataDir, 'chat', 'threads.json'), 'utf8')).threads;

describe('chat seed', () => {
  it('writes a log the chat can read', () => {
    const { projectId } = seedState(dataDir, { projectPath: '/p' });
    seedThread(dataDir, { threadId: 't1', projectId, cwd: '/p', items: 20 });
    const events = eventsOf('t1');
    expect(events.every(({ event }) => isThreadEvent(event))).toBe(true);
    expect(events.map(({ seq }) => seq)).toEqual(events.map((_, i) => i + 1));
    const model = applyPage(createThreadModel('t1'), { threadId: 't1', events, cursor: null, hasOlder: false }, 'tail');
    const kinds = rowsOf(model).map((row) => row.kind);
    expect(kinds.filter((kind) => kind !== 'turnFooter')).toEqual(Array.from({ length: 20 }, (_, i) => (i % 2 ? 'assistant' : 'user')));
    expect(events.filter(({ event }) => event.type === 'itemCompleted' && 'text' in event.item && event.item.text.includes('```'))).toHaveLength(2);
  });

  it('keeps the threads that are there', () => {
    seedThread(dataDir, { threadId: 't1', projectId: 'p', cwd: '/p', items: 2 });
    seedThread(dataDir, { threadId: 't2', projectId: 'p', cwd: '/p', items: 2, provider: 'codex', sessionId: 's' });
    expect(threads().map(({ id, agentRef, providerSessionId }) => [id, agentRef, providerSessionId])).toEqual([
      ['t1', 'builtin:claude', undefined], ['t2', 'builtin:codex', 's'],
    ]);
  });
});
