// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { mount } from './helpers/dom';
import { PROVIDER_TOKEN_IDS } from '../src/renderer/src/theme/tokens';

let icons: any; let h: any;
beforeAll(async () => { vi.stubGlobal('mc', { platform: 'win32' }); const base = '../src/renderer/src/components/'; icons = await import(/* @vite-ignore */ `${base}ProviderIcons`); h = (await import('react')).createElement; });

describe('provider icons', () => {
  it('draws one distinct mark per built-in provider', async () => {
    const marks = new Set<string>();
    for (const id of PROVIDER_TOKEN_IDS) {
      const svg = (await mount(h(icons.ProviderIcon, { provider: id, size: 20 }))).container.querySelector('svg')!;
      expect([svg.getAttribute('data-provider-icon'), svg.getAttribute('width'), svg.getAttribute('aria-hidden')]).toEqual([id, '20', 'true']);
      marks.add(svg.innerHTML);
    }
    expect(marks.size).toBe(PROVIDER_TOKEN_IDS.length);
  });
  it('falls back to a generic mark', async () => {
    for (const id of ['custom-foo', 'endpoint-bar', 'nope']) {
      const svg = (await mount(h(icons.ProviderIcon, { provider: id }))).container.querySelector('svg')!;
      expect(svg.getAttribute('data-provider-icon')).toBe('generic');
    }
  });
});
