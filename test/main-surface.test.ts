import { beforeAll, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement, type ComponentType } from 'react';
import { effectiveAppMode, isServerGrid, stripKeysForMode } from '../src/shared/appMode';
import { mainSurface, type SurfaceInput } from '../src/shared/mainSurface';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const shellBase = '../src/renderer/src/shell/';
let RailViewHost: ComponentType<{ active: string | null; pages: readonly { id: string; view?: ComponentType }[] }>;
beforeAll(async () => { RailViewHost = (await import(/* @vite-ignore */ `${shellBase}RailViewHost`)).RailViewHost; });

const base: SurfaceInput = { mode: 'cli', settingsActive: false, sftpActive: false, railView: null, formOpen: false, fileOpen: false, serverGrid: false, split: false };

describe('main surface', () => {
  it.each([
    [{}, 'grid'], [{ mode: 'agent' }, 'agent'], [{ mode: 'agent', serverGrid: true }, 'grid'], [{ mode: 'agent', serverGrid: true, fileOpen: true }, 'file'],
    [{ mode: 'agent', settingsActive: true }, 'settings'], [{ mode: 'agent', sftpActive: true }, 'sftp'], [{ sftpActive: true, fileOpen: true, split: true }, 'sftp'], [{ sftpActive: true, railView: 'usage' }, 'railView'], [{ sftpActive: true, formOpen: true }, 'form'],
    [{ railView: 'usage', fileOpen: true }, 'railView'], [{ mode: 'agent', fileOpen: true, split: true }, 'file'],
    [{ fileOpen: true, split: true }, 'split'], [{ formOpen: true, fileOpen: true, split: true }, 'form'], [{ mode: 'agent', formOpen: true }, 'form'], [{ formOpen: true, railView: 'usage' }, 'railView'], [{ settingsActive: true, sftpActive: true, railView: 'x' }, 'settings'],
  ] as const)('%o -> %s', (patch, want) => {
    expect(mainSurface({ ...base, ...patch })).toBe(want);
  });
  it('an agent mode that is switched off shows the grid', () => {
    expect(mainSurface({ ...base, mode: effectiveAppMode('agent', false) })).toBe('grid');
  });
  it('the agent strip has only the grids of servers, and keeps settings and files', () => {
    const keys = ['grid:a', 'settings', 'file:b', 'grid:c'];
    expect(stripKeysForMode(keys, 'agent', new Set(['c']))).toEqual(['settings', 'file:b', 'grid:c']);
    expect(stripKeysForMode(keys, 'cli', new Set())).toEqual(keys);
    const [shell, server] = [{}, { ssh: { hostId: 'h' } }];
    expect([[server, server], [server, shell], [shell], []].map((cells) => isServerGrid({ cells }))).toEqual([true, false, false, false]);
  });
  it('renders only the active view', () => {
    const Demo = () => createElement('p', null, 'demo view');
    const pages = [{ id: 'demo', view: Demo }, { id: 'other', view: () => createElement('p', null, 'other') }];
    const html = renderToStaticMarkup(createElement(RailViewHost, { active: 'demo', pages }));
    expect(html).toContain('data-testid="rail-view-demo"');
    expect(html).toContain('demo view');
    expect(html).not.toContain('other');
    expect(renderToStaticMarkup(createElement(RailViewHost, { active: null, pages }))).toBe('');
  });
});
