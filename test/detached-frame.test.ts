// @vitest-environment jsdom
// A window of its own has no rail: whether the right panel has a place beside the work is counted without it, everywhere.
import { beforeAll, expect, it, vi } from 'vitest';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }), statusLog: { size: 0 } }));

let right: any;
beforeAll(async () => {
  window.history.replaceState(null, '', '?detached=w');
  vi.stubGlobal('mc', { platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined) });
  right = await import(/* @vite-ignore */ `${'../src/renderer/src/'}shell/rightPanelStore`);
}, 60000);

it.each([[699, false], [700, true], [720, true]])('at %i px', (available, isBeside) => {
  right.useRightPanel.setState({ available, details: {} });
  right.showDetail({ kind: 'redisKey', owner: '', id: '1', title: 'k' });
  right.raiseRight();
  expect([right.hasRoomBeside(), !right.frameNow().over]).toEqual([isBeside, isBeside]);
});

it('has no icons of the tools at the right edge', () => {
  right.useRightPanel.setState({ available: 1200, details: {} });
  expect(right.frameNow().strip).toBe(0);
});
