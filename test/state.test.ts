import { describe, expect, it } from 'vitest';
import { layoutForCount } from '../src/shared/layout';
import {
  addCell, addProject, addSshHost, addTab, CELL_COLORS, nextCellColor, clearSshKeyRefs, closeTab, defaultState, duplicateSshHost, ensureShellProfile, findCell,
  moveProject, moveSnippet, normalizeState, removeCell, removeProject, removeSshHost, restoreTab, updateCell, updateSshHost, upsertPreset, upsertSnippet,
} from '../src/shared/state';
import { mergeStateEdit } from '../src/shared/stateEdits';

function withProject() {
  let s = defaultState();
  s = addProject(s, { name: 'bot', path: 'D:\\Projekty\\bot' });
  return { s, p: s.projects[0] };
}

describe('state', () => {
  it('a grid without a name gets one in the language of the user, with a number no other grid has in any language', () => {
    const { s, p } = withProject();
    const named = (state: typeof s, language: 'pl' | 'de' | null) => addTab({ ...state, settings: { ...state.settings, language } }, p.id, { layout: layoutForCount(1), cells: [] });
    const three = named(named(named(s, null), 'pl'), 'de');
    expect(three.projects[0].tabs.map((t) => t.name)).toEqual(['Grid 1', 'Siatka 2', 'Raster 3']);
    const own = { ...three, projects: [{ ...three.projects[0], tabs: three.projects[0].tabs.filter((t) => t.name !== 'Siatka 2') }] };
    expect(named(own, 'pl').projects[0].tabs.at(-1)!.name).toBe('Siatka 2');
  });
  it('defaultState ships the default profiles', () => {
    const s = defaultState();
    expect(s.profiles.map((p) => p.cli)).toEqual(['claude', 'codex', 'shell']);
    expect(s.projects).toEqual([]);
  });

  it('addProject activates the new project', () => {
    const { s, p } = withProject();
    expect(s.activeProjectId).toBe(p.id);
    expect(p.name).toBe('bot');
  });

  it('addTab creates one cell per area and activates the tab', () => {
    const { s: s0, p } = withProject();
    const s = addTab(s0, p.id, { layout: layoutForCount(4), cells: Array(4).fill({ profileId: 'claude' }) });
    const proj = s.projects[0];
    expect(proj.tabs).toHaveLength(1);
    expect(proj.tabs[0].cells).toHaveLength(4);
    expect(proj.activeTabId).toBe(proj.tabs[0].id);
    expect(new Set(proj.tabs[0].cells.map((c) => c.id)).size).toBe(4);
  });

  it('colors new grids, preserves explicit colors and retains them when restored', () => {
    const { s: s0, p } = withProject();
    const input = { layout: layoutForCount(1), cells: [{ profileId: 'shell' }] };
    let s = addTab(s0, p.id, input);
    s = addTab(s, p.id, input);
    expect(s.projects[0].tabs.map((tab) => tab.color)).toEqual(CELL_COLORS.slice(0, 2));
    s = addTab(s, p.id, { ...input, color: '#123456' });
    const tab = s.projects[0].tabs.at(-1)!;
    expect(tab.color).toBe('#123456');
    s = restoreTab(closeTab(s, p.id, tab.id), p.id, tab.id);
    expect(s.projects[0].tabs.at(-1)!.color).toBe('#123456');
  });

  it('closeTab archives it with sessions and restoreTab brings it back', () => {
    const { s: s0, p } = withProject();
    let s = addTab(s0, p.id, { layout: layoutForCount(1), cells: [{ profileId: 'claude' }] });
    const tab = s.projects[0].tabs[0];
    s = updateCell(s, tab.cells[0].id, { session: { cli: 'claude', id: 'abc' }, heldBack: true });
    s = closeTab(s, p.id, tab.id);
    expect(s.projects[0].tabs).toHaveLength(0);
    expect(s.projects[0].archive[0].cells[0].session).toEqual({ cli: 'claude', id: 'abc' });
    s = restoreTab(s, p.id, s.projects[0].archive[0].id);
    expect(s.projects[0].tabs[0].cells[0].session?.id).toBe('abc');
    expect(s.projects[0].tabs[0].cells[0]).not.toHaveProperty('heldBack');
    expect(s.projects[0].archive).toHaveLength(0);
  });

  it('archive keeps at most 50 tabs', () => {
    let { s, p } = withProject();
    for (let i = 0; i < 55; i++) {
      s = addTab(s, p.id, { layout: layoutForCount(1), cells: [{ profileId: 'shell' }] });
      s = closeTab(s, p.id, s.projects[0].tabs[0].id);
    }
    expect(s.projects[0].archive).toHaveLength(50);
  });

  it('addCell grows the layout and removeCell shrinks it', () => {
    const { s: s0, p } = withProject();
    let s = addTab(s0, p.id, { layout: layoutForCount(4), cells: Array(4).fill({ profileId: 'codex' }) });
    const tabId = s.projects[0].tabs[0].id;
    s = addCell(s, p.id, tabId, 'claude');
    let tab = s.projects[0].tabs[0];
    expect(tab.cells).toHaveLength(5);
    expect(tab.layout).toMatchObject({ cols: 3, rows: 2 });
    s = removeCell(s, p.id, tabId, tab.cells[0].id);
    tab = s.projects[0].tabs[0];
    expect(tab.cells).toHaveLength(4);
    expect(tab.layout.areas).toHaveLength(4);
  });

  it('removing the last cell closes the tab', () => {
    const { s: s0, p } = withProject();
    let s = addTab(s0, p.id, { layout: layoutForCount(1), cells: [{ profileId: 'shell' }] });
    const tab = s.projects[0].tabs[0];
    s = removeCell(s, p.id, tab.id, tab.cells[0].id);
    expect(s.projects[0].tabs).toHaveLength(0);
  });

  it('removeProject activates another project', () => {
    let s = defaultState();
    s = addProject(s, { name: 'a', path: 'A' });
    s = addProject(s, { name: 'b', path: 'B' });
    const b = s.projects[1];
    s = removeProject(s, b.id);
    expect(s.activeProjectId).toBe(s.projects[0].id);
  });

  it('gives every new cell its own accent color and repeats the palette only after it is used up', () => {
    const { s, p } = withProject();
    let state = addTab(s, p.id, { layout: layoutForCount(4), cells: [{ profileId: 'shell' }] });
    const tab = state.projects[0].tabs.at(-1)!;
    expect(tab.cells.map((c) => c.color)).toEqual(CELL_COLORS.slice(0, 4));
    state = addCell(state, p.id, tab.id, 'shell');
    expect(state.projects[0].tabs.at(-1)!.cells.map((c) => c.color)).toEqual(CELL_COLORS.slice(0, 5));
    const big = addTab(s, p.id, { layout: layoutForCount(20), cells: [{ profileId: 'shell' }] }).projects[0].tabs.at(-1)!;
    expect(new Set(big.cells.map((c) => c.color)).size).toBe(20);
  });

  it('keeps explicit colors and fills the first free color after a cell was removed', () => {
    const { s, p } = withProject();
    let state = addTab(s, p.id, { layout: layoutForCount(3), cells: [{ profileId: 'shell', color: '#123456' }, { profileId: 'shell' }, { profileId: 'shell' }] });
    const tab = state.projects[0].tabs.at(-1)!;
    expect(tab.cells.map((c) => c.color)).toEqual(['#123456', CELL_COLORS[0], CELL_COLORS[1]]);
    state = removeCell(state, p.id, tab.id, tab.cells[1].id);
    state = addCell(state, p.id, tab.id, 'shell');
    expect(state.projects[0].tabs.at(-1)!.cells.map((c) => c.color)).toEqual(['#123456', CELL_COLORS[1], CELL_COLORS[0]]);
    state = addCell(state, p.id, tab.id, 'shell', { color: '#abcdef' });
    expect(state.projects[0].tabs.at(-1)!.cells.at(-1)!.color).toBe('#abcdef');
    expect(nextCellColor([...CELL_COLORS, '#111111'])).toBe(CELL_COLORS[21 % CELL_COLORS.length]);
  });

  it('normalizeState defaults the update mode to manual and migrates the old boolean', () => {
    const raw = JSON.parse(JSON.stringify(defaultState()));
    delete raw.settings.updateMode;
    expect(defaultState().settings.updateMode).toBe('manual');
    expect(normalizeState(JSON.parse(JSON.stringify(raw)))!.settings.updateMode).toBe('manual');
    raw.settings.autoInstallUpdates = true;
    expect(normalizeState(JSON.parse(JSON.stringify(raw)))!.settings.updateMode).toBe('ask');
    raw.settings.autoInstallUpdates = false;
    expect(normalizeState(JSON.parse(JSON.stringify(raw)))!.settings.updateMode).toBe('manual');
    raw.settings.autoInstallUpdates = 'no';
    expect(normalizeState(JSON.parse(JSON.stringify(raw)))!.settings.updateMode).toBe('manual');
    raw.settings.updateMode = 'ask';
    raw.settings.autoInstallUpdates = true;
    expect(normalizeState(JSON.parse(JSON.stringify(raw)))!.settings.updateMode).toBe('ask');
    // The retired silent 'auto' mode wanted automatic updates, which now ask first.
    raw.settings.updateMode = 'auto';
    expect(normalizeState(JSON.parse(JSON.stringify(raw)))!.settings.updateMode).toBe('ask');
    raw.settings.updateMode = 'manual';
    raw.settings.autoInstallUpdates = true;
    expect(normalizeState(JSON.parse(JSON.stringify(raw)))!.settings.updateMode).toBe('manual');
    raw.settings.updateMode = 'bogus';
    raw.settings.autoInstallUpdates = true;
    expect(normalizeState(JSON.parse(JSON.stringify(raw)))!.settings.updateMode).toBe('ask');
    raw.settings.autoInstallUpdates = false;
    expect(normalizeState(JSON.parse(JSON.stringify(raw)))!.settings.updateMode).toBe('manual');
  });

  it('normalizeState keeps alerts.notifyWhenFocused off unless explicitly on', () => {
    const raw = JSON.parse(JSON.stringify(defaultState()));
    expect(defaultState().settings.alerts.notifyWhenFocused).toBe(false);
    delete raw.settings.alerts.notifyWhenFocused;
    expect(normalizeState(JSON.parse(JSON.stringify(raw)))!.settings.alerts.notifyWhenFocused).toBe(false);
    raw.settings.alerts.notifyWhenFocused = true;
    expect(normalizeState(JSON.parse(JSON.stringify(raw)))!.settings.alerts.notifyWhenFocused).toBe(true);
    raw.settings.alerts.notifyWhenFocused = 'yes';
    expect(normalizeState(JSON.parse(JSON.stringify(raw)))!.settings.alerts.notifyWhenFocused).toBe(false);
  });

  it('normalizeState folds retired profiles into claude/codex', () => {
    const { s: s0, p } = withProject();
    const old = addTab(s0, p.id, { layout: layoutForCount(2), cells: [{ profileId: 'claude-opus' }, { profileId: 'codex-high' }] });
    const raw = { ...old, profiles: [...old.profiles, { id: 'claude-opus', name: 'Claude Opus', cli: 'claude', args: '--model opus', color: '#fff' }] };
    const s = normalizeState(JSON.parse(JSON.stringify(raw)))!;
    expect(s.profiles.map((x) => x.id)).toEqual(['claude', 'codex', 'shell']);
    expect(s.projects[0].tabs[0].cells.map((c) => c.profileId)).toEqual(['claude', 'codex']);
  });

  it('keeps cell names and startup prompts from the tab input', () => {
    const { s: s0, p } = withProject();
    const s = addTab(s0, p.id, { layout: layoutForCount(1), cells: [{ profileId: 'claude', name: ' backend ', startupPrompt: 'zrób X' }] });
    expect(s.projects[0].tabs[0].cells[0]).toMatchObject({ name: 'backend', startupPrompt: 'zrób X' });
  });

  it('moveSnippet reorders', () => {
    let s = defaultState();
    for (const id of ['a', 'b', 'c']) s = upsertSnippet(s, { id, name: id, text: id, autoSend: false });
    expect(moveSnippet(s, 'c', 'a').snippets.map((x) => x.id)).toEqual(['c', 'a', 'b']);
    expect(moveSnippet(s, 'a', null).snippets.map((x) => x.id)).toEqual(['b', 'c', 'a']);
  });

  it('moves projects before or after a target in either direction without changing the active project', () => {
    let s = defaultState();
    for (const name of ['a', 'b', 'c']) s = addProject(s, { name, path: name });
    const [a, b, c] = s.projects;
    const names = (state: typeof s) => state.projects.map((p) => p.name);
    expect(names(moveProject(s, a.id, b.id, 'before'))).toEqual(['a', 'b', 'c']);
    expect(names(moveProject(s, a.id, b.id, 'after'))).toEqual(['b', 'a', 'c']);
    expect(names(moveProject(s, c.id, a.id, 'before'))).toEqual(['c', 'a', 'b']);
    expect(names(moveProject(s, c.id, a.id, 'after'))).toEqual(['a', 'c', 'b']);
    const moved = moveProject(s, a.id, null);
    expect(names(moved)).toEqual(['b', 'c', 'a']);
    expect(moved.activeProjectId).toBe(s.activeProjectId);
    expect(moved.projects[2]).toBe(a);
    expect(moveProject(s, b.id, b.id)).toBe(s);
    expect(moveProject(s, b.id, 'missing')).toBe(s);
  });

  it('moves snippets below a target, to the end, and past hidden project snippets', () => {
    let s = defaultState();
    for (const id of ['a', 'hidden', 'b', 'c']) s = upsertSnippet(s, { id, name: id, text: id, autoSend: false, projectId: id === 'hidden' ? 'another-project' : undefined });
    expect(moveSnippet(s, 'a', 'b', 'after').snippets.map((x) => x.id)).toEqual(['hidden', 'b', 'a', 'c']);
    expect(moveSnippet(s, 'c', 'b', 'after').snippets.map((x) => x.id)).toEqual(['a', 'hidden', 'b', 'c']);
    expect(moveSnippet(s, 'a', 'c', 'after').snippets.map((x) => x.id)).toEqual(['hidden', 'b', 'c', 'a']);
    expect(moveSnippet(s, 'c', 'c', 'after')).toBe(s);
  });

  it('findCell locates project/tab/cell', () => {
    const { s: s0, p } = withProject();
    const s = addTab(s0, p.id, { layout: layoutForCount(2), cells: [{ profileId: 'a' }, { profileId: 'b' }] });
    const cell = s.projects[0].tabs[0].cells[1];
    expect(findCell(s, cell.id)?.cell.profileId).toBe('b');
    expect(findCell(s, 'nope')).toBeNull();
  });

  it('keeps a saved appearance normalized and drops an invalid one', () => {
    const { s } = withProject();
    const raw = (appearance: unknown) => JSON.parse(JSON.stringify({ ...s, settings: { ...s.settings, appearance } }));
    expect(normalizeState(raw({ cellGap: 9, density: 'compact', extra: true }))!.settings.appearance).toEqual({ cellGap: 10, density: 'compact' });
    expect(normalizeState(raw({ cellGap: 'wide', density: 'tiny' }))!.settings).not.toHaveProperty('appearance');
    expect(normalizeState(raw([14]))!.settings).not.toHaveProperty('appearance');
  });
});

describe('ssh hosts in state', () => {
  const H = (n: number) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, label: `h${n}`, address: `h${n}.example`, port: 22, username: 'u', createdAt: 1, updatedAt: 1 });
  it('starts empty and survives a round trip with cells and presets', () => {
    let { s, p } = withProject();
    expect(s.sshHosts).toEqual([]);
    s = addSshHost(s, H(1));
    s = addTab(s, p.id, { layout: layoutForCount(2), cells: [{ profileId: 'shell', ssh: { hostId: H(1).id } }, { profileId: 'shell' }] });
    s = upsertPreset(s, { id: 'pr', name: 'ssh', layout: layoutForCount(1), cells: [{ profileId: 'shell', worktree: false, sshHostId: H(1).id }] });
    const back = normalizeState(JSON.parse(JSON.stringify(s)))!;
    expect(back.sshHosts).toEqual([H(1)]);
    expect(back.projects[0].tabs[0].cells[0].ssh).toEqual({ hostId: H(1).id });
    expect(back.projects[0].tabs[0].cells[1].ssh).toBeUndefined();
    expect(back.presets[0].cells[0].sshHostId).toBe(H(1).id);
  });
  it('keeps the ref of a cell whose host was deleted and cleans malformed refs', () => {
    const { s: s0, p } = withProject();
    let s = addTab(s0, p.id, { layout: layoutForCount(1), cells: [{ profileId: 'shell', ssh: { hostId: 'gone' } }] });
    s = removeSshHost(s, 'gone');
    const raw = JSON.parse(JSON.stringify(s));
    raw.projects[0].tabs[0].cells.push({ id: 'x', profileId: 'shell', ssh: { hostId: 5, extra: 1 } });
    raw.presets = [{ id: 'p', name: 'n', layout: layoutForCount(1), cells: [{ profileId: 'shell', worktree: false, sshHostId: 9 }] }];
    const back = normalizeState(raw)!;
    expect(back.projects[0].tabs[0].cells[0].ssh).toEqual({ hostId: 'gone' });
    expect(back.projects[0].tabs[0].cells[1].ssh).toBeUndefined();
    expect(back.presets[0].cells[0].sshHostId).toBeUndefined();
  });
  it('updates, duplicates and removes hosts, and clears key references', () => {
    let s = addSshHost(addSshHost(defaultState(), { ...H(1), keyId: 'k' }), { ...H(2), keyId: 'k' });
    s = updateSshHost(s, H(1).id, { label: 'web', keyId: undefined }, 50);
    expect(s.sshHosts[0]).toMatchObject({ label: 'web', updatedAt: 50 });
    expect('keyId' in s.sshHosts[0]).toBe(false);
    s = duplicateSshHost(s, H(2).id, '00000000-0000-4000-8000-000000000009', 60);
    expect(s.sshHosts.map((h) => h.label)).toEqual(['web', 'h2', 'h2 (2)']);
    s = clearSshKeyRefs(s, 'k');
    expect(s.sshHosts.some((h) => h.keyId)).toBe(false);
    expect(removeSshHost(s, H(1).id).sshHosts).toHaveLength(2);
  });
  it('merges concurrent edits of two different hosts', () => {
    const base = addSshHost(addSshHost(defaultState(), H(1)), H(2));
    const current = updateSshHost(base, H(2).id, { label: 'two' }, 2);
    const merged = mergeStateEdit(current, { base, next: updateSshHost(base, H(1).id, { label: 'one' }, 3) });
    expect(merged.sshHosts.map((h) => h.label)).toEqual(['one', 'two']);
  });
  it('finds a shell profile for SSH cells and restores the default one when none is left', () => {
    expect(ensureShellProfile(defaultState()).profileId).toBe('shell');
    const s = { ...defaultState(), profiles: defaultState().profiles.filter((p) => p.cli !== 'shell') };
    const r = ensureShellProfile(s);
    expect(r.profileId).toBe('shell');
    expect(r.s.profiles.find((p) => p.id === 'shell')?.cli).toBe('shell');
  });
  it('uses a fixed fallback id when a non-shell profile already took the shell id', () => {
    const base = defaultState();
    const s = { ...base, profiles: base.profiles.map((p) => (p.cli === 'shell' ? { ...p, id: 'x', cli: 'claude' as const } : p)).filter((p) => p.cli !== 'shell').concat({ ...base.profiles[0], id: 'shell', cli: 'claude' }) };
    const a = ensureShellProfile(s);
    const b = ensureShellProfile(s);
    expect(a.profileId).toBe('ssh-shell');
    expect(b.profileId).toBe(a.profileId);
    expect(a.s.profiles.find((p) => p.id === 'ssh-shell')?.cli).toBe('shell');
  });
  it('keeps settings.dashboardScriptsPaused only when it is true', () => {
    const base = defaultState();
    const paused = (value: unknown) => normalizeState({ ...base, settings: { ...base.settings, dashboardScriptsPaused: value } })!.settings.dashboardScriptsPaused;
    expect(paused(true)).toBe(true);
    for (const value of ['yes', 1, false, undefined]) expect(paused(value)).toBeUndefined();
  });

  it('keeps the line the user wrote about a cell, and loads one without it as before', () => {
    const cell = (note?: unknown) => normalizeState({ version: 1, projects: [{ id: 'p', name: 'P', path: 'C:\\p', activeTabId: 't', tabs: [{ id: 't', name: 'T', layout: layoutForCount(1), cells: [{ id: 'c', profileId: 'claude', ...(note === undefined ? {} : { note }) }] }] }] })!.projects[0].tabs[0].cells[0];
    expect(cell()).toEqual({ id: 'c', profileId: 'claude' });
    expect(cell('  reviews the login ').note).toBe('reviews the login');
    for (const note of ['', ' ', 'x'.repeat(201), 5, null]) expect(cell(note)).toEqual({ id: 'c', profileId: 'claude' });
  });
});
