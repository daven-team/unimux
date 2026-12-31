// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount } from './helpers/dom';
// @ts-expect-error plain ESM script without types
import { flavourEnv } from '../scripts/msvc-run.mjs';
import { loadInOrder } from './helpers/load';

let gate: any; let gallery: any; let react: any; let container: HTMLElement;
beforeAll(async () => {
  // Sections that translate (the charts) load the renderer's i18n, whose store reads window.mc.
  vi.stubGlobal('mc', { platform: 'win32', on: () => () => {}, chat: { models: async () => null } });
  const base = '../src/renderer/src/ui/gallery/';
  [gate, gallery, react] = [...await loadInOrder((file) => import(/* @vite-ignore */ `${base}${file}`), ['galleryGate', 'Gallery']), await import('react')];
  await import('axe-core');
});
// Mounted once, outside the tests: the whole gallery (5000 elements) and axe over it in one test outran its timeout on a busy machine.
beforeAll(async () => { ({ container } = await mount(react.createElement(gallery.Gallery))); });

describe('gallery', () => {
  it('opens only in a check build with ?gallery=1', () => {
    expect(gate.galleryRequested('1', '?gallery=1')).toBe(true);
    expect(gate.galleryRequested(undefined, '?gallery=1')).toBe(false);
    expect(gate.galleryRequested('1', '')).toBe(false);
    expect(gate.galleryRequested('1', '?gallery=0')).toBe(false);
    expect(flavourEnv('check')).toEqual({ VITE_MC_GALLERY: '1' });
    expect(flavourEnv('release')).toEqual({});
  });
  it('renders every section once', () => {
    expect(container.querySelector('[data-testid="ui-gallery"]')).not.toBeNull();
    const ids = [...container.querySelectorAll('[data-gallery-section]')].map((s) => s.getAttribute('data-gallery-section'));
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it('passes axe', async () => {
    expect(await axeViolations(container)).toEqual([]);
  });
});
