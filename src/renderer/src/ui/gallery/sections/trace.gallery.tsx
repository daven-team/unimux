// Gallery: trace. The steps of a turn on an axis of time, at the width of the dialog and in a narrow one.
import type { TraceStep, TurnTrace } from '../../../../../shared/chatTrace';
import { TraceTable } from '../../../agent/trace/TraceDialog';
import type { GallerySection } from '../types';

const step = (id: string, kind: TraceStep['kind'], label: string, startedAt: number, endedAt: number | null, more: Partial<TraceStep> = {}): TraceStep => ({ id, kind, label, startedAt, endedAt, itemId: id, ...more });
const model = (id: string, from: number, to: number): TraceStep => step(id, 'model', '', from, to, { itemId: undefined, estimated: true });

const over: TurnTrace = {
  turnId: 't:1', startedAt: 0, endedAt: 186_200, tools: 5, errors: 1, costUsd: 0.42, slowest: 'ask',
  tokens: { inputUncached: 12_000, inputCached: 30_000, cacheWrite5m: null, cacheWrite1h: null, output: 1400, reasoning: null },
  steps: [
    model('m0', 0, 3200),
    step('think', 'thinking', 'First I look where the prices are and who reads them', 3200, 9100),
    step('read', 'tool', 'Read src/shop/prices.ts', 9100, 9400),
    step('grep', 'tool', 'Grep "priceOf" src', 9200, 11_200),
    model('m1', 11_200, 17_000),
    step('test', 'tool', 'npm test -- --run cart prices checkout', 17_000, 58_200, { failed: true, error: 'FAIL cart.test.ts > sums the prices: expected 12.30 to be 12.31' }),
    step('agent', 'agent', 'Prüferin: check the rounding in the cart', 64_000, 91_000),
    step('ask', 'waiting', 'git push origin spring', 128_000, 176_000, { itemId: undefined }),
    step('push', 'tool', 'git push origin spring', 176_000, 179_000),
    step('answer', 'answer', 'Done. The prices are in prices.ts.', 181_000, 186_000),
  ],
};
const running: TurnTrace = { turnId: 't:2', startedAt: 0, endedAt: null, tools: 1, errors: 0, steps: [model('m', 0, 700), step('run', 'tool', 'npm run build', 700, null)] };
const noop = () => {};

export const section: GallerySection = {
  id: 'trace',
  title: 'Trace of a turn',
  render: () => (
    <div style={{ display: 'grid', gap: 'var(--space-8)' }}>
      <div style={{ width: 858 }}><TraceTable trace={over} readAt={0} onJump={noop} /></div>
      <div style={{ width: 420 }}><TraceTable trace={over} readAt={0} onJump={noop} /></div>
      <div style={{ width: 858 }}><TraceTable trace={running} readAt={4300} onJump={noop} /></div>
    </div>
  ),
};
