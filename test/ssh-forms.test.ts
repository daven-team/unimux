// @vitest-environment jsdom
// The forms of hosts, keys and identities: a new one in the middle, a saved one in the right panel, the question before
// unsaved changes go, and what must never lie around typed or shown.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }), statusLog: { size: 0 } }));
const did = vi.hoisted(() => ({ connect: vi.fn(async () => true), sftp: vi.fn() }));
vi.mock('../src/renderer/src/ssh', async (original) => ({ ...await original<any>(), openHostInCell: did.connect }));
vi.mock('../src/renderer/src/sftp', async (original) => ({ ...await original<any>(), openSftp: did.sftp }));

const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
const KEY = { id: 'k', label: 'laptop', type: 'ssh-ed25519', bits: 256, fingerprint: 'SHA256:kkk', comment: '', publicKey: 'ssh-ed25519 AAAA', encrypted: true, passphraseSaved: false, locked: false, ephemeral: false, createdAt: 1 };
const generateKey = vi.fn(async (): Promise<any> => ({ ok: false, error: 'failed' }));
const mc = {
  setPassword: vi.fn(async () => ({ ok: true })), clearPassword: vi.fn(async () => ({ ok: true })), setIdentityPassword: vi.fn(async () => ({ ok: true })), clearIdentityPassword: vi.fn(async () => ({ ok: true })),
  updateKey: vi.fn(async () => ({ ok: true })), revealPrivateKey: vi.fn(async (): Promise<any> => ({ ok: true, privateKey: 'PRIVATE TEXT' })),
  replacePrivateKey: vi.fn(async () => ({ ok: true, key: KEY, publicKeyChanged: true, certificateRemoved: false })), discardDraft: vi.fn(), generateKey,
};
let h: any; let store: any; let ssh: any; let details: any; let right: any; let forms: any; let guard: any; let panel: any; let toasts: any; let Screen: any; let REVEAL_MS: number;
let mounted: Mounted;
beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const known: Record<string, unknown> = { platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined), ssh: mc };
  vi.stubGlobal('mc', new Proxy(known, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  Element.prototype.scrollIntoView = () => undefined; // jsdom has none
  store = await load('store');
  ssh = (await load('sshStore')).useSshStore;
  details = await load('sshDetails');
  right = await load('shell/rightPanelStore');
  forms = await load('shell/formStore');
  guard = await load('shell/unsavedEdits');
  toasts = await load('ui/Toast');
  panel = (await load('components/ssh/panelRows')).useSshPanel;
  for (const file of ['HostForms', 'NewKey', 'IdentityForms']) await load(`components/ssh/${file}`);
  ({ REVEAL_MS } = await load('components/ssh/KeyDetail'));
  const { RightPanel } = await load('shell/RightPanel');
  const { FormHost } = await load('shell/FormHost');
  const { ContextMenuHost } = await load('ui');
  h = (await import('react')).createElement;
  Screen = () => h('div', null, h(FormHost, { active: true }), h(RightPanel), h(ContextMenuHost));
}, 120000);

const HOST = { port: 22, username: 'alice', createdAt: 1, updatedAt: 1 };
const vault = (patch = {}) => ({ storage: 'dpapi', keys: [KEY], savedPasswords: [], lockedPasswords: [], savedIdentityPasswords: [], lockedIdentityPasswords: [], readOnly: false, ...patch });
beforeEach(async () => {
  for (const f of [...Object.values(did), ...Object.values(mc)]) (f as any).mockClear();
  store.setUi({ dialog: null, settingsActive: false, railView: null, sidebarView: 'files' });
  panel.setState({ picked: null, isByKey: false, query: '', chosen: [], folded: [] });
  store.useStore.setState((st: any) => ({ ready: true, s: {
    ...st.s, settings: { ...st.s.settings, language: 'pl' }, libraryOpen: false, projects: [],
    sshHosts: [{ ...HOST, id: 'w1', label: 'web-1', address: '10.0.0.4' }, { ...HOST, id: 'w2', label: 'web-2', address: '10.0.0.5' }],
    sshIdentities: [{ id: 'i', label: 'Deploy', username: 'deploy', createdAt: 1, updatedAt: 1 }],
  } }));
  ssh.setState({ section: 'hosts', vault: vault(), sessions: {} });
  details.useSshDetail.setState({ open: null });
  forms.useForms.setState({ open: [], front: null });
  right.useRightPanel.setState({ available: 1400, last: 'right', tab: null, details: {}, hidden: null });
  mounted = await mount(h(Screen));
});
afterEach(async () => { await mounted.unmount(); vi.useRealTimers(); });

const all = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const $ = (id: string) => all(id)[0] ?? null;
const field = <T extends HTMLElement = HTMLInputElement>(name: string) => document.querySelector<T>(`[data-field="${name}"]`)!;
const click = (el: HTMLElement | null) => act(async () => { el!.click(); });
const run = (f: () => unknown) => act(async () => { await f(); });
const item = (text: string) => click([...document.querySelectorAll<HTMLElement>('.ui-menu__item')].find((el) => el.textContent === text)!);
const open = async (kind: string, id: string) => { await run(() => { void details.openSshDetail({ kind, id }); }); await vi.waitFor(() => act(async () => expect($('ssh-editor')).not.toBeNull())); };
const newForm = async (kind: string) => { await run(() => forms.openNewForm(kind)); await vi.waitFor(() => act(async () => expect($('ssh-editor')).not.toBeNull())); };
const asked = () => store.getUi().dialog;
const answer = (value: string) => run(() => asked().onChoose(value || null));
const shown = () => details.useSshDetail.getState().open?.id ?? null;

describe('a new host', () => {
  it('is made in the middle; "Połącz" stores it with its password and connects a cell to it', async () => {
    await newForm('sshHost');
    expect(guard.hasUnsavedEdits()).toBe(false);
    expect([document.activeElement, $('ssh-editor-connect')!.classList.contains('ui-button--primary')]).toEqual([field('address'), true]);
    expect(await axeViolations($('ssh-editor')!)).toEqual([]);
    await click($('ssh-editor-connect'));
    expect([store.getS().sshHosts.length, field('address').getAttribute('aria-invalid')]).toEqual([2, 'true']);
    await typeInto(field('address'), 'db.lan');
    await typeInto(field('username'), 'root');
    await typeInto(field('password'), 'secret');
    expect(guard.hasUnsavedEdits()).toBe(true);
    await click($('ssh-editor-connect'));
    const made = store.getS().sshHosts[2];
    expect(made).toMatchObject({ label: 'db.lan', address: 'db.lan', port: 22, username: 'root' });
    expect([mc.setPassword.mock.calls, did.connect.mock.calls, forms.useForms.getState().open]).toEqual([[[made.id, 'secret']], [[made.id, 'cell']], []]);
    expect(JSON.stringify(store.getS())).not.toContain('secret');
  });

  it('"Zapisz" alone points at the new row of the panel', async () => {
    await newForm('sshHost');
    await typeInto(field('address'), 'nas');
    await typeInto(field('username'), 'root');
    await click($('ssh-editor-save'));
    const made = store.getS().sshHosts[2];
    expect([did.connect.mock.calls.length, store.getUi().sidebarView, panel.getState().picked]).toEqual([0, 'ssh', `host:${made.id}`]);
  });

  it('"Połącz" that brings no cell up shows the host in the list: it is saved', async () => {
    did.connect.mockResolvedValueOnce(false);
    await newForm('sshHost');
    await typeInto(field('address'), 'nas');
    await typeInto(field('username'), 'root');
    await click($('ssh-editor-connect'));
    expect([did.connect.mock.calls.length, store.getUi().sidebarView, panel.getState().picked]).toEqual([1, 'ssh', `host:${store.getS().sshHosts[2].id}`]);
  });

  it('Ctrl+Enter saves a tag that is still being typed', async () => {
    await newForm('sshHost');
    await typeInto(field('address'), 'nas');
    await typeInto(field('username'), 'root');
    await click($('ssh-form-more'));
    const tags = document.querySelector<HTMLInputElement>('.ssh-tags > input')!;
    await typeInto(tags, ' prod ');
    await press(tags, 'Enter', { ctrlKey: true });
    expect(store.getS().sshHosts[2]).toMatchObject({ address: 'nas', tags: ['prod'] });
  });

  it('asks before its tab closes with something typed', async () => {
    await newForm('sshHost');
    await typeInto(field('address'), 'nas');
    await run(() => { void forms.closeForm('sshHost'); });
    expect(asked().title).toBe('Odrzucić niezapisane zmiany?');
    await answer('');
    expect(forms.useForms.getState().front).toBe('sshHost');
    await run(() => { void forms.closeForm('sshHost'); });
    await answer('yes');
    expect(forms.useForms.getState().open).toEqual([]);
  });

  it('takes a key made on the way, and is in front again with what was typed', async () => {
    await newForm('sshHost');
    await typeInto(field('address'), 'nas');
    await click($('ssh-form-more'));
    await click($('ssh-field-key'));
    await click($('select-option-:new'));
    expect(forms.useForms.getState().front).toBe('sshKey');
    await vi.waitFor(() => act(async () => expect(field('newKeyLabel')).not.toBeNull()));
    generateKey.mockResolvedValueOnce({ ok: true, key: { ...KEY, id: 'k2', label: 'nas' } });
    await typeInto(field('newKeyLabel'), 'nas');
    await run(() => ssh.setState({ vault: vault({ keys: [KEY, { ...KEY, id: 'k2', label: 'nas' }] }) }));
    await click($('ssh-editor-primary'));
    expect([forms.useForms.getState().front, forms.useForms.getState().open.length, field('address').value]).toEqual(['sshHost', 1, 'nas']);
    expect($('ssh-field-key')!.textContent).toBe('nas (Ed25519)');
  });
});

describe('a new key', () => {
  it('opens on the right as soon as it is made, before the list of the vault has it', async () => {
    await newForm('sshKey');
    await typeInto(field('newKeyLabel'), 'fresh');
    const made = { ...KEY, id: 'k2', label: 'fresh' };
    generateKey.mockResolvedValueOnce({ ok: true, key: made });
    await click($('ssh-editor-primary'));
    await vi.waitFor(() => act(async () => expect(field('keyLabel')?.value).toBe('fresh')));
    expect([shown(), panel.getState().picked]).toEqual(['k2', 'key:k2']);
    await run(() => ssh.getState().setVault(vault({ keys: [KEY, made] })));
    expect([shown(), ssh.getState().vault.keys.length]).toEqual(['k2', 2]);
  });

  it('offers the post-quantum type with a hint and without a size', async () => {
    await newForm('sshKey');
    expect(all('select-trigger').map((t) => t.textContent)).toEqual(['Ed25519']);
    await click($('select-trigger'));
    expect(all('select-label').map((l) => l.textContent)).toEqual(['Ed25519', 'ECDSA', 'RSA', 'ML-DSA-44 + Ed25519']);
    await click($('select-option-ed25519'));
    expect(document.body.textContent).not.toContain('OpenSSH 10.6');
    await click($('select-trigger'));
    await click($('select-option-mldsa44-ed25519'));
    expect(document.body.textContent).toContain('OpenSSH 10.6');
    expect(all('select-trigger')).toHaveLength(1);
    await typeInto(field('newKeyLabel'), 'pq');
    await click($('ssh-editor-primary'));
    expect(generateKey).toHaveBeenCalledWith(expect.objectContaining({ label: 'pq', type: 'mldsa44-ed25519', bits: undefined }));
    await click($('select-trigger'));
    await click($('select-option-rsa'));
    expect(all('select-trigger')).toHaveLength(2);
    await click($('ssh-editor-primary'));
    expect(generateKey).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'rsa', bits: 3072 }));
    expect(await axeViolations($('ssh-editor')!)).toEqual([]);
  });

  it('forgets a pasted private key when another tab comes in front', async () => {
    await newForm('sshKey');
    await click([...$('ssh-segmented')!.querySelectorAll<HTMLElement>('[role="radio"]')].at(-1)!);
    await typeInto(field<HTMLTextAreaElement>('privateKey'), 'BEGIN KEY');
    await run(() => forms.openNewForm('sshHost'));
    expect(field<HTMLTextAreaElement>('privateKey').value).toBe('');
  });

  it('forgets a passphrase under Settings too, and keeps the rest', async () => {
    await newForm('sshKey');
    await click($('ssh-form-more'));
    await typeInto(field('newKeyLabel'), 'laptop');
    await typeInto(field('newKeyPassphrase'), 'secret');
    await run(() => store.setUi({ settingsActive: true }));
    await run(() => store.setUi({ settingsActive: false }));
    expect([field('newKeyLabel').value, field('newKeyPassphrase').value]).toEqual(['laptop', '']);
    await run(() => forms.dropForm('sshKey'));
  });
});

describe('a saved host on the right', () => {
  it('asks before another host, key or identity takes the place of unsaved changes', async () => {
    await open('sshHost', 'w1');
    expect(guard.hasUnsavedEdits()).toBe(false);
    await typeInto(field('label'), 'shop');
    expect(guard.hasUnsavedEdits()).toBe(true);
    for (const [kind, id] of [['sshHost', 'w2'], ['sshKey', 'k'], ['sshIdentity', 'i']]) {
      await run(() => { void details.openSshDetail({ kind, id }); });
      expect(asked().title).toBe('Odrzucić niezapisane zmiany?');
      await answer('');
      expect([shown(), field('label').value]).toEqual(['w1', 'shop']);
    }
    await run(() => { void details.openSshDetail({ kind: 'sshHost', id: 'w2' }); });
    await answer('yes');
    expect([shown(), field('label').value, store.getS().sshHosts[0].label]).toEqual(['w2', 'web-2', 'web-1']);
  });

  it('keeps what was typed while the panel is put away, but not the password', async () => {
    await open('sshHost', 'w1');
    await typeInto(field('label'), 'shop');
    await typeInto(field('password'), 'secret');
    await run(() => right.useRightPanel.setState({ available: 0 }));
    await run(() => right.useRightPanel.setState({ available: 1400 }));
    await vi.waitFor(() => act(async () => expect(field('label')).not.toBeNull()));
    expect([field('label').value, field('password').value]).toEqual(['shop', '']);
  });

  it('removes a saved password only with the save, and asks before that is lost', async () => {
    await run(() => ssh.setState({ vault: vault({ savedPasswords: ['w1'] }) }));
    await open('sshHost', 'w1');
    expect(field('password').dataset.state).toBe('saved');
    await click($('right-panel')!.querySelector<HTMLElement>('[aria-haspopup="menu"]'));
    await item('Usuń zapisane hasło');
    expect([field('password').dataset.state, mc.clearPassword.mock.calls.length]).toEqual([undefined, 0]);
    await click($('right-panel-close'));
    await answer('');
    await click($('ssh-editor-save'));
    expect([mc.clearPassword.mock.calls, shown()]).toEqual([[['w1']], null]);
  });

  it('the password that is to go stays marked while the panel is put away', async () => {
    await run(() => ssh.setState({ vault: vault({ savedPasswords: ['w1'], savedIdentityPasswords: ['i'] }) }));
    for (const [kind, id, cleared] of [['sshHost', 'w1', mc.clearPassword], ['sshIdentity', 'i', mc.clearIdentityPassword]] as const) {
      await open(kind, id);
      await click($('right-panel')!.querySelector<HTMLElement>('[aria-haspopup="menu"]'));
      await item('Usuń zapisane hasło');
      await run(() => right.hideRight());
      await run(() => right.toggleRightPanel());
      await vi.waitFor(() => act(async () => expect($('ssh-editor')).not.toBeNull()));
      expect([shown(), field('password').dataset.state]).toEqual([id, undefined]);
      await click($('ssh-editor-save'));
      expect([shown(), cleared.mock.calls.length]).toEqual([null, 1]);
    }
  });

  it('"Pliki" opens the files of the host', async () => {
    await open('sshHost', 'w1');
    await click($('ssh-editor-files'));
    expect([did.sftp.mock.calls, shown()]).toEqual([[[{ hostId: 'w1' }]], null]);
  });

  it('closes when its host is deleted elsewhere, without a question', async () => {
    await open('sshHost', 'w1');
    await typeInto(field('label'), 'shop');
    await run(() => store.useStore.setState((st: any) => ({ s: { ...st.s, sshHosts: st.s.sshHosts.slice(1) } })));
    expect([shown(), asked()]).toEqual([null, null]);
  });

  it('a click on Esc closes the list of identities first, then the panel', async () => {
    await run(() => store.useStore.setState((st: any) => ({ s: { ...st.s, sshHosts: [{ ...st.s.sshHosts[0], username: '' }] } })));
    await open('sshHost', 'w1');
    const user = field('username');
    await run(() => user.focus());
    expect(user.getAttribute('aria-expanded')).toBe('true');
    await press(user, 'Escape');
    expect([user.getAttribute('aria-expanded'), shown()]).toEqual(['false', 'w1']);
    await press(user, 'Escape');
    expect(shown()).toBeNull();
  });
});

describe('a saved identity and a saved key', () => {
  it('the identity asks before it closes with changes, and saves its password apart from the state', async () => {
    await open('sshIdentity', 'i');
    await typeInto(field('identityUsername'), 'root');
    await click($('right-panel-close'));
    await answer('');
    await typeInto(field('password'), 'secret');
    await click($('ssh-editor-save'));
    expect([store.getS().sshIdentities[0].username, mc.setIdentityPassword.mock.calls, shown()]).toEqual(['root', [['i', 'secret']], null]);
    expect(JSON.stringify(store.getS())).not.toContain('secret');
  });

  it('the new name of a key is stored with "Zapisz", and not when it is thrown away', async () => {
    await open('sshKey', 'k');
    const isOff = () => ($('ssh-editor-save') as HTMLButtonElement).disabled || $('ssh-editor-save')!.getAttribute('aria-disabled') === 'true';
    expect(isOff()).toBe(true);
    await run(() => field('keyLabel').focus());
    await typeInto(field('keyLabel'), 'work');
    expect(isOff()).toBe(false);
    await run(() => field('keyLabel').blur());
    await press(field('keyLabel'), 'Escape');
    expect(asked().title).toBe('Odrzucić niezapisane zmiany?');
    await answer('yes');
    expect([shown(), mc.updateKey.mock.calls]).toEqual([null, []]);
    await open('sshKey', 'k');
    expect(field('keyLabel').value).toBe('laptop');
    await typeInto(field('keyLabel'), ' work ');
    await click($('ssh-editor-save'));
    expect([shown(), mc.updateKey.mock.calls]).toEqual([null, [[{ id: 'k', label: 'work' }]]]);
  });

  it('a name on its way to the vault asks nothing and leaves what is typed elsewhere alone; a failure is said', async () => {
    let give: (r: unknown) => void = () => undefined;
    mc.updateKey.mockImplementationOnce(() => new Promise<any>((resolve) => { give = resolve; }));
    await open('sshKey', 'k');
    await typeInto(field('keyLabel'), 'work');
    await click($('ssh-editor-save'));
    expect([field('keyLabel').value, guard.hasUnsavedEdits()]).toEqual(['work', false]);
    await open('sshHost', 'w1');
    expect([asked(), shown()]).toEqual([null, 'w1']);
    await typeInto(field('label'), 'shop');
    await run(() => give({ ok: false, error: 'failed' }));
    expect([shown(), field('label').value, toasts.toastRows().at(-1)?.text]).toEqual(['w1', 'shop', 'work: Nie udało się zapisać zmian']);
    // Still on the screen: the typed name is back in its field.
    await run(() => { void details.openSshDetail({ kind: 'sshKey', id: 'k' }); });
    await answer('yes');
    mc.updateKey.mockResolvedValueOnce({ ok: false, error: 'failed' } as any);
    await vi.waitFor(() => act(async () => expect(field('keyLabel')).not.toBeNull()));
    await typeInto(field('keyLabel'), 'work');
    await click($('ssh-editor-save'));
    expect([shown(), field('keyLabel').value, $('ssh-key-problem')!.textContent]).toEqual(['k', 'work', expect.stringContaining('Nie udało się zapisać zmian')]);
  });

  it('Enter in the passphrase saves the passphrase and leaves the typed name', async () => {
    await open('sshKey', 'k');
    expect($('right-panel')!.textContent).toContain('Klucz');
    await typeInto(field('keyLabel'), 'work');
    await click($('ssh-form-more'));
    expect([...$('ssh-editor')!.querySelectorAll('button')].map((b) => b.textContent)).toContain('Dodaj certyfikat');
    await typeInto(field('keyPassphrase'), 'secret');
    await press(field('keyPassphrase'), 'Enter');
    expect([mc.updateKey.mock.calls, field('keyLabel').value, shown()]).toEqual([[[{ id: 'k', passphrase: { save: 'secret' } }]], 'work', 'k']);
  });

  it('a typed passphrase of the key counts as unsaved, and goes with the panel', async () => {
    await open('sshKey', 'k');
    expect(await axeViolations($('right-panel')!)).toEqual([]);
    await click($('ssh-form-more'));
    await typeInto(field('keyPassphrase'), 'secret');
    await click($('right-panel-close'));
    expect(asked().title).toBe('Odrzucić niezapisane zmiany?');
    await answer('');
    await run(() => right.useRightPanel.setState({ available: 0 }));
    await run(() => right.useRightPanel.setState({ available: 1400 }));
    await click($('right-panel-close'));
    expect([asked(), shown()]).toEqual([null, null]);
  });

  it('shows the private key only after a question, and hides it after two minutes, out of sight and on another key', async () => {
    await run(() => ssh.setState({ vault: vault({ keys: [KEY, { ...KEY, id: 'k2', label: 'other' }] }) }));
    await open('sshKey', 'k');
    await click($('ssh-reveal'));
    expect(asked().title).toBe('Pokazać klucz prywatny?');
    await answer('');
    expect([mc.revealPrivateKey.mock.calls.length, $('ssh-private-text')]).toEqual([0, null]);
    const reveal = async () => { await click($('ssh-reveal')); await answer('yes'); expect($('ssh-private-text')).not.toBeNull(); };
    vi.useFakeTimers();
    await reveal();
    await run(() => vi.advanceTimersByTime(REVEAL_MS - 1));
    expect($('ssh-private-text')).not.toBeNull();
    await run(() => vi.advanceTimersByTime(1));
    expect($('ssh-private-text')).toBeNull();
    vi.useRealTimers();
    await reveal();
    await run(() => right.useRightPanel.setState({ available: 0 }));
    await run(() => right.useRightPanel.setState({ available: 1400 }));
    expect($('ssh-private-text')).toBeNull();
    await reveal();
    await run(() => store.setUi({ settingsActive: true }));
    expect($('ssh-private-text')).toBeNull();
    await run(() => store.setUi({ settingsActive: false }));
    await reveal();
    await open('sshKey', 'k2');
    expect([shown(), $('ssh-private-text')]).toEqual(['k2', null]);
    // An answer that comes after the panel went to another key is not shown there.
    let give: (r: unknown) => void = () => undefined;
    mc.revealPrivateKey.mockReturnValueOnce(new Promise((resolve) => { give = resolve; }));
    await click($('ssh-reveal'));
    await answer('yes');
    await open('sshKey', 'k');
    await run(() => give({ ok: true, privateKey: 'LATE' }));
    expect($('ssh-private-text')).toBeNull();
  });

  it('replaces the private key after a question and empties the field at once', async () => {
    await open('sshKey', 'k');
    await click($('right-panel')!.querySelector<HTMLElement>('[aria-haspopup="menu"]'));
    await item('Zastąp klucz prywatny');
    await typeInto(field<HTMLTextAreaElement>('replacement'), 'NEW KEY');
    await click($('right-panel-close'));
    await answer('');
    await click($('ssh-editor-primary'));
    await answer('yes');
    expect([mc.replacePrivateKey.mock.calls, $('ssh-replace-form')]).toEqual([[[{ id: 'k', privateKey: 'NEW KEY', savePassphrase: false }]], null]);
    expect($('ssh-banner-warn')!.textContent).toContain('authorized_keys');
  });
});
