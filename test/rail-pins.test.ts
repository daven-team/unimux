import { readFileSync } from 'fs';
import { describe, expect, it } from 'vitest';
import { railLayout } from '../src/shared/railLayout';
import { RAIL_PAGES, normalizeRailPins, pinnedPages, railHome, railPageNow, railPagesFor, resolvePinned, withRailPin, type PanelContext } from '../src/shared/sidebarPanels';
import { defaultState, normalizeState } from '../src/shared/state';

const all: PanelContext = { hasProject: true, platform: 'win32', features: { agentMode: true, library: true, dashboard: true, usageLedger: true } };
const page = (id: string) => RAIL_PAGES.find((p) => p.id === id)!;

describe('rail pins', () => {
  it('keeps known booleans per mode in registry order and drops the rest', () => {
    expect(normalizeRailPins({ agent: { git: false, files: true, projects: true, monitor: true, nope: true }, cli: { db: 'yes', skills: true, git: false } }, undefined))
      .toEqual({ cli: { git: false, skills: true }, agent: { files: true, git: false } });
    expect(normalizeRailPins({ cli: {}, agent: [] }, undefined)).toBeUndefined();
    expect(normalizeRailPins('x', undefined)).toBeUndefined();
    expect(normalizeRailPins(JSON.parse('{"cli":{"__proto__":true,"files":false}}'), undefined)).toEqual({ cli: { files: false } });
  });
  it('migrates monitor and waiting from sidePanels', () => {
    expect(normalizeRailPins(undefined, { monitor: true })).toEqual({ cli: { monitor: true } });
    const s = normalizeState({ ...defaultState(), settings: { sidePanels: { monitor: true, waiting: true } } })!.settings;
    expect(s.railPins).toEqual({ cli: { monitor: true, waiting: true } });
    expect(s.sidePanels).toEqual({ monitor: true, waiting: true });
  });
  it('sidePanels decides monitor and waiting in CLI mode', () => {
    // 1.3.0 wrote both; 1.2.8 later switched Monitor off (sidePanels without monitor).
    expect(normalizeRailPins({ cli: { monitor: true, waiting: true, files: false } }, { waiting: true })).toEqual({ cli: { files: false, waiting: true } });
  });
  it('resolves choice before default and never unpins a home', () => {
    expect(resolvePinned(page('dashboard'), 'agent', undefined)).toBe(true);
    expect(resolvePinned(page('dashboard'), 'agent', { agent: { dashboard: false } })).toBe(false);
    expect(resolvePinned(page('usage'), 'agent', { agent: { usage: true } })).toBe(true);
    expect(resolvePinned(page('projects'), 'cli', { cli: { projects: false } })).toBe(true);
    expect(resolvePinned(page('monitor'), 'agent', { agent: { monitor: true } })).toBe(false);
    expect(railHome('cli')).toBe('projects');
    expect(railHome('agent')).toBe('agents');
  });
  it('lists the home first and hides pages whose feature is off', () => {
    expect(pinnedPages('cli', undefined, all).map((p) => p.id)).toEqual(['projects', 'threads', 'dashboard', 'workflows', 'skills']);
    expect(pinnedPages('agent', undefined, all).map((p) => p.id)).toEqual(['agents', 'threads', 'dashboard', 'workflows', 'skills']);
    expect(pinnedPages('cli', undefined, { ...all, features: {} }).map((p) => p.id)).toEqual(['projects']);
    // The rest of the two lists is the same too (`gallery` is only a saved id, without a page).
    expect(railPagesFor('cli', all).slice(1)).toEqual(railPagesFor('agent', all).slice(1).filter((p) => p.id !== 'gallery'));
    expect(railPagesFor('agent', all)[0].id).toBe('agents');
  });
  it('has no tile for a tool in either mode, keeps the saved pins of the tools, and heeds those of the pages', () => {
    for (const mode of ['cli', 'agent'] as const) {
      const stored = { [mode]: { files: true, git: false, db: true, ssh: true, dashboard: false, usage: true } };
      expect(normalizeRailPins(stored, undefined)).toEqual(stored);
      expect(pinnedPages(mode, stored, all).map((p) => p.id)).toEqual([railHome(mode), 'threads', 'usage', 'workflows', 'skills']);
      expect(railPagesFor(mode, all).filter((p) => p.kind === 'panel').map((p) => p.id)).toEqual([railHome(mode)]);
      // Another pin does not drop them.
      expect(withRailPin({ railPins: stored }, mode, 'usage', false).railPins).toEqual({ [mode]: { ...stored[mode], usage: false } });
    }
  });
  it('keeps a stored pin of the Library and draws no tile for it', () => {
    const stored = { cli: { library: true, usage: true }, agent: { library: false } };
    expect(normalizeRailPins(stored, undefined)).toEqual(stored);
    // Another pin does not drop it.
    expect(withRailPin({ railPins: stored }, 'cli', 'usage', false).railPins).toEqual({ cli: { library: true, usage: false }, agent: { library: false } });
    expect(railPagesFor('cli', all).map((p) => p.id)).not.toContain('library');
    expect(pinnedPages('cli', stored, all).map((p) => p.id)).toEqual(['projects', 'threads', 'dashboard', 'usage', 'workflows', 'skills']);
  });
  it('counts a pin of the schedule for the page that has it now, and pins both', () => {
    const has = (mode: 'cli' | 'agent', pins: Parameters<typeof pinnedPages>[1]) => pinnedPages(mode, pins, all).some((p) => p.id === 'workflows');
    expect(has('cli', { cli: { schedule: true, workflows: false } })).toBe(true);
    expect(has('agent', { agent: { workflows: false } })).toBe(true);
    expect(has('agent', { agent: { schedule: false, workflows: false } })).toBe(false);
    expect(railPagesFor('agent', all).map((p) => p.id)).not.toContain('schedule');
    const off = withRailPin({}, 'agent', 'workflows', false).railPins;
    expect(off).toEqual({ agent: { schedule: false, workflows: false } });
    expect(has('agent', off)).toBe(false);
    expect([railPageNow('schedule'), railPageNow('workflows'), railPageNow('usage')]).toEqual(['workflows', 'workflows', 'usage']);
  });
  it('leaves what 1.2.8 switched on in sidePanels as it is when another page is pinned', () => {
    const settings = normalizeState({ ...defaultState(), settings: { sidePanels: { monitor: true } } })!.settings;
    expect({ ...settings, ...withRailPin(settings, 'cli', 'usage', true) }).toMatchObject({ sidePanels: { monitor: true }, railPins: { cli: { monitor: true, usage: true } } });
    expect(withRailPin({}, 'agent', 'dashboard', false)).toEqual({ railPins: { agent: { dashboard: false } } });
  });
  it('shows no page that is not built yet, and keeps its pin', () => {
    const stored = { cli: { threads: false, agentFiles: true }, agent: { threads: true, agentFiles: true } };
    expect(normalizeRailPins(stored, undefined)).toEqual(stored);
    for (const mode of ['cli', 'agent'] as const) {
      const shown = [...railPagesFor(mode, all), ...pinnedPages(mode, stored, all)].map((p) => p.id);
      expect(shown).not.toContain('agentFiles');
    }
  });
  it('reads a saved pin of a page that is gone, and has room for the default pins in the smallest window', () => {
    expect(normalizeRailPins({ agent: { threads: true } }, undefined)).toEqual({ agent: { threads: true } });
    const pinned = pinnedPages('agent', undefined, all).slice(1);
    // 800x500 leaves about 466 px between the bars; home, "..." and a ring are there too.
    expect(railLayout({ height: 466, pinned: pinned.length, rings: 1 })).toEqual({ tiles: pinned.length, ringSlots: 1 });
  });
  it('the Rust page table mirrors RAIL_PAGES', () => {
    const rust = readFileSync('src-tauri/crates/unimux-state/src/normalize/shell.rs', 'utf8');
    const rows = [...rust.matchAll(/\("([A-Za-z]+)", "(cli|agent|both)"\)/g)].map((m) => [m[1], m[2]]);
    expect(rows).toEqual(RAIL_PAGES.map((p) => [p.id, p.mode]));
  });
});
