// test/settings-agent-mode.test.ts
// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AGENT_MODE_DEFAULTS, type AgentModeSettings } from '../src/shared/chat';
import { defaultState } from '../src/shared/state';
import type { Settings } from '../src/shared/types';
import { axeViolations, mount, type Mounted } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files (the registry loads them).
const src = '../src/renderer/src/';
const { AGENT_MODE_RANGES, setAgentModeField } = (await import(/* @vite-ignore */ `${src}agent/agentModeSettings`)) as {
  AGENT_MODE_RANGES: Record<'maxLiveSessions' | 'idleStopMinutes' | 'approvalTimeoutMinutes' | 'archiveAfterDays', { min: number; max: number }>;
  setAgentModeField: <K extends keyof AgentModeSettings>(settings: Settings, key: K, value: AgentModeSettings[K]) => Settings;
};

describe('the settings of the chats', () => {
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

describe('Settings > Czaty', { timeout: 60_000 }, () => {
  let React: any; let store: any; let Section: any; let SectionContext: any;
  let view: Mounted;
  const saved = (): Settings => store.getS().settings;
  const radios = (id: string) => [...view.container.querySelectorAll<HTMLElement>(`[data-settings-row="chat.${id}"] [role=radio]`)];
  const picked = (id: string) => radios(id).find((el) => el.getAttribute('aria-checked') === 'true')?.textContent;
  const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });

  beforeAll(async () => {
    Object.assign(window, { mc: { platform: 'win32', chat: { consents: async () => [] }, on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined) } });
    React = await import('react');
    store = await import(/* @vite-ignore */ `${src}store`);
    ({ ChatSection: Section } = await import(/* @vite-ignore */ `${src}settings/sections/ChatSection`));
    ({ SettingsSectionContext: SectionContext } = await import(/* @vite-ignore */ `${src}components/SettingRow`));
  }, 60_000);
  beforeEach(async () => {
    store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en', agentMode: undefined } }));
    view = await mount(React.createElement(SectionContext.Provider, { value: 'chat' }, React.createElement(Section)));
  });
  afterEach(() => view.unmount());

  it('the choices with the defaults, the remembered permissions and no accessibility errors', async () => {
    expect([...view.container.querySelectorAll('[data-settings-row]')].map((el) => el.getAttribute('data-settings-row'))).toEqual(['chat.send-key', 'chat.defaultPermission', 'chat.consents', 'chat.turnSteps', 'chat.firstSteps']);
    expect(['send-key', 'defaultPermission', 'turnSteps'].map(picked)).toEqual(['Enter', 'Auto', 'Folded']);
    expect(await axeViolations(view.container)).toEqual([]);
  });
  it('saves each of them beside the others; the default key takes its value away again', async () => {
    await click(radios('send-key')[1]);
    expect(saved().agentMode?.sendKey).toBe('modEnter');
    expect(picked('send-key')).toBe('Ctrl+Enter');
    await click(radios('defaultPermission')[0]);
    await click(radios('turnSteps')[1]);
    expect(saved().agentMode).toMatchObject({ ...AGENT_MODE_DEFAULTS, sendKey: 'modEnter', defaultPermission: 'ask', permissionChosen: true, turnSteps: 'open' });
    await click(radios('send-key')[0]);
    expect(saved().agentMode?.sendKey).toBeUndefined();
  });
  it('offers the first steps until the user turns them off', async () => {
    const { firstStepsOf } = await import('../src/shared/chat');
    const first = view.container.querySelector('[data-settings-row="chat.firstSteps"] [role=switch]')!;
    expect(first.getAttribute('aria-checked')).toBe('true');
    await click(first);
    expect(firstStepsOf(saved())).toBe(false);
    await click(first);
    expect(firstStepsOf(saved())).toBe(true);
  });
  it('folds the steps of a finished turn until the user wants them open', async () => {
    const { turnStepsOf } = await import('../src/shared/chat');
    expect(turnStepsOf({ agentMode: { turnSteps: 'newer' } })).toBe('folded');
    // Another field leaves the choice alone.
    await click(radios('turnSteps')[1]);
    expect(turnStepsOf(setAgentModeField(saved(), 'archiveAfterDays', 3))).toBe('open');
  });
});

describe('the key that sends', () => {
  it('is Enter without Shift, or the one with Ctrl, on a Mac with Cmd', async () => {
    const { isSending, sendKeyText } = await import(/* @vite-ignore */ `${src}agent/sendKey`);
    const key = (over: object = {}) => ({ ctrlKey: false, metaKey: false, shiftKey: false, ...over });
    expect([isSending(key(), undefined), isSending(key({ shiftKey: true }), undefined)]).toEqual([true, false]);
    expect([isSending(key(), 'modEnter'), isSending(key({ ctrlKey: true }), 'modEnter'), isSending(key({ metaKey: true }), 'modEnter')]).toEqual([false, true, false]);
    expect([sendKeyText(undefined), sendKeyText('modEnter')]).toEqual(['Enter', 'Ctrl+Enter']);
    const { mc } = window as any;
    Object.assign(window, { mc: { ...mc, platform: 'darwin' } });
    expect([isSending(key({ ctrlKey: true }), 'modEnter'), isSending(key({ metaKey: true }), 'modEnter')]).toEqual([false, true]);
    Object.assign(window, { mc });
  });
});
