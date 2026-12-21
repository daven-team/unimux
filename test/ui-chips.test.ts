// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const uiBase = '../src/renderer/src/ui/';
let ui: any; let h: any;
beforeAll(async () => { vi.stubGlobal('mc', { platform: 'win32' }); ui = await import(/* @vite-ignore */ `${uiBase}index`); h = (await import('react')).createElement; });

describe('Chip, Badge, Card', () => {
  it('tints a provider chip with the provider token', async () => {
    const onRemove = vi.fn();
    const { container } = await mount(h(ui.Chip, { tone: 'provider', provider: 'claude', onRemove }, 'Claude'));
    const chip = container.firstElementChild as HTMLElement;
    expect(chip.style.getPropertyValue('--ui-tone')).toBe('var(--provider-claude)');
    (container.querySelector('button[aria-label="Usuń"]') as HTMLButtonElement).click();
    expect(onRemove).toHaveBeenCalledOnce();
  });
  it('shows a badge dot and a tone class', async () => {
    const { container } = await mount(h(ui.Badge, { tone: 'warning', dot: true }, 'pracuje'));
    expect(container.firstElementChild!.className).toContain('ui-chip--warning');
    expect(container.querySelector('.ui-badge-dot')).not.toBeNull();
  });
  it('opens the card menu from its kebab button', async () => {
    const onSelect = vi.fn();
    const { container } = await mount(h('div', null, h(ui.Card, { title: 'Karta', menu: [{ id: 'r', label: 'Usuń', onSelect }] }, 'treść'), h(ui.ContextMenuHost)));
    (container.querySelector('button[aria-label="Więcej akcji"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
    expect(await axeViolations(container)).toEqual([]);
  });
});
