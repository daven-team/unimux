import { expect, it } from 'vitest';
import { activeWorkspaceKey, workspaceOrder, reorderWorkspace } from '../src/shared/workspaceOrder';

it('preserves mixed card order while dropping closed cards and appending new ones', () => {
  expect(workspaceOrder(['file:a', 'sftp', 'grid:a', 'closed'], ['grid:a', 'grid:b', 'file:a', 'sftp']))
    .toEqual(['file:a', 'sftp', 'grid:a', 'grid:b']);
});
it('moves files across grids and SFTP in either direction', () => {
  const cards = ['grid:a', 'file:a', 'sftp', 'grid:b'];
  expect(reorderWorkspace(cards, 'file:a', 'grid:b', true)).toEqual(['grid:a', 'sftp', 'grid:b', 'file:a']);
  expect(reorderWorkspace(cards, 'grid:b', 'grid:a', false)).toEqual(['grid:b', 'grid:a', 'file:a', 'sftp']);
  expect(reorderWorkspace(cards, 'missing', 'grid:a', false)).toBe(cards);
});
it('picks the visible workspace: SFTP, then a file, then the grid; with a page in front no strip tab is', () => {
  const base = { pageActive: false, fileId: null, gridId: null };
  expect(activeWorkspaceKey({ ...base, pageActive: true, sftpActive: true, fileId: 'f', gridId: 'g' })).toBeNull();
  expect(activeWorkspaceKey({ ...base, sftpActive: true, fileId: 'f', gridId: 'g' })).toBe('sftp');
  expect(activeWorkspaceKey({ ...base, sftpActive: true, form: 'sshHost', gridId: 'g' })).toBe('form:sshHost');
  expect(activeWorkspaceKey({ ...base, fileId: 'f', gridId: 'g' })).toBe('file:f');
  expect(activeWorkspaceKey({ ...base, gridId: 'g' })).toBe('grid:g');
  expect(activeWorkspaceKey(base)).toBeNull();
});
