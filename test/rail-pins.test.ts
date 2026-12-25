import { readFileSync } from 'fs';
import { describe, expect, it } from 'vitest';
import { RAIL_PAGES, normalizeRailPins, pinnedPages, railHome, railPagesFor, resolvePinned, withRailPin, type PanelContext } from '../src/shared/sidebarPanels';
import { defaultState, normalizeState } from '../src/shared/state';

const all: PanelContext = { hasProject: true, platform: 'win32', features: { agentMode: true, library: true, dashboard: true, usageLedger: true } };
const page = (id: string) => RAIL_PAGES.find((p) => p.id === id)!;

describe('rail pins', () => {
  it('keeps known booleans per mode in registry order and drops the rest', () => {
    expect(normalizeRailPins({ agent: { git: false, files: true, projects: true, monitor: true, nope: true }, cli: { db: 'yes', skills: true, git: false } }, undefined))
      .toEqual({ cli: { git: false }, agent: { files: true, git: false } });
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
    expect(resolvePinned(page('threads'), 'agent', undefined)).toBe(true);
    expect(resolvePinned(page('threads'), 'agent', { agent: { threads: false } })).toBe(false);
    expect(resolvePinned(page('projects'), 'cli', { cli: { projects: false } })).toBe(true);
    expect(resolvePinned(page('monitor'), 'agent', { agent: { monitor: true } })).toBe(false);
    expect(railHome('cli')).toBe('projects');
    expect(railHome('agent')).toBe('agents');
  });
  it('lists the home first and hides pages whose feature is off', () => {
    expect(pinnedPages('cli', undefined, all).map((p) => p.id)).toEqual(['projects', 'files', 'git', 'db', 'ssh']);
    expect(pinnedPages('agent', undefined, all).map((p) => p.id)).toEqual(['agents', 'files', 'git', 'threads', 'dashboard']);
    expect(pinnedPages('cli', undefined, { ...all, features: {} }).map((p) => p.id)).toEqual(['projects', 'files', 'git', 'db', 'ssh']);
    expect(railPagesFor('agent', all)[0].id).toBe('agents');
    expect(railPagesFor('agent', all).map((p) => p.id)).not.toContain('monitor');
  });
  it('keeps a stored pin of the Library and draws no tile for it', () => {
    const stored = { cli: { library: true, usage: true }, agent: { library: false } };
    expect(normalizeRailPins(stored, undefined)).toEqual(stored);
    // Another pin does not drop it.
    expect(withRailPin({ railPins: stored }, 'cli', 'git', false).railPins).toEqual({ cli: { git: false, library: true, usage: true }, agent: { library: false } });
    expect(railPagesFor('cli', all).map((p) => p.id)).not.toContain('library');
    expect(pinnedPages('cli', stored, all).map((p) => p.id)).toEqual(['projects', 'files', 'git', 'db', 'ssh', 'usage']);
  });
  it('writes sidePanels in sync for monitor and waiting', () => {
    expect(withRailPin({}, 'cli', 'monitor', true)).toEqual({ railPins: { cli: { monitor: true } }, sidePanels: { monitor: true } });
    expect(withRailPin({ railPins: { cli: { monitor: true } }, sidePanels: { monitor: true } }, 'cli', 'monitor', false)).toEqual({ railPins: undefined, sidePanels: undefined });
    expect(withRailPin({}, 'agent', 'dashboard', false)).toEqual({ railPins: { agent: { dashboard: false } }, sidePanels: undefined });
  });
  it('the Rust page table mirrors RAIL_PAGES', () => {
    const rust = readFileSync('src-tauri/crates/unimux-state/src/normalize/shell.rs', 'utf8');
    const rows = [...rust.matchAll(/\("([A-Za-z]+)", "(cli|agent|both)"\)/g)].map((m) => [m[1], m[2]]);
    expect(rows).toEqual(RAIL_PAGES.map((p) => [p.id, p.mode]));
  });
});
