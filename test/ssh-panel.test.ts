// @vitest-environment jsdom
// The SSH tool on the left: hosts as rows in groups beside the grid, keys and identities behind the second word, their details in the right panel.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }), statusLog: { size: 0 } }));
const did = vi.hoisted(() => ({ connect: vi.fn(async () => true), grid: vi.fn(async () => undefined), sftp: vi.fn(), remove: vi.fn() }));
vi.mock('../src/renderer/src/ssh', async (original) => ({ ...await original<any>(), openHostInCell: did.connect, openHostsAsGrid: did.grid, confirmRemoveSshHost: did.remove }));
vi.mock('../src/renderer/src/sftp', async (original) => ({ ...await original<any>(), openSftp: did.sftp }));

const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
let h: any; let store: any; let ssh: any; let detail: any; let right: any; let forms: any; let panel: any; let reveal: (row: string) => void; let Screen: any;
let mounted: Mounted;
beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const known: Record<string, unknown> = { platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined),
    ssh: { knownHosts: async () => [{ id: 'k1', display: 'web-1.lan', keyType: 'ssh-ed25519', fingerprint: 'SHA256:aaa', addedAt: 1 }], storageStatus: async () => ({}) } };
  vi.stubGlobal('mc', new Proxy(known, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  store = await load('store');
  ssh = (await load('sshStore')).useSshStore;
  detail = (await load('sshDetails')).useSshDetail;
  right = await load('shell/rightPanelStore');
  forms = (await load('shell/formStore')).useForms;
  ({ useSshPanel: panel, revealInSshPanel: reveal } = await load('components/ssh/panelRows'));
  Element.prototype.scrollIntoView = () => undefined; // jsdom has none
  if (!globalThis.CSS?.escape) vi.stubGlobal('CSS', { escape: (text: string) => text });
  const { SshPanel } = await load('components/ssh/SshPanel');
  const { SshPanelActions } = await load('components/ssh/SshPanelActions');
  const { RightPanel } = await load('shell/RightPanel');
  const { ContextMenuHost } = await load('ui');
  // Loaded on demand in the app: here they are at hand, so no test waits for them.
  for (const file of ['HostForms', 'KeyDetail', 'IdentityForms', 'KnownHostsDetail']) await load(`components/ssh/${file}`);
  h = (await import('react')).createElement;
  Screen = () => h('div', null, h('div', { id: 'head' }, h(SshPanelActions)), h(SshPanel), h(RightPanel), h(ContextMenuHost));
}, 120000);

const HOST = { port: 22, username: 'alice', createdAt: 1, updatedAt: 1 };
const HOSTS = [
  { ...HOST, id: 'w1', label: 'web-1', address: '10.0.0.4', group: 'production', color: '#3b82f6' }, { ...HOST, id: 'w2', label: 'web-2', address: '10.0.0.5', group: 'production' },
  { ...HOST, id: 'pi', label: 'pi', address: 'pi.lan' },
];
const KEY = { id: 'k', label: 'laptop', type: 'ssh-ed25519', bits: 256, fingerprint: 'SHA256:kkk', comment: 'alice@laptop', publicKey: 'ssh-ed25519 AAAA', encrypted: false, passphraseSaved: false, locked: false, ephemeral: false, createdAt: 1 };
const vault = (patch = {}) => ({ storage: 'dpapi', keys: [KEY], savedPasswords: [], lockedPasswords: [], savedIdentityPasswords: [], lockedIdentityPasswords: [], readOnly: false, ...patch });
beforeEach(async () => {
  localStorage.clear();
  for (const f of Object.values(did)) f.mockClear();
  store.setUi({ dialog: null, settingsActive: false, railView: null });
  store.useStore.setState((st: any) => ({ ready: true, s: { ...st.s, settings: { ...st.s.settings, language: 'pl' }, libraryOpen: false, projects: [], sshHosts: HOSTS, sshIdentities: [{ id: 'i', label: 'Deploy', username: 'deploy', createdAt: 1, updatedAt: 1 }] } }));
  ssh.setState({ section: 'hosts', vault: vault(), sessions: {} });
  detail.setState({ open: null });
  panel.setState({ picked: null, isByKey: false, query: '', chosen: [], folded: [] });
  forms.setState({ open: [], front: null });
  right.useRightPanel.setState({ available: 1400, last: 'right', tab: null, details: {} });
  mounted = await mount(h(Screen));
});
afterEach(() => mounted.unmount());

const $ = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (el: HTMLElement | null, init: MouseEventInit = {}) => act(async () => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, ...init })); });
const fire = (el: HTMLElement | null, type: string) => act(async () => { el!.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true })); });
const rows = () => [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')].map((el) => el.querySelector('.ui-tree-row__name')!.textContent);
const marked = () => [...document.querySelectorAll<HTMLElement>('[role="treeitem"][aria-selected="true"]')].map((el) => el.querySelector('.ui-tree-row__name')!.textContent);
const menu = () => [...document.querySelectorAll<HTMLElement>('.ui-menu__item')].map((el) => el.textContent);
const choose = (text: string) => click([...document.querySelectorAll<HTMLElement>('.ui-menu__item')].find((el) => el.textContent === text)!);

describe('without the encryption of the system', () => {
  it('says in the open, in one sentence, why nothing is kept', async () => {
    await act(async () => ssh.setState({ vault: vault({ storage: 'unavailable' }) }));
    expect($('ssh-banner-warn')!.textContent).toBe('Bez szyfrowania systemu unimux pamięta klucze i hasła tylko do zakończenia.');
    expect($('ssh-banner-warn')!.closest('[title]')).toBeNull();
  });
});

describe('hosts', () => {
  it('are rows of two lines under their groups, with the state of their connection', async () => {
    expect(rows()).toEqual(['production', 'web-1', 'web-2', 'Bez grupy', 'pi']);
    const row = $('ssh-tile-w1')!;
    expect([row.querySelector('.ui-tree-row__second')!.textContent, row.classList.contains('ui-tree-row--two')]).toEqual(['alice@10.0.0.4', true]);
    expect($('ssh-state')).toBeNull();
    await act(async () => {
      store.useStore.setState((st: any) => ({ s: { ...st.s, projects: [{ id: 'p', name: 'p', path: 'C:/p', color: '#888', archive: [], activeTabId: 't', tabs: [{ id: 't', name: 't', cells: [{ id: 'c', ssh: { hostId: 'w1' } }] }] }] } }));
      ssh.setState({ sessions: { c: { cellId: 'c', hostId: 'w1', phase: 'connected', since: 0 } } });
    });
    expect([$('ssh-state')!.dataset.state, $('ssh-tile-w1')!.getAttribute('aria-label')]).toEqual(['connected', 'web-1, alice@10.0.0.4, połączono']);
    expect(await axeViolations($('ssh-panel')!)).toEqual([]);
  });

  it('a click picks one, a double click connects a cell of the grid, and nothing opens on the right', async () => {
    await click($('ssh-tile-w1'));
    expect([marked(), did.connect.mock.calls, detail.getState().open]).toEqual([['web-1'], [], null]);
    await fire($('ssh-tile-w1'), 'dblclick');
    expect(did.connect.mock.calls).toEqual([['w1', 'cell']]);
  });

  it('several picked with Ctrl open as a grid from the foot', async () => {
    await click($('ssh-tile-w1'));
    expect($('ssh-panel-selection')).toBeNull();
    await click($('ssh-tile-pi'), { ctrlKey: true });
    expect([marked(), $('ssh-panel-selection')!.textContent]).toEqual([['web-1', 'pi'], '2 zaznaczoneOtwórz siatkę']);
    await click($('ssh-open-grid'));
    expect([did.grid.mock.calls, $('ssh-panel-selection')]).toEqual([[[['w1', 'pi']]], null]);
  });

  it('opens a group as a grid, folds it and remembers that; a search looks into folded groups', async () => {
    await click($('ssh-group-open'));
    expect(did.grid.mock.calls).toEqual([[['w1', 'w2']]]);
    await click($('ssh-group-head'));
    expect([rows(), localStorage.getItem('mc-ssh-groups-v1')]).toEqual([['production', 'Bez grupy', 'pi'], '["production"]']);
    await typeInto($('ssh-search')!.querySelector('input')!, 'web-2');
    expect(rows()).toEqual(['production', 'web-2']);
    await typeInto($('ssh-search')!.querySelector('input')!, 'zzz');
    expect([rows(), $('ssh-panel')!.textContent]).toEqual([[], expect.stringContaining('Nic nie pasuje')]);
  });

  it('is a list for the keyboard: arrows, Enter connects, Space takes several, the menu key opens the menu', async () => {
    const tree = $('ssh-tree')!;
    await act(async () => tree.focus());
    for (const key of ['ArrowDown', 'ArrowDown']) await press(tree, key);
    const active = () => document.getElementById(tree.getAttribute('aria-activedescendant') ?? '')?.dataset.key;
    const at = active();
    expect(at).toMatch(/^host:w/);
    await press(tree, 'Enter');
    expect(did.connect.mock.calls).toEqual([[at!.slice(5), 'cell']]);
    await press(tree, 'End');
    expect(active()).toBe('host:pi');
    await press(tree, ' ');
    await press(tree, 'Home');
    await press(tree, 'ArrowRight');
    await press(tree, ' ');
    expect($('ssh-panel-selection')!.textContent).toContain('2 zaznaczone');
    await press(tree, 'Escape');
    expect($('ssh-panel-selection')).toBeNull();
    await press(tree, 'ArrowLeft');
    await press(tree, 'ArrowLeft');
    expect(rows()).toEqual(['production', 'Bez grupy', 'pi']);
    await press(tree, 'End');
    await press(tree, 'ContextMenu');
    expect(menu()).toEqual(['Połącz', 'Otwórz w nowej siatce', 'Pliki', 'Edytuj', 'Duplikuj', 'Kopiuj adres', 'Usuń host']);
    await choose('Pliki');
    expect(did.sftp.mock.calls).toEqual([[{ hostId: 'pi' }]]);
  });

  it('Shift takes a range, and goes on from the same host', async () => {
    await click($('ssh-tile-w1'));
    await click($('ssh-tile-pi'), { shiftKey: true });
    expect(marked()).toEqual(['web-1', 'web-2', 'pi']);
    await click($('ssh-tile-w2'), { shiftKey: true });
    expect([marked(), $('ssh-panel-selection')!.textContent]).toEqual([['web-1', 'web-2'], '2 zaznaczoneOtwórz siatkę']);
    await click($('ssh-tile-pi'));
    expect([marked(), $('ssh-panel-selection')]).toEqual([['pi'], null]);
  });

  it('says how a host is connected, and its row has a button for it', async () => {
    expect($('ssh-tile-w1')!.title).toBe('Dwuklik lub Enter: połącz\nShift i klik: zaznacz kilka');
    const plug = $('ssh-tile-w1')!.querySelector<HTMLElement>('[data-testid="ssh-host-connect"]')!;
    expect(plug.getAttribute('aria-label')).toBe('Połącz: web-1');
    await click(plug);
    expect(did.connect.mock.calls).toEqual([['w1', 'cell']]);
  });

  it('a host pointed at from outside is in view: no folded group and no search hides it', async () => {
    await click($('ssh-tile-w2'));
    await click($('ssh-tile-pi'), { ctrlKey: true });
    await click($('ssh-group-head'));
    await typeInto($('ssh-search')!.querySelector('input')!, 'pi.lan');
    (document.activeElement as HTMLElement | null)?.blur();
    expect(rows()).toEqual(['Bez grupy', 'pi']);
    await act(async () => reveal('host:w1'));
    await vi.waitFor(() => act(async () => expect(document.activeElement).toBe($('ssh-tree'))));
    expect([rows(), marked(), localStorage.getItem('mc-ssh-groups-v1')]).toEqual([['production', 'web-1', 'web-2', 'Bez grupy', 'pi'], ['web-1'], '[]']);
  });

  it('a search is over with the panel', async () => {
    await typeInto($('ssh-search')!.querySelector('input')!, 'pi.lan');
    await mounted.unmount();
    mounted = await mount(h(Screen));
    expect(rows()).toHaveLength(5);
  });

  it('the host open on the right and the picked one are told apart', async () => {
    await click($('ssh-tile-w1')!.querySelector<HTMLElement>('[data-testid="ssh-host-edit"]'));
    await click($('ssh-tile-pi'));
    expect([marked(), [...document.querySelectorAll('[aria-current="true"]')].map((el) => el.getAttribute('data-testid'))]).toEqual([['pi'], ['ssh-tile-w1']]);
  });

  it('opens on the right behind its pencil, where the buttons keep their places whatever is typed', async () => {
    await click($('ssh-tile-w1')!.querySelector<HTMLElement>('[data-testid="ssh-host-edit"]'));
    await vi.waitFor(() => act(async () => expect($('ssh-editor')).not.toBeNull()));
    expect([$('right-panel')!.getAttribute('aria-label'), document.querySelector<HTMLInputElement>('[data-field="address"]')!.value]).toEqual(['web-1', '10.0.0.4']);
    const buttons = () => [...$('ssh-editor')!.querySelectorAll<HTMLButtonElement>('.ui-detail-form__buttons button')].map((el) => [el.getAttribute('aria-label') ?? el.textContent, el.classList.contains('ui-button--primary')]);
    const FOOT = [['Pliki', false], ['Zapisz', false], ['Połącz', true]];
    const isOff = () => ($('ssh-editor-save') as HTMLButtonElement).disabled || $('ssh-editor-save')!.getAttribute('aria-disabled') === 'true';
    expect([buttons(), isOff()]).toEqual([FOOT, true]);
    expect(await axeViolations($('right-panel')!)).toEqual([]);
    await typeInto(document.querySelector<HTMLInputElement>('[data-field="label"]')!, 'shop');
    expect([buttons(), isOff()]).toEqual([FOOT, false]);
    await click($('ssh-editor-save'));
    expect([store.getS().sshHosts[0].label, detail.getState().open]).toEqual(['shop', null]);
  });
});

describe('keys and identities', () => {
  beforeEach(() => click($('ssh-section-keys')));

  it('stand behind the second word and open on the right with a click', async () => {
    expect(rows()).toEqual(['laptop', 'Deploy']);
    expect(await axeViolations($('ssh-panel')!)).toEqual([]);
    await click($('ssh-key-tile-k'));
    await vi.waitFor(() => act(async () => expect($('ssh-facts')).not.toBeNull()));
    expect([$('right-panel')!.getAttribute('aria-label'), $('ssh-facts')!.textContent, marked()]).toEqual(['laptop', expect.stringContaining('SHA256:kkk'), ['laptop']]);
    await click($('ssh-identity-tile-i'));
    await vi.waitFor(() => act(async () => expect(document.querySelector('[data-field="identityUsername"]')).not.toBeNull()));
    expect($('right-panel')!.getAttribute('aria-label')).toBe('Deploy');
  });

  it('only the open one is marked: the arrows move the focus line, not the mark', async () => {
    await click($('ssh-key-tile-k'));
    const tree = $('ssh-tree')!;
    await act(async () => tree.focus());
    await press(tree, 'End');
    expect([marked(), document.getElementById(tree.getAttribute('aria-activedescendant')!)?.dataset.key]).toEqual([['laptop'], 'identity:i']);
    await click($('right-panel-close'));
    expect(marked()).toEqual([]);
  });
});

describe('the head', () => {
  it('makes new things from the plus, and holds the known hosts and the grids of groups', async () => {
    await click($('ssh-add'));
    expect(menu()).toEqual(['Nowy host', 'Nowy klucz', 'Nowa tożsamość']);
    await choose('Nowy klucz');
    expect(forms.getState().front).toBe('sshKey');
    await click($('ssh-panel-more'));
    expect(menu()).toEqual(['Otwórz grupę jako siatkę', 'Znane hosty']);
    await choose('Znane hosty');
    await vi.waitFor(() => act(async () => expect($('ssh-known-row')).not.toBeNull()));
    expect([$('right-panel')!.getAttribute('aria-label'), $('ssh-known-row')!.textContent]).toEqual(['Znane hosty', expect.stringContaining('web-1.lan')]);
    expect(await axeViolations($('ssh-known-hosts')!)).toEqual([]);
  });

  it('with nothing saved there is one button for the first host', async () => {
    await act(async () => store.useStore.setState((st: any) => ({ s: { ...st.s, sshHosts: [] } })));
    expect([$('ssh-search'), $('ssh-empty')!.querySelectorAll('button').length]).toEqual([null, 1]);
    await click($('ssh-empty')!.querySelector('button'));
    expect(forms.getState().front).toBe('sshHost');
  });
});
