// test/settings-agent-mode.test.ts
// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AGENT_MODE_DEFAULTS, type AgentModeSettings } from '../src/shared/chat';
import { defaultState } from '../src/shared/state';
import type { Settings } from '../src/shared/types';
import { axeViolations, blur, mount, typeInto, type Mounted } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files (the registry loads them).
const src = '../src/renderer/src/';
const { AGENT_MODE_ROWS, AGENT_MODE_RANGES, setAgentModeField } = (await import(/* @vite-ignore */ `${src}agent/agentModeSettings`)) as {
  AGENT_MODE_ROWS: ReadonlyArray<{ id: string }>;
  AGENT_MODE_RANGES: Record<'maxLiveSessions' | 'idleStopMinutes' | 'approvalTimeoutMinutes' | 'archiveAfterDays', { min: number; max: number }>;
  setAgentModeField: <K extends keyof AgentModeSettings>(settings: Settings, key: K, value: AgentModeSettings[K]) => Settings;
};

describe('Settings > Tryb Agent', () => {
  it('declares its rows in order', () => {
    expect(AGENT_MODE_ROWS.map((r) => r.id)).toEqual(['defaultPermission', 'maxLiveSessions', 'idleStopMinutes', 'approvalTimeoutMinutes', 'archiveAfterDays', 'turnSteps', 'mediaSpace', 'claudeNotice', 'capsPerProject', 'capsMaxDepth', 'capsPerMinute', 'capsPerDay']);
  });
  it('clamps through the agent mode normalizer and never stores full access as default', () => {
    const s = defaultState('win32').settings;
    expect(setAgentModeField(s, 'idleStopMinutes', 500).agentMode?.idleStopMinutes).toBe(120);
    expect(setAgentModeField(s, 'maxLiveSessions', 0).agentMode?.maxLiveSessions).toBe(1);
    expect(setAgentModeField(s, 'defaultPermission', 'full' as never).agentMode?.defaultPermission).not.toBe('full');
  });
  it('offers exactly the ranges the normalizer keeps', () => {
    const s = defaultState('win32').settings;
    for (const [key, { min, max }] of Object.entries(AGENT_MODE_RANGES) as Array<[keyof typeof AGENT_MODE_RANGES, { min: number; max: number }]>) {
      expect(setAgentModeField(s, key, -1).agentMode?.[key], key).toBe(min);
      expect(setAgentModeField(s, key, 1e6).agentMode?.[key], key).toBe(max);
    }
  });
  it('changes one field and keeps the others, the open threads too', () => {
    const s = { ...defaultState('win32').settings, agentMode: { ...AGENT_MODE_DEFAULTS, maxLiveSessions: 3, openThreads: ['t1'] } };
    expect(setAgentModeField(s, 'archiveAfterDays', 0)).toEqual({ ...s, agentMode: { ...s.agentMode, archiveAfterDays: 0 } });
  });
});

describe('the section', { timeout: 60_000 }, () => {
  let React: any; let store: any; let Section: any; let SectionContext: any;
  let view: Mounted;
  const saved = (): Settings => store.getS().settings;
  const row = (id: string) => view.container.querySelector(`[data-settings-row="agentMode.${id}"]`) as HTMLElement;
  const numberOf = (id: string) => row(id).querySelector('input') as HTMLInputElement;
  const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });

  beforeAll(async () => {
    Object.assign(window, { mc: { platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined) } });
    React = await import('react');
    store = await import(/* @vite-ignore */ `${src}store`);
    ({ AgentModeSection: Section } = await import(/* @vite-ignore */ `${src}settings/sections/AgentModeSection`));
    ({ SettingsSectionContext: SectionContext } = await import(/* @vite-ignore */ `${src}components/SettingRow`));
  }, 60_000);
  beforeEach(async () => {
    store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en', agentMode: undefined, agentModeNoticeSeen: true } }));
    view = await mount(React.createElement(SectionContext.Provider, { value: 'agentMode' }, React.createElement(Section)));
  });
  afterEach(() => view.unmount());

  it('shows every declared row in order with the defaults and no accessibility errors', async () => {
    expect([...view.container.querySelectorAll('[data-settings-row]')].map((el) => el.getAttribute('data-settings-row')))
      .toEqual(AGENT_MODE_ROWS.map((r) => `agentMode.${r.id}`));
    expect(row('defaultPermission').querySelector('[aria-checked="true"]')?.textContent).toBe('Ask');
    expect(['maxLiveSessions', 'idleStopMinutes', 'approvalTimeoutMinutes', 'archiveAfterDays'].map((id) => numberOf(id).value)).toEqual(['6', '10', '30', '14']);
    expect(await axeViolations(view.container)).toEqual([]);
  });
  it('saves the permission and the numbers, clamped', async () => {
    expect([...row('defaultPermission').querySelectorAll('[role=radio]')].map((el) => el.textContent)).toEqual(['Ask', 'Auto in project']);
    await click(row('defaultPermission').querySelectorAll('[role=radio]')[1]);
    await typeInto(numberOf('maxLiveSessions'), '99');
    await blur(numberOf('maxLiveSessions'));
    await typeInto(numberOf('archiveAfterDays'), '0');
    await blur(numberOf('archiveAfterDays'));
    expect(saved().agentMode).toEqual({ ...AGENT_MODE_DEFAULTS, defaultPermission: 'auto', maxLiveSessions: 16, archiveAfterDays: 0 });
  });
  it('saves a limit of agents starting agents beside the other settings', async () => {
    await typeInto(numberOf('capsPerMinute'), '3');
    await blur(numberOf('capsPerMinute'));
    expect(saved().agentMode).toEqual({ ...AGENT_MODE_DEFAULTS, caps: { ...AGENT_MODE_DEFAULTS.caps, perMinute: 3 } });
  });
  it('brings the Claude notice back', async () => {
    const button = row('claudeNotice').querySelector('button')!;
    await click(button);
    expect(saved().agentModeNoticeSeen).toBeUndefined();
    expect(button.disabled).toBe(true);
  });
  it('folds the steps of a finished turn until the user wants them open', async () => {
    const { turnStepsOf } = await import('../src/shared/chat');
    const buttons = () => [...row('turnSteps').querySelectorAll('button')];
    expect(turnStepsOf(saved())).toBe('folded');
    expect(buttons().map((b) => b.textContent)).toEqual(['Folded', 'Open']);
    await click(buttons()[1]);
    expect(turnStepsOf(saved())).toBe('open');
    expect(turnStepsOf({ agentMode: { turnSteps: 'newer' } })).toBe('folded');
    // Another field of the section leaves it alone.
    expect(turnStepsOf(setAgentModeField(saved(), 'archiveAfterDays', 3))).toBe('open');
  });
});

describe('the registry entry', () => {
  it('is in the agents group behind the agentMode feature', async () => {
    const { SETTINGS_SECTIONS } = await import(/* @vite-ignore */ `${src}settings/registry`);
    const section = SETTINGS_SECTIONS.find((s: { id: string }) => s.id === 'agentMode');
    expect(section).toMatchObject({ titleKey: 'Tryb Agent', icon: 'chat', group: 'agents', feature: 'agentMode' });
    expect(section.rows).toEqual(AGENT_MODE_ROWS);
  });
});
