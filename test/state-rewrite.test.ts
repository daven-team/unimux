// The copy of a user's state that scripts/verify-real-data-upgrade.mjs starts the app on: nothing in it reaches a real folder,
// program or server, and what is data stays as it was.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fillPlaceholders } from '../scripts/restart-lib.mjs';
// @ts-expect-error plain ESM script without types
import { changedAfter } from '../scripts/state-compare.mjs';
// @ts-expect-error plain ESM script without types
import { inventory, missingAfter } from '../scripts/state-inventory.mjs';
// @ts-expect-error plain ESM script without types
import { RULES, holdsForeignHost, holdsForeignPath, leftovers, placesToRule, rewriteState, ruleOf } from '../scripts/state-rewrite.mjs';
// @ts-expect-error plain ESM script without types
import { leavesOf, stateType } from '../scripts/state-types.mjs';
// @ts-expect-error plain ESM script without types
import { worstCaseState } from '../scripts/state-worst-case.mjs';
import { normalizeState } from '../src/shared/state';
import type { AppState } from '../src/shared/types';

const ROOT = 'C:\\Temp\\unimux-real-data-x';
const NOW = 1_800_000_000_000;
const rewrite = (state: unknown) => rewriteState(state, { root: ROOT, platform: 'win32' });
const rich = () => JSON.parse(fillPlaceholders(readFileSync('test/fixtures/state-1.2.8-rich.json', 'utf8'), {
  PROJECT_A: 'C:\\work\\sklep', PROJECT_B: 'D:\\work\\b', DATA: 'C:\\Users\\x\\AppData\\Roaming\\unimux',
}));

type Type = { leaf?: string; fields?: Record<string, Type | null>; items?: Type; values?: Type };
/** A state with `text` in every place that can hold text, and every switch on: made from the types, not from a list. */
function filled(type: Type, text: string): unknown {
  if (type.fields || type.values) {
    const out = Object.fromEntries(Object.entries(type.fields ?? {}).flatMap(([key, field]) => (field ? [[key, filled(field, text)]] : [])));
    return type.values ? { ...out, k: filled(type.values, text) } : out;
  }
  if (type.items) return [filled(type.items, text)];
  return type.leaf === 'number' ? 5432 : type.leaf === 'boolean' ? true : text;
}

describe('the rules of the rewrite', () => {
  it('cover every text, switch and port of the types of the state', () => {
    expect(placesToRule().filter((place: string) => ruleOf(place) === undefined)).toEqual([]);
  });
  it('have no place that the types do not have', () => {
    const places = leavesOf(stateType()).map(([place]: [string]) => place);
    expect(RULES.filter((r: { matches: RegExp }) => !places.some((place: string) => r.matches.test(place))).map((r: { place: string }) => r.place)).toEqual([]);
  });
  it('leave no field as it is that is named like a folder, a program or a host', () => {
    const named = /(?:path|dir|cwd|file|worktree|address|host|url|command|args|binary)s?(?:\[\]|\{\})?$/i;
    const kept = placesToRule().filter((place: string) => named.test(place) && ['id', 'keep', 'text'].includes(ruleOf(place)));
    // Switches, ids of profiles, and the argument types in the name of a database function.
    expect(kept).toEqual(['presets[].cells[].worktree', 'detachedWindows[].target.reopen.ref.args', 'settings.sshStatusBarItems.host', 'settings.mcpServers[].scope.profiles[]', 'settings.memberWorktrees']);
  });
});

describe('a rewritten state', () => {
  it.each(['C:\\Klienci\\tajne', '\\\\nas\\share\\x', '/home/anna/x', '~/x', 'https://firma.example/x', 'db.firma.example', '10.1.2.3', 'fe80::1', '--dir=C:\\x', 'root@web.example'])(
    'holds %s in no place but the user\'s own words and ids', (text) => {
      const evil = filled(stateType(), text);
      const { state } = rewrite(evil);
      expect(leftovers(state, { root: ROOT }).filter((place: string) => ruleOf(place) !== 'id')).toEqual([]);
      const places = new Map(leavesOf(stateType()));
      const walk = (value: unknown, place: string, type: Type): string[] => {
        if (Array.isArray(value)) return value.flatMap((item) => walk(item, `${place}[]`, type.items!));
        if (value && typeof value === 'object') return Object.entries(value).flatMap(([key, item]) => (type.fields?.[key] ? walk(item, place ? `${place}.${key}` : key, type.fields[key]!) : walk(item, `${place}{}`, type.values!)));
        return value === text && places.has(place) ? [place] : [];
      };
      expect(walk(state, '', stateType()).filter((place) => !['id', 'text'].includes(ruleOf(place)))).toEqual([]);
    });

  it('starts nothing: no cell, no session, no command, no schedule', () => {
    const { state, counts } = rewrite(worstCaseState(NOW));
    const cells = state.projects.flatMap((p: AppState['projects'][number]) => [...p.tabs, ...p.archive].flatMap((t) => t.cells));
    expect(cells.every((c: AppState['projects'][number]['tabs'][number]['cells'][number]) => c.heldBack === true && !c.ssh?.resume && (!c.promptQueue || c.promptQueue.paused === 'user'))).toBe(true);
    expect(state.profiles.every((p: AppState['profiles'][number]) => p.args === '')).toBe(true);
    expect(state.sshHosts.every((h: AppState['sshHosts'][number]) => h.address === '127.0.0.1' && h.port === 1 && !h.reconnectOnStart && h.startupCommand === 'true')).toBe(true);
    expect(state.dbConnections.map((c: AppState['dbConnections'][number]) => [c.host, c.port, c.ssh?.dbHost, c.ssh?.dbPort])).toEqual([
      ['127.0.0.1', 1, undefined, undefined], ['127.0.0.1', 1, undefined, undefined], ['127.0.0.1', 1, '127.0.0.1', 1], ['127.0.0.1', 1, undefined, undefined], ['', 0, undefined, undefined]]);
    expect(state.automation.paused).toBe(true);
    expect(state.settings).toMatchObject({
      accountSwitch: { enabled: false, codex: false, mode: 'switch' }, resumeAfterLoginChange: false, sshRestoreSessions: false, updateMode: 'manual', backgroundLoad: 'visible', dashboardScriptsPaused: true,
    });
    expect(Object.values(counts).every((n) => typeof n === 'number')).toBe(true);
  });

  it('gives one real path one scratch path, however it is written, and keeps every id and word', () => {
    const before = worstCaseState(NOW);
    before.projects[5].path = 'c:/klienci/ZAŻÓŁĆ gęślą/projekt 0/';
    const { state, dirs, files } = rewrite(before);
    expect(state.projects[5].path).toBe(state.projects[0].path);
    expect(new Set(dirs).size).toBe(dirs.length);
    expect([...dirs, ...files].every((path: string) => path.startsWith(`${ROOT}\\`))).toBe(true);
    // The detached tab, its id and its place in the strip still name the same file.
    const local = state.detachedWindows[2].target;
    expect(JSON.parse(local.fileId)).toEqual(['local', local.reopen.path]);
    expect(state.workspaceOrder).toContain(`file:${local.fileId}`);
    const inProject = state.detachedWindows[1].target;
    expect(JSON.parse(inProject.fileId)).toEqual([state.projects[0].id, inProject.reopen.relativePath]);
    expect(files).toContain(`${state.projects[0].path}\\${inProject.reopen.relativePath}`);
    expect(missingAfter(inventory(before), { ...inventory(state), snippetCount: 250 })).toEqual([]);
    expect(state.notes).toEqual(before.notes);
    expect(state.snippets).toEqual(before.snippets);
  });

  it('does not change the state it was given', () => {
    const before = worstCaseState(NOW);
    rewrite(before);
    expect(before).toEqual(worstCaseState(NOW));
  });

  it.each([['the rich 1.2.8 seed', rich], ['the worst case', () => worstCaseState(NOW)]])('of %s is whole, and still is after this version loaded it', (_name, make) => {
    const { state } = rewrite(make());
    expect(leftovers(state, { root: ROOT })).toEqual([]);
    const loaded = normalizeState(structuredClone(state), 'win32');
    expect(missingAfter(inventory(state), inventory(loaded), { snippetIdsMayChange: true })).toEqual([]);
    expect(changedAfter(state, loaded, Date.now())).toEqual([]);
  });
});

describe('the check before the start', () => {
  const whole = () => rewrite(worstCaseState(NOW)).state;
  const refused = (change: (state: ReturnType<typeof whole>) => void) => { const s = whole(); change(s); return leftovers(s, { root: ROOT }); };
  it('refuses a path outside the scratch, also one that climbs out of it', () => {
    expect(refused((s) => { s.projects[0].path = 'C:\\Klienci'; })).toEqual(['projects[].path']);
    expect(refused((s) => { s.projects[0].path = `${ROOT}\\..\\x`; })).toEqual(['projects[].path']);
    expect(refused((s) => { s.projects[0].path = `${ROOT}-other\\x`; })).toEqual(['projects[].path']);
    expect(refused((s) => { s.workspaceOrder.push('file:["local","D:\\\\x.txt"]'); })).toEqual(['workspaceOrder[]']);
  });
  it('refuses a real host or port, also in a field the types do not know, without naming the value', () => {
    expect(refused((s) => { s.sshHosts[0].address = 'nas-biuro'; s.sshHosts[1].port = 22; })).toEqual(['sshHosts[].address', 'sshHosts[].port']);
    expect(refused((s) => { s.sshHosts[0].via = 'x'; })).toEqual(['sshHosts[] (a field the types do not know)']);
    expect(refused((s) => { s.settings.other = { a: ['http://firma.example'] }; })).toEqual(['settings (a field the types do not know)']);
  });
  it('refuses what would start by itself', () => {
    expect(refused((s) => { delete s.projects[0].tabs[0].cells[0].heldBack; })).toEqual(['projects[].tabs[].cells[].heldBack']);
    expect(refused((s) => { s.sshHosts[0].reconnectOnStart = true; s.profiles[0].args = '-x'; }).sort()).toEqual(['profiles[].args', 'sshHosts[].reconnectOnStart']);
  });
});

describe('what a text holds', () => {
  it.each(['Ctrl+/', 'feat/login', 'openai/gpt-5.1', 'gemini-2.5-pro', '22:30', 'unimux:reviewer', '#3b82f6', '1.2.8'])('nothing real in %s', (text) => {
    expect([holdsForeignPath(text), holdsForeignHost(text)]).toEqual([false, false]);
  });
  it.each(['http://127.0.0.1:1/', 'localhost', '127.0.0.1:3', '::1'])('this computer in %s', (text) => expect(holdsForeignHost(text)).toBe(false));
});

describe('changedAfter', () => {
  const at = Date.now();
  const before = () => rewrite(worstCaseState(at)).state;
  const changes = (change: (state: ReturnType<typeof before>) => void) => { const after = { ...before(), libraryOpen: false }; change(after); return changedAfter(before(), after, at); };
  it('finds nothing in the same state, and nothing in what was added', () => {
    expect(changes((s) => { s.settings.railPins = {}; s.notes[0].extra = 1; s.projects.push({ id: 'new', tabs: [] }); })).toEqual([]);
  });
  it('names a changed entry by its list and id only', () => {
    expect(changes((s) => { s.notes[3].text += '.'; s.snippets[7].values = undefined; s.snippets[2].text = ''; s.projects[0].tabs[0].layout.cols = 9; s.projects[4].archive[0].cells = []; s.settings.shortcuts = {}; s.sidebarWidth = 1; s.automation.tasks[0].status = 'cancelled'; }))
      .toEqual([`tabs: ${before().projects[0].tabs[0].id}`, `archive: ${before().projects[4].archive[0].id}`, 'notes: note-3', 'snippets: snippet-2', `tasks: ${before().automation.tasks[0].id}`, 'settings: shortcuts', 'state: sidebarWidth']);
  });
  it('sees a changed order and lost entries of the lists without an inventory', () => {
    expect(changes((s) => { s.notes.reverse(); s.detachedWindows.pop(); s.automation.tasks = s.automation.tasks.slice(1); }))
      .toEqual(['notes: order', `detachedWindows: ${before().detachedWindows[5].id}`, `tasks: ${before().automation.tasks[0].id}`]);
  });
  it('accepts what a start changes: old finished tasks, a task without its agent, new snippet ids, closed file tabs, notices to an old agent', () => {
    expect(changes((s) => {
      s.automation.tasks.pop(); s.automation.tasks[2].status = 'cancelled'; s.snippets[25].id = 'other'; s.workspaceOrder = s.workspaceOrder.filter((key: string) => key.startsWith('grid:'));
      for (const c of s.projects[0].tabs[1].cells) if (c.promptQueue) c.promptQueue.items = c.promptQueue.items.filter((i: { auto?: boolean }) => !i.auto);
    })).toEqual([]);
  });
});
