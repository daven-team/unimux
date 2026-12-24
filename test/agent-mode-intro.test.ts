// @vitest-environment jsdom
// The card that introduces Agent mode once (shell/AgentModeIntro.tsx): its way to the notes of the release.
import { act } from 'react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { axeViolations, mount, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/features', () => ({ featureOn: () => true, useFeature: () => true, featureFlags: () => ({}), useFeatureFlags: () => ({}), loadFeatures: async () => undefined }));

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const load = (file: string) => import(/* @vite-ignore */ `${src}${file}`);
let h: any; let store: any; let AgentModeIntro: any;
let mounted: Mounted | null = null;

beforeAll(async () => {
  const answers: Record<string, unknown> = { platform: 'win32', on: () => () => undefined, loadSnapshot: () => new Promise(() => undefined), applyStateEdit: () => new Promise(() => undefined) };
  vi.stubGlobal('mc', new Proxy(answers, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  h = (await import('react')).createElement;
  store = await load('store');
  ({ AgentModeIntro } = await load('shell/AgentModeIntro'));
}, 60000);
afterEach(async () => { await act(async () => store.setUi({ modal: null })); await mounted?.unmount(); });

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

it('opens the notes of the release and is still there afterwards', async () => {
  store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'pl', appMode: 'cli', agentModeIntroDismissed: undefined } }));
  mounted = await mount(h(AgentModeIntro, { anchor: document.body }));
  expect(await axeViolations(q('mode-intro')!)).toEqual([]);
  expect(q('mode-intro-news')!.textContent).toBe('Co nowego');
  await act(async () => { q('mode-intro-news')!.click(); });
  expect(store.getUi().modal).toEqual({ kind: 'changelog' });
  expect(store.getS().settings.agentModeIntroDismissed).toBeUndefined();
  expect(q('mode-intro')).not.toBeNull();
});
