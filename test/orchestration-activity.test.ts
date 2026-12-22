import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('spawn activity labels', () => {
  it('labels every spawn action', () => {
    const src = readFileSync('src/renderer/src/components/AutomationPanel.tsx', 'utf8');
    for (const action of ['agent_spawn', 'agent_spawn_refused', 'agent_spawn_denied', 'agents_stopped']) expect(src).toContain(`${action}:`);
  });
});
