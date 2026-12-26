// The registry of Settings against what the sections draw, and the ids of earlier versions against what there is now.
import { readFileSync } from 'fs';
import { describe, expect, it } from 'vitest';
import { FEATURE_DEFAULTS } from '../src/shared/features';
import { LEFTOVERS } from '../src/shared/settingsLeftovers';
import { settingsPlace, type OldSettingsSectionId } from '../src/shared/settingsPlaces';
import { SHORTCUT_DEFS } from '../src/shared/shortcuts';
import { defaultState, updateSettings } from '../src/shared/state';
import type { AppState } from '../src/shared/types';

interface Row { id: string; titleKey: string; descriptionKey?: string; keywords?: string[]; service?: string; page?: string }
interface Section { id: string; titleKey: string; icon: string; group: string; feature?: string; rows: Row[] }
// Computed paths keep tsc (tsconfig.node.json, no jsx) out of the renderer's lazy .tsx section components.
const src = '../src/renderer/src/';
const { SETTINGS_SECTIONS, SETTINGS_PAGES, visibleSections, questionsStayOn } = (await import(/* @vite-ignore */ `${src}settings/registry`)) as {
  SETTINGS_SECTIONS: Section[];
  SETTINGS_PAGES: Record<string, { titleKey: string; row: string }>;
  visibleSections: (now: { state: AppState; flags: typeof FEATURE_DEFAULTS; platform: 'win32' | 'darwin' }) => Section[];
  questionsStayOn: (s: AppState) => boolean;
};
const { SERVICES_READY } = (await import(/* @vite-ignore */ `${src}settings/services`)) as { SERVICES_READY: Record<string, boolean> };

const fresh = defaultState('win32');
const now = (patch: Partial<AppState['settings']> = {}, flags = FEATURE_DEFAULTS) => visibleSections({ state: updateSettings(fresh, patch), flags, platform: 'win32' });
const rowIds = (sections: Section[], id: string) => sections.find((s) => s.id === id)?.rows.map((r) => r.id);

/** The files that draw the rows of a section and of the pages in it, and the rows whose id is put together there. */
const FILES: Record<string, { files: string[]; also?: string[]; own?: string[] }> = {
  general: { files: ['settings/sections/GeneralSection.tsx'] },
  appearance: { files: ['settings/sections/AppearanceSection.tsx'] },
  chat: { files: ['settings/sections/ChatSection.tsx'] },
  alerts: { files: ['components/AlertsSettings.tsx'], also: ['alert-done', 'alert-attention', 'alert-error'] },
  providers: { files: ['providers/ProvidersSection.tsx', 'components/AccountsSettings.tsx'] },
  behaviour: { files: ['settings/sections/BehaviourSection.tsx'] },
  terminal: { files: ['settings/sections/TerminalSection.tsx'] },
  advanced: {
    files: ['settings/sections/AdvancedSection.tsx', 'agent/MediaSpaceRow.tsx', 'settings/sections/DashboardSection.tsx', 'settings/sections/UsageSection.tsx'],
    also: ['leftovers'],
    // Parts of a page that need no hit of their own.
    own: ['history'],
  },
};

describe('settings registry', () => {
  it('lists nine sections at most, five about unimux and the rest about this computer', () => {
    expect(SETTINGS_SECTIONS.map((s) => [s.id, s.group])).toEqual([
      ['general', 'app'], ['appearance', 'app'], ['chat', 'app'], ['alerts', 'app'], ['shortcuts', 'app'], ['providers', 'app'],
      ['behaviour', 'computer'], ['terminal', 'computer'], ['advanced', 'computer'],
    ]);
    for (const s of SETTINGS_SECTIONS) {
      expect(s.rows.length, s.id).toBeGreaterThan(0);
      expect(new Set(s.rows.map((r) => r.id)).size, s.id).toBe(s.rows.length);
    }
    expect(SETTINGS_SECTIONS.find((s) => s.id === 'shortcuts')!.rows.map((r) => r.id)).toEqual(SHORTCUT_DEFS.map((d) => d.id));
  });

  it('every row in a section file is declared and every declared row is rendered', () => {
    for (const [id, { files, also = [], own = [] }] of Object.entries(FILES)) {
      const used = new Set(also);
      for (const file of files) {
        const source = readFileSync(`src/renderer/src/${file}`, 'utf8');
        expect(source.match(/<SettingRow(?![^>]*rowId=)/g), `${file}: SettingRow without rowId`).toBeNull();
        for (const [, row] of source.matchAll(/(?:rowId=["{']+|toggle\('|settingsRow\('|data-settings-row="providers\.)([\w.-]+)/g)) if (row !== 'rowId') used.add(row);
      }
      expect([...used].sort(), id).toEqual([...SETTINGS_SECTIONS.find((s) => s.id === id)!.rows.map((r) => r.id), ...own].sort());
    }
  });

  it('about forty settings without the shortcuts and the accounts, and hints of at most twelve words', () => {
    const declared = SETTINGS_SECTIONS.filter((s) => s.id !== 'shortcuts' && s.id !== 'providers').flatMap((s) => s.rows);
    expect(declared.length).toBeLessThanOrEqual(45);
    const hints = declared.map((r) => r.descriptionKey ?? '');
    expect(hints.filter((hint) => hint.split(/\s+/).length > 12)).toEqual([]);
    // Every sentence of the sections, not only what the search knows.
    let words = 0;
    for (const { files } of Object.entries(FILES).filter(([id]) => id !== 'providers').map(([, f]) => f)) {
      for (const file of files) {
        const source = readFileSync(`src/renderer/src/${file}`, 'utf8');
        for (const [, hint] of source.matchAll(/hint=\{(?:<[^>]*>\{)?tr\('([^']+)'/g)) {
          expect(hint.split(/\s+/).length, hint).toBeLessThanOrEqual(12);
          words += hint.split(/\s+/).length;
        }
      }
    }
    expect(words).toBeLessThan(300);
  });

  it('a row of a part that is not there yet is neither shown nor found', () => {
    const waiting = SETTINGS_SECTIONS.flatMap((s) => s.rows).filter((r) => r.service);
    expect(waiting.map((r) => r.id)).toEqual(['start-with-system', 'background', 'keep-awake', 'island', 'dock', 'graphics']);
    const shown = now({}, { ...FEATURE_DEFAULTS, desk: true }).flatMap((s) => s.rows.map((r) => r.id));
    for (const row of waiting) expect(shown.includes(row.id), row.id).toBe(SERVICES_READY[row.service!]);
    const before = { ...SERVICES_READY };
    Object.assign(SERVICES_READY, Object.fromEntries(Object.keys(before).map((key) => [key, true])));
    try {
      expect(rowIds(now({}, { ...FEATURE_DEFAULTS, desk: true }), 'behaviour')).toEqual(['start-with-system', 'background', 'keep-awake', 'island', 'dock']);
      expect(rowIds(now({}, { ...FEATURE_DEFAULTS, desk: false }), 'behaviour')).toEqual(['start-with-system', 'background', 'keep-awake']);
    } finally {
      Object.assign(SERVICES_READY, before);
    }
  });

  it('a user of 1.2.8 with ten changed rows sees one row for them, found by their names; a new one sees none', () => {
    const changed = {
      stripScope: 'project', updateMode: 'ask', backgroundLoad: 'all', memberWorktrees: false, sshStatusBar: false, sshAutocomplete: false, sshPathComplete: false,
      alerts: { ...fresh.settings.alerts, notifyWhenFocused: true, flashWindow: !fresh.settings.alerts.flashWindow, notificationActions: !fresh.settings.alerts.notificationActions },
    } as Partial<AppState['settings']>;
    const extra = rowIds(now(changed), 'advanced')!.filter((id) => !rowIds(now(), 'advanced')!.includes(id));
    expect(extra).toEqual(['leftovers']);
    expect(now(changed).find((s) => s.id === 'advanced')!.rows.at(-1)!.keywords).toHaveLength(10);
  });

  it('only a question that was turned off stands in the open, above those', () => {
    expect(rowIds(now({ agentToolsConfirm: false, confirmCloseWorking: false, stripScope: 'project' }), 'advanced')!.slice(-3)).toEqual(['agent-tools-confirm', 'confirm-close', 'leftovers']);
    expect(rowIds(now(), 'advanced')).not.toContain('agent-tools-confirm');
    expect(rowIds(now(), 'advanced')).not.toContain('confirm-close');
  });

  it('says that the questions are on for a user who had the tools off', () => {
    expect(questionsStayOn(updateSettings(fresh, { agentTools: false, agentToolsConfirm: false }))).toBe(true);
    expect(questionsStayOn(updateSettings(fresh, { agentToolsConfirm: false }))).toBe(false);
  });

  it('no deep link uses a section index any more', () => {
    for (const file of ['src/renderer/src/components/UsageAutoSwitch.tsx', 'src/renderer/src/store.ts']) {
      expect(readFileSync(file, 'utf8')).not.toMatch(/settingsSectionIndex|index: number; focus/);
    }
  });
});

/** The sections and rows of 1.2.8 and of the builds of 1.3.0 before this one. */
const OLD: Record<string, string[]> = {
  general: ['language', 'confirm-close', 'links-opened-without-asking', 'strip-scope', 'panel-monitor', 'panel-waiting', 'updates', 'data-folder'],
  appearance: ['cellGap', 'density', 'fontSize'],
  terminal: ['shell', 'scrollback', 'background-load'],
  alerts: ['alerts-enabled', 'alert-volume', 'alert-focused', 'alert-actions', 'alert-flash', 'quiet-enabled', 'limit-warnings-and-the-account-switcher', 'taskbar-badge'],
  providers: ['default', 'connected', 'others', 'custom', 'ai-usage', 'usage-interval', 'switch-enabled', 'login-resume', 'limits-enabled', 'limits-resets'],
  agents: ['profiles', 'agent-tools', 'agent-tools-confirm', 'agent-sql-ask', 'delegation-mode', 'delegation-max', 'memberWorktrees', 'trustedFolders'],
  agentMode: ['defaultPermission', 'maxLiveSessions', 'idleStopMinutes', 'approvalTimeoutMinutes', 'archiveAfterDays', 'turnSteps', 'mediaSpace', 'capsPerProject', 'capsMaxDepth', 'capsPerMinute', 'capsPerDay'],
  skills: ['list', 'mirrors'],
  mcpServers: ['list', 'import'],
  dashboard: ['scriptsPaused', 'scripts'],
  schedule: ['routinesEnabled'],
  usage: ['plans', 'history', 'reset', 'plan-claude:a@b.c'],
  ssh: ['ssh-vault', 'forget-remembered-key-passphrases', 'ssh-restore', 'ssh-bar', 'bar-items', 'cells-with-the-bar-hidden', 'ssh-autocomplete', 'ssh-path-complete', 'clear-all-command-history', 'history-h1'],
  shortcuts: ['palette.open'],
  island: [], dock: [], control: [],
};

describe('the ids of earlier versions', () => {
  const lands = (section: string, row?: string) => {
    const place = settingsPlace(section as OldSettingsSectionId, row);
    const known = SETTINGS_SECTIONS.find((s) => s.id === place.section);
    expect(known, `${section}.${row}`).toBeDefined();
    const isLeft = place.section === 'advanced' && LEFTOVERS.some(({ id }) => id === place.row);
    // Control has no row until its track brings it: its group is all there is.
    if (place.row !== undefined && place.row !== 'control' && !isLeft) expect(known!.rows.map((r) => r.id), `${section}.${row}`).toContain(place.row);
    return place;
  };

  it('every section and every row lands on something that is there', () => {
    for (const [section, rows] of Object.entries(OLD)) {
      lands(section);
      for (const row of rows) lands(section, row);
    }
  });

  it('a row keeps its meaning: a list opens its page, a row that is gone is looked for among what was changed', () => {
    expect(lands('ssh', 'ssh-bar')).toEqual({ section: 'advanced', row: 'ssh-bar' });
    expect(lands('usage', 'plan-claude:a@b.c')).toEqual({ section: 'advanced', row: 'plans' });
    expect(lands('dashboard')).toEqual({ section: 'advanced', row: 'scripts' });
    expect(lands('alerts', 'limit-warnings-and-the-account-switcher')).toEqual({ section: 'providers', row: 'limits-enabled' });
    expect(lands('island')).toEqual({ section: 'behaviour', row: 'island' });
    // What is used today comes back as it is.
    for (const s of SETTINGS_SECTIONS) for (const { id } of s.rows) expect(settingsPlace(s.id as OldSettingsSectionId, id), `${s.id}.${id}`).toEqual({ section: s.id, row: id });
  });

  it('every page is opened by a row of its section', () => {
    const advanced = SETTINGS_SECTIONS.find((s) => s.id === 'advanced')!;
    for (const [id, { row }] of Object.entries(SETTINGS_PAGES)) expect(advanced.rows.find((r) => r.id === row)?.page, id).toBe(id);
  });
});
