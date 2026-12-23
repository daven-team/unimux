// @vitest-environment jsdom
// The key editor offers the post-quantum type beside the others, says what the server needs, and keeps Ed25519 as the default.
import { act } from 'react';
import { beforeAll, expect, it, vi } from 'vitest';
import { mount, typeInto } from './helpers/dom';

vi.mock('../src/renderer/src/ssh', () => ({ showSshDetail: vi.fn() }));

const base = '../src/renderer/src/';
const generateKey = vi.fn(async () => ({ ok: false, error: 'failed' }));
let editor: any; let h: any;
beforeAll(async () => {
  vi.stubGlobal('mc', { platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined), ssh: { generateKey } });
  Element.prototype.scrollIntoView = () => undefined; // jsdom has none
  editor = await import(/* @vite-ignore */ `${base}components/ssh/NewKeyEditor`);
  ({ createElement: h } = await import('react'));
});

const all = (testId: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)];
const click = (testId: string) => act(async () => { all(testId)[0].click(); });
const choose = async (type: string) => { await click('select-trigger'); await click(`select-option-${type}`); };

it('offers the post-quantum key with a hint and without a size', async () => {
  const m = await mount(h(editor.NewKeyEditor));
  expect(all('select-trigger').map((t) => t.textContent)).toEqual(['Ed25519']);
  await click('select-trigger');
  expect(all('select-label').map((l) => l.textContent)).toEqual(['Ed25519', 'ECDSA', 'RSA', 'ML-DSA-44 + Ed25519']);
  await click('select-option-ed25519');
  expect(document.body.textContent).not.toContain('OpenSSH 10.6');
  await choose('mldsa44-ed25519');
  expect(document.body.textContent).toContain('OpenSSH 10.6');
  expect(all('select-trigger')).toHaveLength(1);
  await typeInto(document.querySelector<HTMLInputElement>('[data-field="newKeyLabel"]')!, 'pq');
  await click('ssh-editor-primary');
  expect(generateKey).toHaveBeenCalledWith(expect.objectContaining({ label: 'pq', type: 'mldsa44-ed25519', bits: undefined }));

  await choose('rsa');
  expect(all('select-trigger')).toHaveLength(2);
  await click('ssh-editor-primary');
  expect(generateKey).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'rsa', bits: 3072 }));
  await m.unmount();
});
