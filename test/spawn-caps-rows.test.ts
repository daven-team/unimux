// test/spawn-caps-rows.test.ts
// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { normalizeAgentModeSettings, type AgentModeCaps } from '../src/shared/chat';
import { axeViolations, blur, mount, typeInto, type Mounted } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const caps: AgentModeCaps = { perProject: 8, maxDepth: 2, perMinute: 6, perDay: 60 };
const ROWS = [
  ['capsPerProject', 'perProject', 1, 32],
  ['capsMaxDepth', 'maxDepth', 0, 2],
  ['capsPerMinute', 'perMinute', 1, 60],
  ['capsPerDay', 'perDay', 1, 1000],
] as const;

describe('spawn caps rows', { timeout: 60_000 }, () => {
  let React: any; let Rows: any; let SectionContext: any;
  let view: Mounted;
  const show = async (value: AgentModeCaps, onChange: (next: AgentModeCaps) => void) => {
    view = await mount(React.createElement(SectionContext.Provider, { value: 'agentMode' }, React.createElement(Rows, { value, onChange })));
  };
  const inputOf = (row: string) => view.container.querySelector(`[data-testid="settings-row-agentMode.${row}"] input`) as HTMLInputElement;

  beforeAll(async () => {
    Object.assign(window, { mc: { platform: 'win32' } });
    React = await import('react');
    ({ SpawnCapsRows: Rows } = await import(/* @vite-ignore */ `${src}routines/SpawnCapsRows`));
    ({ SettingsSectionContext: SectionContext } = await import(/* @vite-ignore */ `${src}components/SettingRow`));
  }, 60_000);
  afterEach(() => view.unmount());

  it('shows the four caps with their limits', async () => {
    await show(caps, () => {});
    for (const [row, key, min, max] of ROWS) {
      const input = inputOf(row);
      expect([input.value, input.getAttribute('aria-valuemin'), input.getAttribute('aria-valuemax')], row).toEqual([caps[key], min, max].map(String));
      // The normalizer keeps exactly what the field offers.
      expect([-1, 1e6].map((n) => normalizeAgentModeSettings({ caps: { ...caps, [key]: n } }).caps[key]), row).toEqual([min, max]);
    }
    expect(await axeViolations(view.container)).toEqual([]);
  });

  it('clamps through the normalizer', async () => {
    const onChange = vi.fn();
    const saved = { ...caps, maxDepth: 0, later: 'kept' };
    await show(saved, onChange);
    await typeInto(inputOf('capsMaxDepth'), '7');
    await blur(inputOf('capsMaxDepth'));
    expect(onChange).toHaveBeenLastCalledWith({ ...saved, maxDepth: 2 });
    await typeInto(inputOf('capsPerDay'), '0');
    await blur(inputOf('capsPerDay'));
    expect(onChange).toHaveBeenLastCalledWith({ ...saved, perDay: 1 });
  });
});
