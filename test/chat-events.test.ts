// The TS mirror of the normalized chat event model (src/shared/chatEvents.ts) against the fixture the Rust side round-trips.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isThreadEvent, THREAD_EVENT_TYPES } from '../src/shared/chatEvents';

const fixture = JSON.parse(readFileSync(join(__dirname, 'fixtures/chat-events/all-variants.json'), 'utf8')) as { type: string }[];

describe('chat event mirror', () => {
  it('accepts every fixture element', () => {
    for (const e of fixture) expect(isThreadEvent(e), JSON.stringify(e)).toBe(true);
  });
  it('covers every event type', () => {
    expect(new Set(fixture.map((e) => e.type))).toEqual(new Set(THREAD_EVENT_TYPES));
    expect(THREAD_EVENT_TYPES).toHaveLength(19);
  });
  it('rejects unknown types and missing fields', () => {
    expect(isThreadEvent({ type: 'bogus' })).toBe(false);
    expect(isThreadEvent({ type: 'textDelta', itemId: 'x' })).toBe(false);
    expect(isThreadEvent({ type: 'activity', activity: {} })).toBe(false);
    expect(isThreadEvent(null)).toBe(false);
  });
});
