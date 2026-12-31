// @vitest-environment jsdom
// The browser beside a chat: what the renderer has of it while it is switched off, and its tab when it is on. What an agent may do
// there is decided and tested in Rust (unimux-app src/browser, unimux-browser).
import { createElement } from 'react';
import { beforeAll, expect, it } from 'vitest';
import { browserAllowed } from '../src/shared/browser';
import { browserMessages } from '../src/shared/browserMessages';
import { messages } from '../src/shared/messages';
import { defaultState, normalizeState } from '../src/shared/state';
import { axeViolations, mount } from './helpers/dom';

const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
let store: any; let features: any; let frame: any; let registry: any;

const turn = async (agentBrowser: boolean | undefined) => {
  (window as any).mc.features = async () => (agentBrowser === undefined ? {} : { agentBrowser });
  await features.loadFeatures();
};

beforeAll(async () => {
  Object.assign(window, { mc: { platform: 'win32', on: () => () => undefined, isDetached: false } });
  store = await load('store');
  features = await load('features');
  frame = await load('shell/rightPanelStore');
  registry = await load('shell/rightRegistry');
  const state = defaultState();
  store.useStore.setState((old: any) => ({ s: { ...old.s, ...state, settings: { ...state.settings, language: 'pl', appMode: 'agent' } } }));
});

it('the setting is stored only when it is off', () => {
  const read = (agentBrowser: unknown) => normalizeState({ ...defaultState(), settings: { ...defaultState().settings, agentBrowser } })!.settings;
  expect(read(false).agentBrowser).toBe(false);
  for (const on of [true, undefined, 'no', 0]) expect(JSON.stringify(read(on))).not.toContain('agentBrowser');
  expect([undefined, true, false].map((agentBrowser) => browserAllowed({ agentBrowser }))).toEqual([true, true, false]);
});

it('every text of it is in the messages of the app', () => {
  expect(Object.keys(browserMessages).filter((key) => !Object.hasOwn(messages, key))).toEqual([]);
});

it('a chat has the tab only with the switch, which is off by itself', async () => {
  const tabs = () => frame.frameNow().view.tabs;
  frame.setChatOpen(true, 't1');
  await turn(undefined);
  expect(tabs()).toContain('agent');
  expect(tabs()).not.toContain('browser');
  await turn(true);
  expect(tabs()).toContain('browser');
  frame.setChatOpen(false);
  expect(tabs()).not.toContain('browser');
  await turn(false);
});

it('the empty panel says what it is for', async () => {
  const { default: Panel } = await registry.RIGHT_TABS.browser.load();
  const view = await mount(createElement(Panel));
  expect(view.container.querySelector('svg')).not.toBeNull();
  expect(view.container.textContent).toContain('Przeglądarka');
  expect(await axeViolations(view.container)).toEqual([]);
  await view.unmount();
});
