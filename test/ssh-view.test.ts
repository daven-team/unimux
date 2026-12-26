import { describe, expect, it } from 'vitest';
import type { SshHost, SshSessionState } from '../src/shared/ssh';
import { filterHosts, formDirty, hostFormDirty, hostToDraft } from '../src/shared/ssh';
import { hostRows, hostTileState, menuHosts, visibleSelection } from '../src/shared/sshView';

const host = (id: string, label: string, group?: string): SshHost => ({ id, label, address: `${label}.example`, port: 22, username: 'u', createdAt: 0, updatedAt: 0, ...(group ? { group } : {}) });
const session = (cellId: string, phase: SshSessionState['phase']): SshSessionState => ({ cellId, hostId: 'h1', phase, since: 0 });

describe('hostTileState', () => {
  it('shows the best state of the cells that run the host', () => {
    const cells = [{ id: 'c1', ssh: { hostId: 'h1' } }, { id: 'c2', ssh: { hostId: 'h1' } }, { id: 'c3' }];
    expect(hostTileState('h1', cells, {})).toBe('idle');
    expect(hostTileState('h1', cells, { c1: session('c1', 'error') })).toBe('error');
    expect(hostTileState('h1', cells, { c1: session('c1', 'error'), c2: session('c2', 'authenticating') })).toBe('connecting');
    expect(hostTileState('h1', cells, { c1: session('c1', 'connected'), c2: session('c2', 'error') })).toBe('connected');
    expect(hostTileState('h2', cells, { c1: session('c1', 'connected') })).toBe('idle');
    // The question of one cell is the mark of its host, as in the head of that cell.
    expect(hostTileState('h1', cells, { c1: session('c1', 'connected'), c2: session('c2', 'verifying' as never) }, { c2: {} })).toBe('waiting');
    expect(hostTileState('h2', cells, {}, { c2: {} })).toBe('idle');
  });
});

describe('menuHosts', () => {
  it('lists groups first, at most 12, and says when there are more (R14)', () => {
    const hosts = [host('a', 'zeta'), host('b', 'alpha', 'prod'), ...Array.from({ length: 12 }, (_, i) => host(`x${i}`, `h${String(i).padStart(2, '0')}`, 'lab'))];
    const { shown, more } = menuHosts(hosts);
    expect(shown).toHaveLength(12);
    expect(shown[0].group).toBe('lab');
    expect(more).toBe(true);
    expect(menuHosts([host('a', 'one')])).toEqual({ shown: [host('a', 'one')], more: false });
  });
});

describe('hostRows', () => {
  const hosts = [host('a', 'web-2', 'lab'), host('b', 'web-1', 'lab'), host('c', 'pi'), host('d', 'db', 'prod')];
  const names = (rows: ReturnType<typeof hostRows>) => rows.map((row) => (row.type === 'group' ? `[${row.name}]` : row.host.label));
  it('puts the hosts under their groups by name, the ones without a group last', () => {
    expect(names(hostRows(hosts, '', []))).toEqual(['[lab]', 'web-1', 'web-2', '[prod]', 'db', '[null]', 'pi']);
  });
  it('is one plain list while no host has a group', () => {
    expect(names(hostRows([host('c', 'pi'), host('e', 'nas')], '', []))).toEqual(['nas', 'pi']);
    expect(hostRows([], '', [])).toEqual([]);
  });
  it('folds a group to its heading, which still knows its hosts; a search looks into folded ones too', () => {
    const rows = hostRows(hosts, '', ['lab', '']);
    expect(names(rows)).toEqual(['[lab]', '[prod]', 'db', '[null]']);
    expect(rows[0]).toMatchObject({ isOpen: false, hosts: [{ id: 'b' }, { id: 'a' }] });
    expect(names(hostRows(hosts, 'web', ['lab']))).toEqual(['[lab]', 'web-2', 'web-1']);
  });
});

describe('search and the multi-selection (0.9.2 polish)', () => {
  const hosts = [host('a', 'web-1', 'lab'), host('b', 'web-2', 'lab'), host('c', 'pi')];
  it('keeps only the selected hosts the search still shows, so the grid count matches what is visible', () => {
    expect(visibleSelection(['a', 'c'], filterHosts(hosts, 'pi'))).toEqual(['c']);
    expect(visibleSelection(['a', 'b'], filterHosts(hosts, 'web'))).toEqual(['a', 'b']);
    expect(visibleSelection(['a', 'b'], filterHosts(hosts, 'zzz'))).toEqual([]);
    expect(visibleSelection(['a', 'c'], filterHosts(hosts, ''))).toEqual(['a', 'c']);
    expect(visibleSelection([], hosts)).toEqual([]);
  });
});

describe('unsaved changes in the pane (0.9.2 final)', () => {
  const saved: SshHost = { ...host('h1', 'web', 'lab'), tags: ['prod'], startupCommand: 'ls' };
  it('counts a host form as unsaved only when it differs from the saved host or something is typed', () => {
    expect(hostFormDirty(saved, hostToDraft(saved), { tag: '', password: '' })).toBe(false);
    expect(hostFormDirty(saved, { ...hostToDraft(saved), label: 'web ' }, { tag: '', password: '' })).toBe(false);
    expect(hostFormDirty(saved, { ...hostToDraft(saved), address: 'other.example' }, { tag: '', password: '' })).toBe(true);
    expect(hostFormDirty(saved, { ...hostToDraft(saved), tags: [] }, { tag: '', password: '' })).toBe(true);
    expect(hostFormDirty(saved, { ...hostToDraft(saved), color: '#ff0000' }, { tag: '', password: '' })).toBe(true);
    expect(hostFormDirty(saved, hostToDraft(saved), { tag: 'x', password: '' })).toBe(true);
    expect(hostFormDirty(saved, hostToDraft(saved), { tag: '', password: 'typed' })).toBe(true);
    // "Nowy host": clean until something is typed.
    expect(hostFormDirty(undefined, hostToDraft(undefined), { tag: '', password: '' })).toBe(false);
    expect(hostFormDirty(undefined, { ...hostToDraft(undefined), address: 'a' }, { tag: '', password: '' })).toBe(true);
  });

  it('counts a key form as unsaved when any field holds text or an import draft waits', () => {
    expect(formDirty(['', '  ', undefined, null, false])).toBe(false);
    expect(formDirty(['', 'label'])).toBe(true);
    expect(formDirty(['', 'draft-id'])).toBe(true);
  });
});

describe('host form after Zapisz (0.9.2 final)', () => {
  it('is clean when the form equals what was saved, also with an empty label or a padded port', () => {
    const saved: SshHost = { ...host('h1', 'web.example'), label: 'web.example', address: 'web.example' };
    expect(hostFormDirty(saved, { ...hostToDraft(saved), label: '' }, { tag: '', password: '' })).toBe(false);
    expect(hostFormDirty(saved, { ...hostToDraft(saved), port: '022' }, { tag: '', password: '' })).toBe(false);
    expect(hostFormDirty(saved, { ...hostToDraft(saved), port: 'x' }, { tag: '', password: '' })).toBe(true);
  });
});
