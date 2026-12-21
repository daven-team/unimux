// test/screen-tour.test.ts
import { describe, expect, it } from 'vitest';
import { SCREENS } from '../scripts/screens/tour.mjs';

describe('screen tour', () => {
  it('has unique kebab-case names and a mode for every screen', () => {
    const names = SCREENS.map((s: any) => s.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter((n: string) => !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(n))).toEqual([]);
    expect(SCREENS.every((s: any) => s.mode === 'cli' || s.mode === 'agent')).toBe(true);
  });
  it('covers every screen of 1.2.9', () => {
    const names = new Set(SCREENS.map((s: any) => s.name));
    for (const n of ['main', 'empty-first-start', 'grid-dialog', 'palette', 'tab-switcher', 'context-menu-cell', 'projects', 'files', 'file-editor',
      'file-preview', 'git', 'git-history', 'git-clone', 'git-publish', 'database', 'sql', 'redis', 'db-connection', 'ssh', 'ssh-session', 'sftp',
      'notes', 'snippets', 'monitor', 'waiting', 'team', 'limits', 'accounts-switcher', 'conv-search', 'conv-export', 'install', 'cell-start-card',
      'cli-missing', 'settings-general', 'settings-terminal', 'settings-alerts', 'settings-providers', 'settings-agents', 'settings-shortcuts',
      'settings-ssh', 'detached-grid', 'changelog']) expect(names.has(n), n).toBe(true);
  });
});
