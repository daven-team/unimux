// The registry of Settings against what the sections draw, and the ids of earlier versions against what there is now.
import { readFileSync } from 'fs';
import { describe, expect, it } from 'vitest';
import { FEATURE_DEFAULTS } from '../src/shared/features';
import { LEFTOVERS } from '../src/shared/settingsLeftovers';
import { settingsPlace, type OldSettingsSectionId } from '../src/shared/settingsPlaces';
import { rankSettingsRows, type SearchableRow } from '../src/shared/settingsSearch';
import { wordOf } from '../src/shared/stateMarks';
import { SHORTCUT_DEFS } from '../src/shared/shortcuts';
import { defaultState, updateSettings } from '../src/shared/state';
import type { AppState } from '../src/shared/types';

interface Row { id: string; titleKey: string; descriptionKey?: string; keywords?: string[]; service?: string; page?: string }
interface Section { id: string; titleKey: string; icon: string; group: string; feature?: string; rows: Row[] }
// Computed paths keep tsc (tsconfig.node.json, no jsx) out of the renderer's lazy .tsx section components.
const src = '../src/renderer/src/';
const { SETTINGS_SECTIONS, SETTINGS_PAGES, visibleSections, questionsStayOn, searchableRows } = (await import(/* @vite-ignore */ `${src}settings/registry`)) as {
  SETTINGS_SECTIONS: Section[];
  SETTINGS_PAGES: Record<string, { titleKey: string; row: string }>;
  visibleSections: (now: { state: AppState; flags: typeof FEATURE_DEFAULTS; platform: 'win32' | 'darwin' }) => Section[];
  questionsStayOn: (s: AppState) => boolean;
  searchableRows: (sections: Section[]) => SearchableRow[];
};

const { SERVICES_READY } = (await import(/* @vite-ignore */ `${src}settings/services`)) as { SERVICES_READY: Record<string, boolean> };

const fresh = defaultState('win32');
const now = (patch: Partial<AppState['settings']> = {}, flags = FEATURE_DEFAULTS) => visibleSections({ state: updateSettings(fresh, patch), flags, platform: 'win32' });
const rowIds = (sections: Section[], id: string) => sections.find((s) => s.id === id)?.rows.map((r) => r.id);

/** The rows a query finds, in Polish. */
const found = (sections: Section[], query: string) => rankSettingsRows(searchableRows(sections), query, (key) => key).map((hit) => `${hit.sectionId}.${hit.rowId}`);

/** The files that draw the rows of a section and of the pages in it, and the rows whose id is put together there. */
const FILES: Record<string, { files: string[]; also?: string[]; own?: string[] }> = {
  general: { files: ['settings/sections/GeneralSection.tsx'] },
  appearance: { files: ['settings/sections/AppearanceSection.tsx'] },
  chat: { files: ['settings/sections/ChatSection.tsx'] },
  voice: { files: ['settings/sections/VoiceSection.tsx'] },
  alerts: { files: ['components/AlertsSettings.tsx'], also: ['alert-done', 'alert-attention', 'alert-error'] },
  providers: { files: ['providers/ProvidersSection.tsx', 'components/AccountsSettings.tsx', 'components/AccountGroups.tsx'], own: ['account-groups-add'] },
  behaviour: { files: ['settings/sections/BehaviourSection.tsx', 'settings/sections/BrowserSection.tsx', 'settings/sections/ControlSection.tsx'] },
  terminal: { files: ['settings/sections/TerminalSection.tsx'] },
  advanced: {
    files: ['settings/sections/AdvancedSection.tsx', 'agent/MediaSpaceRow.tsx', 'settings/sections/UsageSection.tsx'],
    also: ['leftovers'],
    // Parts of a page that need no hit of their own.
    own: ['history'],
  },
};

describe('settings registry', () => {
  it('lists ten sections at most, seven about unimux and the rest about this computer', () => {
    expect(SETTINGS_SECTIONS.map((s) => [s.id, s.group])).toEqual([
      ['general', 'app'], ['appearance', 'app'], ['chat', 'app'], ['voice', 'app'], ['alerts', 'app'], ['shortcuts', 'app'], ['providers', 'app'],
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

  it('about fifty settings without the shortcuts and the accounts, and hints of at most twelve words', () => {
    const declared = SETTINGS_SECTIONS.filter((s) => s.id !== 'shortcuts' && s.id !== 'providers').flatMap((s) => s.rows);
    // What waits behind a switch that is off is no setting of this version yet.
    expect(declared.filter((r) => { const { feature } = r as { feature?: keyof typeof FEATURE_DEFAULTS }; return !feature || FEATURE_DEFAULTS[feature]; }).length).toBeLessThanOrEqual(65);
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
    expect(waiting.map((r) => r.id)).toEqual(['start-with-system', 'background', 'keep-awake', 'island', 'island-screens', 'dock', 'dock-edge', 'dock-auto-hide', 'graphics']);
    const shown = now({}, { ...FEATURE_DEFAULTS, desk: true }).flatMap((s) => s.rows.map((r) => r.id));
    for (const row of waiting) expect(shown.includes(row.id), row.id).toBe(SERVICES_READY[row.service!]);
    const before = { ...SERVICES_READY };
    Object.assign(SERVICES_READY, Object.fromEntries(Object.keys(before).map((key) => [key, true])));
    try {
      expect(rowIds(now({}, { ...FEATURE_DEFAULTS, desk: true }), 'behaviour')).toEqual(['start-with-system', 'background', 'keep-awake', 'island', 'island-screens', 'dock', 'dock-edge', 'dock-auto-hide', 'agent-browser', 'browser-search', 'browser-clear', 'control']);
      expect(rowIds(now({}, { ...FEATURE_DEFAULTS, desk: false }), 'behaviour')).toEqual(['start-with-system', 'background', 'keep-awake', 'agent-browser', 'browser-search', 'browser-clear', 'control']);
      // As on macOS.
      expect(rowIds(now({}, { ...FEATURE_DEFAULTS, desk: false, computerControl: false, agentBrowser: false }), 'behaviour')).toEqual(['start-with-system', 'background', 'keep-awake']);
    } finally {
      Object.assign(SERVICES_READY, before);
    }
  });

  it('a user of 1.2.8 with ten changed rows sees one row for them, and finds each by its name; a new one sees none', () => {
    const changed = {
      appearance: { cellGap: 6 }, updateMode: 'ask', backgroundLoad: 'all', memberWorktrees: false, sshStatusBar: false, sshAutocomplete: false, sshPathComplete: false,
      alerts: { ...fresh.settings.alerts, notifyWhenFocused: true, flashWindow: !fresh.settings.alerts.flashWindow, notificationActions: !fresh.settings.alerts.notificationActions },
    } as Partial<AppState['settings']>;
    const extra = rowIds(now(changed), 'advanced')!.filter((id) => !rowIds(now(), 'advanced')!.includes(id));
    expect(extra).toHaveLength(11);
    expect(extra[0]).toBe('leftovers');
    // A hit is the setting itself, so the list opens for it.
    expect(found(now(changed), 'pasek stanu')).toEqual(['advanced.ssh-bar']);
  });

  it('the rows use the words of the rest of the app, and a section by the name it has', () => {
    const title = (section: string, id: string) => SETTINGS_SECTIONS.find((s) => s.id === section)!.rows.find((r) => r.id === id)!.titleKey;
    expect(['done', 'attention', 'error'].map((event) => title('alerts', `alert-${event}`))).toEqual([wordOf('done')!.key, 'Potrzebują Cię', 'Błąd']);
    expect(title('advanced', 'mediaSpace')).toBe('Obrazy i pliki czatów');
    const names = SETTINGS_SECTIONS.map((s) => s.titleKey);
    const named = SETTINGS_SECTIONS.flatMap((s) => s.rows).flatMap((r) => [...(r.descriptionKey ?? '').matchAll(/sekcji „([^”]+)”/g)].map((m) => m[1]));
    expect(named.filter((name) => !names.includes(name))).toEqual([]);
  });

  it('only a question that was turned off stands in the open, above those', () => {
    expect(rowIds(now({ agentToolsConfirm: false, confirmCloseWorking: false, updateMode: 'ask' }), 'advanced')!.slice(-4)).toEqual(['agent-tools-confirm', 'confirm-close', 'leftovers', 'updates']);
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

/** The names the rows had before this order of Settings. */
const OLD_TITLES: Record<string, string> = {
  'general.language': 'Język aplikacji', 'general.confirm-close': 'Pytaj przed zamknięciem pracujących agentów',
  'general.links-opened-without-asking': 'Linki otwierane bez pytania', 'general.strip-scope': 'Karty na górnym pasku',
  'general.panel-monitor': 'Panel „Monitor”', 'general.panel-waiting': 'Panel „Czeka na Ciebie”', 'general.updates': 'Sposób instalowania aktualizacji',
  'general.data-folder': 'Folder danych', 'appearance.cellGap': 'Odstęp między komórkami', 'appearance.density': 'Gęstość interfejsu',
  'appearance.fontSize': 'Rozmiar czcionki terminala (nowe komórki)', 'terminal.shell': 'Shell',
  'terminal.scrollback': 'Historia przewijania terminala', 'terminal.background-load': 'Wczytywanie sesji w tle po uruchomieniu',
  'alerts.alerts-enabled': 'Powiadomienia i dźwięki', 'alerts.alert-volume': 'Głośność',
  'alerts.alert-focused': 'Powiadamiaj i graj dźwięk także w aktywnym oknie', 'alerts.alert-actions': 'Przyciski w powiadomieniach o zgodę',
  'alerts.alert-flash': 'Zwróć uwagę na okno, gdy agent czeka na Ciebie', 'alerts.quiet-enabled': 'Godziny ciszy',
  'alerts.limit-warnings-and-the-account-switcher': 'Ostrzeżenia o limitach i Switcher kont',
  'alerts.taskbar-badge': 'Liczba agentów czekających na Ciebie', 'providers.default': 'Domyślny dostawca', 'providers.connected': 'Włączeni',
  'providers.others': 'Inni dostawcy', 'providers.custom': 'Własne polecenia i punkty końcowe', 'providers.ai-usage': 'Pokazuj pierścienie limitów',
  'providers.usage-interval': 'Odświeżanie limitów', 'providers.switch-enabled': 'Przełączaj konto Claude automatycznie',
  'providers.switch-fiveHour': 'Limit 5-godzinny', 'providers.switch-sevenDay': 'Limit 7-dniowy', 'providers.switch-mode': 'Gdy jest konto z zapasem',
  'providers.switch-strategy': 'Wybór konta', 'providers.switch-target-claude': 'Przełączaj na', 'providers.switch-primary-claude': 'Konto podstawowe',
  'providers.switch-return': 'Wracaj na konto podstawowe po resecie', 'providers.switch-cooldown': 'Najwyżej jedno przełączenie na',
  'providers.switch-codex': 'Także konta Codex', 'providers.switch-target-codex': 'Przełączaj na', 'providers.switch-primary-codex': 'Konto podstawowe',
  'providers.login-resume': 'Po zmianie konta wznawiaj sesje wstrzymane przez Claude Code', 'providers.limits-enabled': 'Ostrzeżenia o limitach',
  'providers.limit-fiveHour': 'Limit 5-godzinny', 'providers.limit-sevenDay': 'Limit 7-dniowy',
  'providers.limits-resets': 'Powiadom, gdy limit znowu jest dostępny', 'agents.profiles': 'Profile agentów',
  'agents.agent-tools': 'Narzędzia unimux dla agentów', 'agents.agent-tools-confirm': 'Pytaj przed usuwaniem, pushem i zapisem na serwerach',
  'agents.agent-sql-ask': 'Funkcje PostgreSQL, które zawsze pytają o zgodę', 'agents.delegation-mode': 'Kiedy koordynator tworzy agentów',
  'agents.delegation-max': 'Najwięcej agentów naraz', 'agents.memberWorktrees': 'Osobny worktree dla agentów pomocniczych',
  'agents.trustedFolders': 'Zaufane foldery', 'skills.list': 'Umiejętności', 'skills.mirrors': 'Kopie dla innych CLI', 'mcpServers.list': 'Serwery MCP',
  'mcpServers.import': 'Importuj narzędzia', 'dashboard.scriptsPaused': 'Wstrzymaj wszystkie skrypty odświeżania',
  'dashboard.scripts': 'Skrypty odświeżania', 'schedule.routinesEnabled': 'Uruchamiaj automatyzacje', 'usage.plans': 'Plany i koszty',
  'usage.history': 'Historia użycia', 'usage.reset': 'Wyczyść dziennik i wczytaj od nowa', 'ssh.ssh-vault': 'Sejf SSH',
  'ssh.forget-remembered-key-passphrases': 'Zapomnij zapamiętane hasła kluczy', 'ssh.ssh-restore': 'Przywracaj sesje SSH po ponownym uruchomieniu',
  'ssh.ssh-bar': 'Pasek stanu pod terminalami SSH', 'ssh.bar-items': 'Elementy paska', 'ssh.cells-with-the-bar-hidden': 'Pokaż we wszystkich',
  'ssh.ssh-autocomplete': 'Podpowiedzi poleceń w terminalach SSH', 'ssh.ssh-path-complete': 'Dopełnianie ścieżek z serwera',
  'ssh.clear-all-command-history': 'Wyczyść całą historię poleceń', 'agentMode.defaultPermission': 'Domyślne uprawnienia nowych czatów',
  'agentMode.turnSteps': 'Kroki zakończonej tury', 'agentMode.mediaSpace': 'Obrazy i pliki czatów',
};

it('a row is found by the name it had, and by the words people look for', () => {
  // The switch of Codex shows only for who had it off, the choices behind it only while it is on.
  const withCodex = (codex: boolean) => now({ trustedLinkHosts: ['a.example'], agentToolsConfirm: false, confirmCloseWorking: false, accountSwitch: { ...fresh.settings.accountSwitch, enabled: true, codex } });
  let looked = 0;
  for (const [id, name] of Object.entries(OLD_TITLES)) {
    const [section, row] = id.split('.');
    const place = settingsPlace(section as OldSettingsSectionId, row);
    const isLeft = place.section === 'advanced' && LEFTOVERS.some((left) => left.id === place.row);
    if (place.row === undefined || isLeft) continue;
    const sections = withCodex(row !== 'switch-codex');
    expect(sections.some((s) => s.id === place.section && s.rows.some((r) => r.id === place.row)), id).toBe(true);
    expect(found(sections, name), `${id}: ${name}`).toContain(`${place.section}.${place.row}`);
    looked++;
  }
  expect(looked).toBeGreaterThan(40);
  for (const [word, id] of [['scrollback', 'scrollback'], ['postgres', 'agent-sql-ask'], ['baza danych', 'agent-sql-ask'], ['linki', 'links-opened-without-asking'], ['narzędzia', 'mcpServers'], ['profile', 'profiles'], ['importuj', 'mcpServers'], ['kopie', 'skills'], ['pulpit', 'scripts']]) {
    expect(found(withCodex(true), word), word).toContain(`advanced.${id}`);
  }
  for (const word of ['motyw', 'ciemny', 'jasny']) expect(found(withCodex(true), word)[0], word).toBe('appearance.theme');
  expect(found(withCodex(true), 'zapomnij')).toContain('terminal.forget-remembered-key-passphrases');
  // The name of the page's group and of the menu entry that leads there: the switch itself comes first, before its thresholds.
  for (const word of ['przełączanie', 'przełączanie kont']) expect(found(withCodex(true), word)[0], word).toBe('providers.switch-enabled');
});

/** The sections and rows of 1.2.8 and of the builds of 1.3.0 before this one. */
const OLD: Record<string, string[]> = {
  general: ['language', 'confirm-close', 'links-opened-without-asking', 'strip-scope', 'panel-monitor', 'panel-waiting', 'updates', 'data-folder'],
  appearance: ['cellGap', 'density', 'fontSize'],
  terminal: ['shell', 'scrollback', 'background-load'],
  alerts: ['alerts-enabled', 'alert-volume', 'alert-focused', 'alert-actions', 'alert-flash', 'quiet-enabled', 'limit-warnings-and-the-account-switcher', 'taskbar-badge'],
  providers: ['default', 'connected', 'others', 'custom', 'ai-usage', 'usage-interval', 'switch-enabled', 'login-resume', 'limits-enabled', 'limits-resets'],
  agents: ['profiles', 'agent-tools', 'agent-tools-confirm', 'agent-sql-ask', 'delegation-mode', 'delegation-max', 'memberWorktrees', 'trustedFolders'],
  agentMode: ['defaultPermission', 'maxLiveSessions', 'idleStopMinutes', 'approvalTimeoutMinutes', 'archiveAfterDays', 'turnSteps', 'mediaSpace', 'capsPerProject', 'capsMaxDepth', 'capsPerMinute', 'capsPerDay', 'capsPerRequest'],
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
    if (place.row !== undefined && !isLeft) expect(known!.rows.map((r) => r.id), `${section}.${row}`).toContain(place.row);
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
    for (const [id, { row }] of Object.entries(SETTINGS_PAGES)) expect(SETTINGS_SECTIONS.flatMap((s) => s.rows).find((r) => r.id === row && r.page)?.page, id).toBe(id);
  });
});
