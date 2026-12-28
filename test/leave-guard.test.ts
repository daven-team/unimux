// @vitest-environment jsdom
// Nothing typed is lost with a detail of the right panel or with the form of a new thing: the same question before another one
// takes its place, before its tab closes, before the app quits, and an update waits for it.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, typeInto, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/features', () => ({ featureOn: () => true, useFeature: () => true, featureFlags: () => ({}), useFeatureFlags: () => ({}), loadFeatures: async () => undefined }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }), statusLog: { size: 0 } }));

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
const guards: boolean[] = [];
let h: any; let store: any; let files: any; let right: any; let forms: any; let values: any; let strip: any; let updates: any; let RightPanel: any; let FormHost: any; let WorkspaceTabs: any;
let mounted: Mounted | null = null;

beforeAll(async () => {
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const known: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined),
    setQuitGuard: (isAsking: boolean) => { guards.push(isAsking); }, updateBusy: async () => ({ swap: false, login: false }),
  };
  vi.stubGlobal('mc', new Proxy(known, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  h = (await import('react')).createElement;
  store = await load('store');
  files = await load('files');
  right = await load('shell/rightPanelStore');
  forms = await load('shell/formStore');
  values = await load('db/valueViewer');
  strip = await load('workspaceStrip');
  updates = await load('updateGuard');
  ({ RightPanel } = await load('shell/RightPanel'));
  ({ FormHost } = await load('shell/FormHost'));
  ({ WorkspaceTabs } = await load('components/TitleBar'));
  (await load('closeGuard')).initQuitGuard();
}, 120000);

const run = (change: () => unknown) => act(async () => { await change(); });
const get = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);
const question = () => store.getUi().dialog;
const answer = (value: string | null) => run(() => question().onChoose(value));
const doc = (id: string) => ({ id, projectId: 'p', name: id, relativePath: id, text: '', savedText: '', kind: 'text' });
const applied = vi.fn();
const open = (id: string, title = 'note') => run(() => { void values.openValue(id, { title, kind: 'text', typeName: 'text', value: 'old', onApply: applied }); });
const text = () => document.querySelector<HTMLTextAreaElement>('.db-value textarea');
const detail = () => right.frameNow().view.detail?.title ?? null;

beforeEach(async () => {
  applied.mockClear();
  store.setUi({ dialog: null, settingsActive: false, railView: null });
  store.useStore.setState((st: any) => ({ s: { ...st.s, libraryOpen: false, activeProjectId: 'p', projects: [{ id: 'p', name: 'P', path: 'C:/p', color: '#888', tabs: [], activeTabId: null, archive: [] }], settings: { ...st.s.settings, language: 'en', appMode: 'cli' } } }));
  files.useFileStore.setState({ documents: [doc('a'), doc('b')], activeFileId: 'a' });
  right.useRightPanel.setState({ tab: null, details: {}, hidden: null, available: 1400, last: 'right' });
  mounted = await mount(h('div', null, h(WorkspaceTabs), h(FormHost, { active: true }), h(RightPanel)));
});
afterEach(async () => { await run(() => files.useFileStore.setState({ documents: [], activeFileId: null })); await mounted?.unmount(); mounted = null; });

describe('a value with a typed text', () => {
  beforeEach(async () => {
    await open('a');
    await vi.waitFor(() => expect(text()).not.toBeNull(), { timeout: 20_000 });
  });

  it('gives way to another one at once while nothing was typed', async () => {
    await open('a', 'other');
    expect([question(), detail(), text()!.value]).toEqual([null, 'other', 'old']);
  });

  it('is asked about before another one takes its place, and before a tab of the panel does', async () => {
    await typeInto(text()!, 'typed');
    await open('a', 'other');
    expect(question().title).toBe('Discard unsaved changes?');
    await answer(null);
    expect([detail(), text()!.value]).toEqual(['note', 'typed']);
    await run(() => right.openRight('library'));
    await answer(null);
    expect([detail(), store.getS().libraryOpen]).toEqual(['note', false]);
    await run(() => right.openRight('library'));
    await answer('yes');
    expect([detail(), right.frameNow().view.tab]).toEqual([null, 'library']);
  });

  it('is put away and back by the button of the panel, with its text and without a question', async () => {
    await typeInto(text()!, 'typed');
    await run(() => right.toggleRightPanel());
    expect([question(), right.frameNow().right, get('right-panel')]).toEqual([null, 0, null]);
    expect(guards.at(-1)).toBe(true);
    await run(() => right.toggleRightPanel());
    expect([question(), detail(), text()!.value]).toEqual([null, 'note', 'typed']);
    // The question about a text that is put away shows it first.
    await run(() => right.toggleRightPanel());
    await run(() => right.openRight('library'));
    expect([question().title, right.frameNow().right > 0]).toEqual(['Discard unsaved changes?', true]);
    await answer(null);
  });

  it('closes alone with the way back, and the Library under it stays open', async () => {
    await run(() => right.openRight('library'));
    await open('a');
    expect([detail(), store.getS().libraryOpen]).toEqual(['note', true]);
    expect(get('right-panel-close'), 'one button for one thing').toBeNull();
    await run(() => get('right-panel-back')!.click());
    expect([detail(), right.frameNow().view.tab, store.getS().libraryOpen]).toEqual([null, 'library', true]);
    // Put away, it is not open at the next start, but the button brings it back; a value opened instead comes alone.
    await run(() => right.toggleRightPanel());
    expect([right.frameNow().right, store.getS().libraryOpen]).toEqual([0, false]);
    await run(() => right.toggleRightPanel());
    expect([right.frameNow().view.tab, store.getS().libraryOpen]).toEqual(['library', true]);
    await run(() => right.toggleRightPanel());
    await open('a');
    await run(() => get('right-panel-close')!.click());
    expect([right.frameNow().right, store.getS().libraryOpen]).toEqual([0, false]);
  });

  it('waits with its text while another tab is in front', async () => {
    await typeInto(text()!, 'typed');
    await run(() => files.useFileStore.setState({ activeFileId: 'b' }));
    expect([detail(), get('right-panel')]).toEqual([null, null]);
    await run(() => files.useFileStore.setState({ activeFileId: 'a' }));
    expect([detail(), text()!.value]).toEqual(['note', 'typed']);
  });

  it('is asked about before its tab closes', async () => {
    await typeInto(text()!, 'typed');
    let closing = files.closeFile('a');
    expect(question()).not.toBeNull();
    await answer(null);
    expect([await closing, detail()]).toEqual([false, 'note']);
    closing = files.closeFile('a');
    await answer('yes');
    expect([await closing, detail()]).toEqual([true, null]);
  });

  it('is asked about before its tab moves to another window', async () => {
    const { tabHandoff } = await load('detach');
    const table = { ...doc('a'), db: { kind: 'table', connectionId: 'c', schema: 's', table: 't' } };
    await typeInto(text()!, 'typed');
    let moving = tabHandoff(table);
    await run(() => undefined);
    await answer(null);
    expect([await moving, detail()]).toEqual([false, 'note']);
    moving = tabHandoff(table);
    await run(() => undefined);
    await answer('yes');
    expect([await moving, detail()]).toEqual([expect.objectContaining({ handoff: 'tab', fileId: 'a' }), null]);
  });

  it('is told about when its tab went away on its own', async () => {
    await typeInto(text()!, 'typed');
    await run(() => files.useFileStore.setState({ documents: [doc('b')], activeFileId: 'b' }));
    expect(right.useRightPanel.getState().details).toEqual({});
    const { toastRows } = await load('ui/Toast');
    expect(toastRows().map((row: any) => row.text)).toContain('The tab is gone, and the unsaved text with it.');
  });

  it('keeps the app and an update from ending without a question, until it was taken over', async () => {
    expect(guards.at(-1) ?? false).toBe(false);
    await typeInto(text()!, 'typed');
    expect(guards.at(-1)).toBe(true);
    expect(await updates.currentUpdateWork()).toMatchObject({ saving: 0, typed: ['Unsaved value: note in a'] });
    await run(() => document.querySelector<HTMLElement>('[data-action="viewer-apply"]')!.click());
    expect([applied.mock.calls, question(), detail(), guards.at(-1)]).toEqual([[['typed']], null, null, false]);
  });

  it('goes with the result it came from when a new run replaces that', async () => {
    await run(() => { void values.openValue('a', { title: 'cell', kind: 'text', typeName: 'text', value: 'x' }, { source: 'q1:0' }); });
    await run(() => values.dropStaleValue('a', ['q1:0', 'q1:1']));
    expect(detail()).toBe('cell');
    await run(() => values.dropStaleValue('a', ['q2:0']));
    expect([detail(), values.useOpenValues.getState()]).toEqual([null, {}]);
  });

  it('has a panel that a screen reader can read, and takes the place of the work when asked', async () => {
    expect(await axeViolations(get('right-panel')!)).toEqual([]);
    // What it does next is its name: a pressed state would say the opposite.
    expect(get('right-panel-grow')!.hasAttribute('aria-pressed')).toBe(false);
    await run(() => get('right-panel-grow')!.click());
    expect([right.frameNow().over, right.frameNow().right > 900, get('right-panel-grow')!.getAttribute('aria-label')]).toEqual([true, true, 'Smaller']);
    await run(() => get('right-panel-grow')!.click());
    expect(right.frameNow().over).toBe(false);
  });
});

describe('the form of a new thing', () => {
  const tab = () => get('workspace-tab-form:sshHost');

  it('is a tab at the end of the strip, one of each kind, and never in the stored order', async () => {
    await run(() => { forms.openNewForm('sshHost'); forms.openNewForm('sshHost'); });
    expect([right.frameNow().surface, tab()!.getAttribute('aria-selected'), get('new-form-sshHost')!.hidden]).toEqual(['form', 'true', false]);
    expect(document.querySelectorAll('[data-kind="form"]')).toHaveLength(1);
    expect(strip.currentStrip()).toMatchObject({ active: 'form:sshHost' });
    expect(strip.currentStrip().shown.at(-1)).toBe('form:sshHost');
    expect(JSON.stringify(store.getS().workspaceOrder ?? [])).not.toContain('form:');
    // Another tab in front keeps it open.
    await run(() => files.activateFile('b'));
    expect([right.frameNow().surface, tab() !== null, get('new-form-sshHost')!.hidden]).toEqual(['file', true, true]);
    await run(() => forms.dropForm('sshHost'));
    expect(tab()).toBeNull();
  });

  it('asks before it is closed with something typed', async () => {
    await run(() => { forms.openNewForm('sshHost'); forms.setFormDirty('sshHost', true); });
    expect(guards.at(-1)).toBe(true);
    await run(() => { strip.closeWorkspaceKey('form:sshHost'); });
    await answer(null);
    expect(tab()).not.toBeNull();
    await run(() => { strip.closeWorkspaceKey('form:sshHost'); });
    await answer('yes');
    expect([tab(), guards.at(-1), right.frameNow().surface]).toEqual([null, false, 'file']);
  });
});
