// The registry of Settings: one entry per section with its title, icon, lazy component and the rows the search finds without
// rendering the section. A row with a new name keeps the one it had in 1.2.8 among its keywords. A list has a page of its own inside its section (SETTINGS_PAGES) and stands in the section as one row.
// The words of the hints are counted by test/settings-registry.test.ts: at most 12 each.

import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import { agentToolsOf } from '../../../shared/agentTools';
import type { FeatureFlags, FeatureId } from '../../../shared/features';
import type { MessageKey } from '../../../shared/i18n';
import { trustedHosts } from '../../../shared/linkTrust';
import type { AppPlatform } from '../../../shared/platform';
import { changedLeftovers } from '../../../shared/settingsLeftovers';
import type { SettingsSectionId } from '../../../shared/settingsPlaces';
import type { SearchableRow } from '../../../shared/settingsSearch';
import { SHORTCUT_DEFS } from '../../../shared/shortcuts';
import type { AppState } from '../../../shared/types';
import type { IconName } from '../ui/icons/registry';
import { serviceShown, type ServiceId } from './services';

export type { SettingsSectionId } from '../../../shared/settingsPlaces';

/** The lists that open on a page of their own. */
export type SettingsPageId = 'profiles' | 'mcpServers' | 'trustedFolders' | 'trustedLinks' | 'scripts' | 'sqlAsk' | 'usage' | 'accounts';

/** What decides which rows there are. */
export interface SettingsNow {
  state: AppState;
  flags: FeatureFlags;
  platform: AppPlatform;
}

/** One searchable row of a section. */
export interface SettingsRowDef {
  id: string;
  titleKey: MessageKey;
  descriptionKey?: MessageKey;
  keywords?: readonly MessageKey[];
  platform?: 'win' | 'mac';
  /** The row is shown (and found) only while this feature is on. */
  feature?: FeatureId;
  /** The row switches a part of the app that this version may not have yet. */
  service?: ServiceId;
  /** The row stands there only then. */
  isShown?: (now: SettingsNow) => boolean;
  /** The page the row opens, or stands on. */
  page?: SettingsPageId;
  /** The row leads out of Settings: a hit goes straight there. */
  open?: () => void;
}

export interface SettingsSectionDef {
  id: SettingsSectionId;
  titleKey: MessageKey;
  icon: IconName;
  group: 'app' | 'computer';
  component: LazyExoticComponent<ComponentType>;
  rows: readonly SettingsRowDef[];
  /** The section is shown only while this feature is on. */
  feature?: FeatureId;
}

export const SETTINGS_PAGES: Readonly<Record<SettingsPageId, { titleKey: MessageKey; /** The row that opens it. */ row: string; component: LazyExoticComponent<ComponentType> }>> = {
  profiles: { row: 'profiles', titleKey: 'Polecenia w komórkach', component: lazy(() => import('./sections/ProfilesPage').then((m) => ({ default: m.ProfilesPage }))) },
  mcpServers: { row: 'mcpServers', titleKey: 'Własne serwery MCP', component: lazy(() => import('../catalog/McpServersPage').then((m) => ({ default: m.McpServers }))) },
  trustedFolders: { row: 'trustedFolders', titleKey: 'Zaufane foldery', component: lazy(() => import('../agent/TrustedFoldersPage').then((m) => ({ default: m.TrustedFoldersPage }))) },
  trustedLinks: { row: 'links-opened-without-asking', titleKey: 'Zaufane strony', component: lazy(() => import('./sections/TrustedLinksPage').then((m) => ({ default: m.TrustedLinksPage }))) },
  scripts: { row: 'scripts', titleKey: 'Skrypty kart', component: lazy(() => import('./sections/DashboardSection').then((m) => ({ default: m.DashboardSection }))) },
  sqlAsk: { row: 'agent-sql-ask', titleKey: 'Zapytania SQL, które zawsze pytają', component: lazy(() => import('./sections/SqlAskPage').then((m) => ({ default: m.SqlAskPage }))) },
  accounts: { row: 'accounts', titleKey: 'Konta i limity', component: lazy(() => import('../components/AccountsSettings').then((m) => ({ default: m.AccountsSettings }))) },
  usage: { row: 'usage', titleKey: 'Historia użycia', component: lazy(() => import('./sections/UsageSection').then((m) => ({ default: m.UsageSection }))) },
};

/** Every section, in the order of the list. */
export const SETTINGS_SECTIONS: readonly SettingsSectionDef[] = [
  {
    id: 'general', titleKey: 'Ogólne', icon: 'settings', group: 'app',
    component: lazy(() => import('./sections/GeneralSection').then((m) => ({ default: m.GeneralSection }))),
    rows: [
      { id: 'language', titleKey: 'Język', keywords: ['Język aplikacji'] },
      { id: 'version', titleKey: 'Wersja', keywords: ['Aktualizacje', 'Co nowego', 'Sposób instalowania aktualizacji'] },
    ],
  },
  {
    id: 'appearance', titleKey: 'Wygląd', icon: 'palette', group: 'app',
    component: lazy(() => import('./sections/AppearanceSection')),
    rows: [
      { id: 'density', titleKey: 'Gęstość', keywords: ['Gęstość interfejsu'] },
      { id: 'fontSize', titleKey: 'Rozmiar tekstu terminala', keywords: ['czcionka', 'Rozmiar czcionki terminala (nowe komórki)'] },
    ],
  },
  {
    id: 'chat', titleKey: 'Czaty', icon: 'chat', group: 'app', feature: 'agentMode',
    component: lazy(() => import('./sections/ChatSection').then((m) => ({ default: m.ChatSection }))),
    rows: [
      { id: 'send-key', titleKey: 'Klawisz wysyłania', keywords: ['enter'] },
      { id: 'defaultPermission', titleKey: 'Nowe czaty', keywords: ['uprawnienia', 'Domyślne uprawnienia nowych wątków'] },
      { id: 'turnSteps', titleKey: 'Kroki agenta', keywords: ['Kroki zakończonej tury'] },
    ],
  },
  {
    id: 'alerts', titleKey: 'Powiadomienia', icon: 'bell', group: 'app',
    component: lazy(() => import('../components/AlertsSettings').then((m) => ({ default: m.AlertsSettings }))),
    rows: [
      { id: 'alerts-enabled', titleKey: 'Powiadomienia i dźwięki' },
      { id: 'alert-done', titleKey: 'Gotowe', keywords: ['Dźwięk', 'Skończył pracę'] },
      { id: 'alert-attention', titleKey: 'Potrzebują Cię', keywords: ['Dźwięk', 'Potrzebuje Ciebie'] },
      { id: 'alert-error', titleKey: 'Błąd', keywords: ['Dźwięk'] },
      { id: 'alert-volume', titleKey: 'Głośność', keywords: ['Dźwięk'] },
      { id: 'quiet-enabled', titleKey: 'Godziny ciszy' },
    ],
  },
  {
    id: 'shortcuts', titleKey: 'Skróty', icon: 'keyboard', group: 'app',
    component: lazy(() => import('./sections/ShortcutsSection').then((m) => ({ default: m.ShortcutsSection }))),
    rows: SHORTCUT_DEFS.map((d) => ({ id: d.id, titleKey: d.label, ...(d.feature ? { feature: d.feature } : {}) })),
  },
  {
    // The providers; the account switcher and the limit warnings are on the page of the last row.
    id: 'providers', titleKey: 'Dostawcy i konta', icon: 'plug', group: 'app',
    component: lazy(() => import('../providers/ProvidersSection')),
    rows: [
      { id: 'default', titleKey: 'Nowi agenci, czaty i komórki', keywords: ['Domyślny dostawca', 'Model'] },
      { id: 'connected', titleKey: 'Twoi dostawcy', keywords: ['Włączeni'] },
      { id: 'others', titleKey: 'Dodaj dostawcę', keywords: ['Inni dostawcy'] },
      { id: 'custom', titleKey: 'Własne polecenie', keywords: ['Własny adres API', 'Własne polecenia i punkty końcowe'] },
      { id: 'accounts', page: 'accounts', titleKey: 'Konta i limity', keywords: ['Switcher kont', 'Ostrzeżenia o limitach'] },
      { id: 'ai-usage', page: 'accounts', titleKey: 'Pokazuj pierścienie limitów', descriptionKey: 'Ile zostało z limitów podłączonych dostawców, na pasku po lewej stronie okna.' },
      { id: 'usage-interval', page: 'accounts', titleKey: 'Odświeżanie limitów', descriptionKey: 'Jak często odświeżać zużycie limitów.' },
      { id: 'switch-enabled', page: 'accounts', titleKey: 'Przełączaj konto Claude automatycznie', keywords: ['Switcher kont'] },
      { id: 'switch-fiveHour', page: 'accounts', titleKey: 'Limit 5-godzinny', keywords: ['Switcher kont'] },
      { id: 'switch-sevenDay', page: 'accounts', titleKey: 'Limit 7-dniowy', keywords: ['Switcher kont'] },
      { id: 'switch-mode', page: 'accounts', titleKey: 'Gdy jest konto z zapasem', keywords: ['Switcher kont'] },
      { id: 'switch-strategy', page: 'accounts', titleKey: 'Wybór konta', descriptionKey: 'Dotyczy kont Claude i Codex, gdy kilka ma zapas. Najwcześniejszy reset tygodniowy najpierw zużywa limit, który i tak by przepadł (konto z co najmniej 10 punktami zapasu do progów ma pierwszeństwo). Konto wybrane w „Przełączaj na” zawsze wygrywa. Gdy konto główne wyczerpie limit, a wszystkie konta są ponad progami, aplikacja przełącza na konto z największym zapasem (co najmniej 3 punkty).', keywords: ['Switcher kont'] },
      { id: 'switch-target-claude', page: 'accounts', titleKey: 'Przełączaj na', keywords: ['Switcher kont'] },
      { id: 'switch-primary-claude', page: 'accounts', titleKey: 'Konto podstawowe', keywords: ['Switcher kont'] },
      { id: 'switch-return', page: 'accounts', titleKey: 'Wracaj na konto podstawowe po resecie', descriptionKey: 'Gdy konto podstawowe opuszczone z powodu limitu znowu jest poniżej progów po swoim resecie.', keywords: ['Switcher kont'] },
      { id: 'switch-cooldown', page: 'accounts', titleKey: 'Najwyżej jedno przełączenie na', keywords: ['Switcher kont'] },
      { id: 'switch-codex', page: 'accounts', titleKey: 'Także konta Codex', descriptionKey: 'Konta Codex zapisane w aplikacji. Otwarte sesje Codex mogą korzystać z poprzedniego konta, dopóki nie uruchomisz ich ponownie.', keywords: ['Switcher kont'] },
      { id: 'switch-target-codex', page: 'accounts', titleKey: 'Przełączaj na', descriptionKey: 'Także konta Codex', keywords: ['Switcher kont'] },
      { id: 'switch-primary-codex', page: 'accounts', titleKey: 'Konto podstawowe', descriptionKey: 'Także konta Codex', keywords: ['Switcher kont'] },
      { id: 'login-resume', page: 'accounts', titleKey: 'Po zmianie konta wznawiaj sesje wstrzymane przez Claude Code', descriptionKey: 'Gdy konto główne Claude zmieni się na konto z zapasem, aplikacja wyśle „continue” do sesji zatrzymanych na limicie: także gdy Claude Code pyta, czy czekać na reset limitu (aplikacja zamyka to pytanie klawiszem Esc), i gdy przerwał automatyczne wznowienie. Tylko gdy w sesji nic nie wpisano i nie czeka inne pytanie.' },
      { id: 'limits-enabled', page: 'accounts', titleKey: 'Ostrzeżenia o limitach', descriptionKey: 'Powiadomienie systemowe, gdy konto Claude lub Codex wykorzysta wybraną część limitu: raz na konto, okno i okres limitu, także po ponownym uruchomieniu aplikacji. Nie dotyczy kont z wygasłym logowaniem. Kliknięcie otwiera kartę limitów. Obowiązują główny przełącznik i godziny ciszy z sekcji „Powiadomienia”.', keywords: ['Ostrzeżenia o limitach i Switcher kont'] },
      { id: 'limit-fiveHour', page: 'accounts', titleKey: 'Limit 5-godzinny', keywords: ['Ostrzeżenia o limitach'] },
      { id: 'limit-sevenDay', page: 'accounts', titleKey: 'Limit 7-dniowy', keywords: ['Ostrzeżenia o limitach'] },
      { id: 'limits-resets', page: 'accounts', titleKey: 'Powiadom, gdy limit znowu jest dostępny', descriptionKey: 'Po resecie okna, które przekroczyło próg.', keywords: ['Ostrzeżenia o limitach'] },
    ],
  },
  {
    id: 'behaviour', titleKey: 'Działanie aplikacji', icon: 'layout', group: 'computer',
    component: lazy(() => import('./sections/BehaviourSection').then((m) => ({ default: m.BehaviourSection }))),
    rows: [
      { id: 'start-with-system', service: 'startWithSystem', titleKey: 'Uruchamiaj unimux razem z systemem', descriptionKey: 'Startuje po cichu, bez otwierania okna.', keywords: ['autostart', 'zasobnik'] },
      { id: 'background', service: 'background', titleKey: 'Zostaw unimux w tle po zamknięciu okna', descriptionKey: 'Agenci i zaplanowane zadania pracują dalej.', keywords: ['zasobnik', 'tło', 'zamykanie'] },
      { id: 'keep-awake', service: 'keepAwake', titleKey: 'Nie usypiaj komputera', keywords: ['uśpienie', 'bateria'] },
      { id: 'island', service: 'island', titleKey: 'Wyspa', descriptionKey: 'Mała pigułka u góry ekranu.' },
      { id: 'dock', service: 'dock', titleKey: 'Dok agentów', descriptionKey: 'Twoi agenci przy krawędzi ekranu.' },
    ],
  },
  {
    id: 'terminal', titleKey: 'Terminal i SSH', icon: 'terminal', group: 'computer',
    component: lazy(() => import('./sections/TerminalSection').then((m) => ({ default: m.TerminalSection }))),
    rows: [
      { id: 'shell', titleKey: 'Powłoka', keywords: ['Shell'] },
      { id: 'ssh-theme', titleKey: 'Motyw terminala SSH' },
      { id: 'ssh-restore', titleKey: 'Przywracaj połączenia SSH', descriptionKey: 'Po ponownym uruchomieniu unimux.', keywords: ['Przywracaj sesje SSH po ponownym uruchomieniu'] },
      { id: 'forget-remembered-key-passphrases', titleKey: 'Zapamiętane hasła kluczy', keywords: ['Sejf haseł', 'Zapomnij zapamiętane hasła kluczy'] },
      { id: 'clear-all-command-history', titleKey: 'Historia poleceń SSH', keywords: ['Wyczyść całą historię poleceń', 'Podpowiedzi poleceń'] },
    ],
  },
  {
    id: 'advanced', titleKey: 'Zaawansowane', icon: 'checklist', group: 'computer',
    component: lazy(() => import('./sections/AdvancedSection').then((m) => ({ default: m.AdvancedSection }))),
    rows: [
      { id: 'profiles', page: 'profiles', titleKey: 'Polecenia w komórkach', keywords: ['Profile agentów', 'Terminal'] },
      { id: 'mcpServers', page: 'mcpServers', titleKey: 'Własne serwery MCP', keywords: ['Sekrety', 'Importuj serwery MCP', 'narzędzia'] },
      { id: 'delegation-max', titleKey: 'Najwięcej agentów naraz' },
      { id: 'trustedFolders', page: 'trustedFolders', titleKey: 'Zaufane foldery', feature: 'agentMode' },
      { id: 'links-opened-without-asking', page: 'trustedLinks', titleKey: 'Zaufane strony', keywords: ['Linki otwierane bez pytania'], isShown: ({ state }) => trustedHosts(state.settings.trustedLinkHosts).length > 0 },
      { id: 'scripts', page: 'scripts', titleKey: 'Skrypty kart', keywords: ['skrypt', 'odświeżanie', 'Pulpit', 'Skrypty odświeżania'], feature: 'dashboard' },
      { id: 'scriptsPaused', page: 'scripts', titleKey: 'Wstrzymaj wszystkie skrypty', keywords: ['Wstrzymaj wszystkie skrypty odświeżania'], feature: 'dashboard' },
      { id: 'routinesEnabled', titleKey: 'Automatyzacje', keywords: ['Uruchamiaj zadania z harmonogramu', 'Harmonogram', 'Przepływy pracy'], feature: 'agentMode', open: () => void import('../shell/railView').then((m) => m.openRailView('workflows')) },
      { id: 'skills', titleKey: 'Umiejętności', keywords: ['Kopie dla innych CLI'], feature: 'agentMode', open: () => void import('../catalog/views').then((m) => m.openSkillsView()) },
      { id: 'agent-sql-ask', page: 'sqlAsk', titleKey: 'Zapytania SQL, które zawsze pytają', keywords: ['Funkcje PostgreSQL, które zawsze pytają o zgodę', 'Baza danych', 'Bazy danych'] },
      { id: 'scrollback', titleKey: 'Historia terminala (wiersze)', keywords: ['Historia przewijania terminala', 'scrollback'] },
      { id: 'mediaSpace', titleKey: 'Obrazy i pliki czatów', feature: 'agentMode' },
      { id: 'usage', page: 'usage', titleKey: 'Historia użycia', feature: 'usageLedger' },
      { id: 'plans', page: 'usage', titleKey: 'Plany i koszty', keywords: ['koszt', 'plan', 'cennik'], feature: 'usageLedger' },
      { id: 'reset', page: 'usage', titleKey: 'Wyczyść dziennik i wczytaj od nowa', feature: 'usageLedger' },
      { id: 'ssh-vault', titleKey: 'Sejf haseł', keywords: ['Sejf SSH'] },
      { id: 'data-folder', titleKey: 'Folder danych' },
      { id: 'graphics', service: 'graphics', titleKey: 'Używaj karty graficznej', descriptionKey: 'Wyłącz, gdy widzisz czarne plamy lub migotanie. Działa po ponownym uruchomieniu.' },
      // Less safe than the default: these stand open until the user turns them back on.
      { id: 'agent-tools-confirm', titleKey: 'Pytaj przed usuwaniem, pushem i zapisem na serwerach', keywords: ['Narzędzia unimux dla agentów'], isShown: ({ state }) => !state.settings.agentToolsConfirm },
      { id: 'confirm-close', titleKey: 'Pytaj przed zamknięciem pracujących agentów', isShown: ({ state }) => !state.settings.confirmCloseWorking },
      { id: 'leftovers', titleKey: 'Inne zmienione ustawienia', isShown: ({ state, platform }) => changedLeftovers(state, platform).length > 0 },
    ],
  },
];

/**
 * The sections and rows there are now, in the order of the list. The changed settings without a row of their own follow the row
 * they stand behind, so each is found by its name; a section with nothing to show is not listed.
 */
export function visibleSections(now: SettingsNow): SettingsSectionDef[] {
  const { flags, platform, state } = now;
  const isThere = (row: SettingsRowDef) => (!row.platform || (row.platform === 'mac') === (platform === 'darwin'))
    && (!row.feature || flags[row.feature]) && (!row.service || serviceShown(row.service, flags)) && (!row.isShown || row.isShown(now));
  return SETTINGS_SECTIONS.filter((section) => !section.feature || flags[section.feature])
    .map((section) => ({
      ...section,
      rows: section.rows.filter(isThere).flatMap((row) => (row.id === 'leftovers' ? [row, ...changedLeftovers(state, platform).map(({ id, titleKey }) => ({ id, titleKey }))] : [row])),
    }))
    .filter((section) => section.rows.length > 0);
}

/** Whether a row of the search is the one that opens its page, not one that stands on it. */
export const opensPage = (row: SettingsRowDef): boolean => row.page !== undefined && SETTINGS_PAGES[row.page].row === row.id;

/** Whether the questions are asked although `agentToolsConfirm` says no: the user had the tools off in an earlier version. */
export const questionsStayOn = (state: AppState): boolean => !state.settings.agentToolsConfirm && agentToolsOf(state.settings).asks;

/** The rows of the sections as the search sees them. */
export function searchableRows(sections: readonly SettingsSectionDef[]): SearchableRow[] {
  return sections.flatMap((section) => section.rows.map((row) => ({
    sectionId: section.id,
    sectionTitleKey: section.titleKey,
    rowId: row.id,
    titleKey: row.titleKey,
    ...(row.descriptionKey ? { descriptionKey: row.descriptionKey } : {}),
    ...(row.keywords?.length ? { keywords: row.keywords } : {}),
  })));
}
