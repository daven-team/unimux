import { describe, expect, it } from 'vitest';
import { createMcApi } from '../src/renderer/src/bridge/mcApi';

describe('window.mc.chat', () => {
  it('maps methods to the contract channels', async () => {
    const calls: unknown[][] = [];
    const t = { invoke: (...a: unknown[]) => { calls.push(['invoke', ...a]); return Promise.resolve(null); }, send: (...a: unknown[]) => { calls.push(['send', ...a]); }, on: () => () => {} };
    const mc = createMcApi(t as never);
    await mc.chat.setQueue('t1', []);
    await mc.chat.sendQueued('t1', 'm1');
    await mc.chat.answerQuestion('t1', 'i1', { a: ['x', 'y'] });
    await mc.chat.read('t1', null);
    mc.chat.visible(null);
    expect(calls).toEqual([['invoke', 'chat:queue', 't1', []], ['invoke', 'chat:sendQueued', 't1', 'm1'], ['invoke', 'chat:question:answer', 't1', 'i1', { a: ['x', 'y'] }], ['invoke', 'chat:read', 't1', null], ['send', 'chat:visible', null]]);
  });
});
