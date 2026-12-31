// The registry of Settings: one entry per section with its title, icon, lazy component and the rows the search finds without
// rendering the section. A row with a new name keeps the one it had in 1.2.8 among its keywords. A list has a page of its own inside its section (SETTINGS_PAGES) and stands in the section as one row.
// The words of the hints are counted by test/settings-registry.test.ts: at most 12 each.

import { agentToolsOf } from '../../../shared/agentTools';
import { isCodexLeftOut } from '../../../shared/autoSwitch';
import type { FeatureFlags, FeatureId } from '../../../shared/features';
import type { MessageKey } from '../../../shared/i18n';
import { trustedHosts } from '../../../shared/linkTrust';
import type { AppPlatform } from '../../../shared/platform';
import { changedLeftovers } from '../../../shared/settingsLeftovers';
import type { SettingsSectionId } from '../../../shared/settingsPlaces';
import type { SearchableRow } from '../../../shared/settingsSearch';
import { SHORTCUT_DEFS } from '../../../shared/shortcuts';
import type { AppState } from '../../../shared/types';
import { resolveVoice } from '../../../shared/voice';
import { lazyPart, type LazyPart } from '../components/lazyPart';
import type { IconName } from '../ui/icons/registry';
import { serviceShown, type ServiceId } from './services';

export type { SettingsSectionId } from '../../../shared/settingsPlaces';

/** The lists that open on a page of their own. */
export type SettingsPageId = 'profiles' | 'mcpServers' | 'trustedFolders' | 'consents' | 'trustedLinks' | 'sqlAsk' | 'usage' | 'accounts';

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
  component: LazyPart;
  rows: readonly SettingsRowDef[];
  /** The section is shown only while this feature is on. */
  feature?: FeatureId;
}

export const SETTINGS_PAGES: Readonly<Record<SettingsPageId, { titleKey: MessageKey; /** The row that opens it. */ row: string; component: LazyPart }>> = {
  profiles: { row: 'profiles', titleKey: 'Polecenia w komórkach', component: lazyPart(() => import('./sections/ProfilesPage').then((m) => ({ default: m.ProfilesPage }))) },
  mcpServers: { row: 'mcpServers', titleKey: 'Własne narzędzia', component: lazyPart(() => import('../catalog/McpServersPage').then((m) => ({ default: m.McpServers }))) },
  trustedFolders: { row: 'trustedFolders', titleKey: 'Zaufane foldery', component: lazyPart(() => import('../agent/TrustedFoldersPage').then((m) => ({ default: m.TrustedFoldersPage }))) },
  consents: { row: 'consents', titleKey: 'Zapamiętane zgody', component: lazyPart(() => import('../agent/ConsentsPage').then((m) => ({ default: m.ConsentsPage }))) },
  trustedLinks: { row: 'links-opened-without-asking', titleKey: 'Zaufane strony', component: lazyPart(() => import('./sections/TrustedLinksPage').then((m) => ({ default: m.TrustedLinksPage }))) },
  sqlAsk: { row: 'agent-sql-ask', titleKey: 'Zapytania SQL, które zawsze pytają', component: lazyPart(() => import('./sections/SqlAskPage').then((m) => ({ default: m.SqlAskPage }))) },
  accounts: { row: 'accounts', titleKey: 'Konta i limity', component: lazyPart(() => import('../components/AccountsSettings').then((m) => ({ default: m.AccountsSettings }))) },
  usage: { row: 'usage', titleKey: 'Historia użycia', component: lazyPart(() => import('./sections/UsageSection').then((m) => ({ default: m.UsageSection }))) },
};

/** Every section, in the order of the list. */
export const SETTINGS_SECTIONS: readonly SettingsSectionDef[] = [
  {
    id: 'general', titleKey: 'Ogólne', icon: 'settings', group: 'app',
    component: lazyPart(() => import('./sections/GeneralSection').then((m) => ({ default: m.GeneralSection }))),
    rows: [
      { id: 'language', titleKey: 'Język', keywords: ['Język aplikacji'] },
      { id: 'version', titleKey: 'Wersja', keywords: ['Aktualizacje', 'Sposób instalowania aktualizacji'] },
    ],
  },
  {
    id: 'appearance', titleKey: 'Wygląd', icon: 'palette', group: 'app',
    component: lazyPart(() => import('./sections/AppearanceSection')),
    rows: [
      { id: 'theme', titleKey: 'Motyw', keywords: ['Jasny', 'Ciemny'] },
      { id: 'density', titleKey: 'Gęstość', keywords: ['Gęstość interfejsu'] },
      { id: 'fontSize', titleKey: 'Rozmiar tekstu terminala', keywords: ['czcionka', 'Rozmiar czcionki terminala (nowe komórki)'] },
      { id: 'startAnimation', titleKey: 'Animacja przy starcie' },
      { id: 'movingFaces', titleKey: 'Ruchome awatary', feature: 'agentMode' },
    ],
  },
  {
    id: 'chat', titleKey: 'Czaty', icon: 'chat', group: 'app', feature: 'agentMode',
    component: lazyPart(() => import('./sections/ChatSection').then((m) => ({ default: m.ChatSection }))),
    rows: [
      { id: 'send-key', titleKey: 'Klawisz wysyłania', keywords: ['enter'] },
      { id: 'defaultPermission', titleKey: 'Nowe czaty', keywords: ['uprawnienia', 'Domyślne uprawnienia nowych czatów'] },
      { id: 'consents', page: 'consents', titleKey: 'Zapamiętane zgody', keywords: ['uprawnienia', 'Zawsze zezwalaj'] },
      { id: 'turnSteps', titleKey: 'Kroki agenta', keywords: ['Kroki zakończonej tury'] },
      { id: 'firstSteps', titleKey: 'Propozycje na start' },
    ],
  },
  {
    id: 'voice', titleKey: 'Głos', icon: 'audio-lines', group: 'app', feature: 'voice',
    component: lazyPart(() => import('./sections/VoiceSection').then((m) => ({ default: m.VoiceSection }))),
    rows: [
      { id: 'voice-language', titleKey: 'Język mowy', keywords: ['Dyktuj', 'Rozmowa'] },
      { id: 'hearModel', titleKey: 'Rozpoznawanie mowy', keywords: ['Dyktuj', 'Pobierz model'] },
      { id: 'speaker', titleKey: 'Głos, który czyta odpowiedzi', keywords: ['Pobierz głos'] },
      { id: 'talkMode', titleKey: 'Sposób mówienia', keywords: ['Rozmowa', 'Przytrzymuję', 'Ciągle'] },
      { id: 'talkKey', titleKey: 'Klawisz mówienia', keywords: ['Rozmowa'], isShown: ({ state }) => resolveVoice(state.settings.voice).mode === 'hold' },
      { id: 'pauseMs', titleKey: 'Wyślij po ciszy', keywords: ['Rozmowa'], isShown: ({ state }) => resolveVoice(state.settings.voice).mode === 'free' },
      { id: 'speed', titleKey: 'Szybkość czytania', keywords: ['Rozmowa'] },
      { id: 'microphone', titleKey: 'Mikrofon' },
    ],
  },
  {
    id: 'alerts', titleKey: 'Powiadomienia', icon: 'bell', group: 'app',
    component: lazyPart(() => import('../components/AlertsSettings').then((m) => ({ default: m.AlertsSettings }))),
    rows: [
      { id: 'alerts-enabled', titleKey: 'Powiadomienia i dźwięki' },
      { id: 'sound-pack', titleKey: 'Paczka dźwięków', keywords: ['Dźwięk'] },
      { id: 'alert-done', titleKey: 'Gotowe', keywords: ['Dźwięk'] },
      { id: 'alert-attention', titleKey: 'Potrzebują Cię', keywords: ['Dźwięk', 'Czeka na Ciebie'] },
      { id: 'alert-error', titleKey: 'Błąd', keywords: ['Dźwięk'] },
      { id: 'alert-volume', titleKey: 'Głośność', keywords: ['Dźwięk'] },
      { id: 'quiet-enabled', titleKey: 'Godziny ciszy' },
    ],
  },
  {
    id: 'shortcuts', titleKey: 'Skróty', icon: 'keyboard', group: 'app',
    component: lazyPart(() => import('./sections/ShortcutsSection').then((m) => ({ default: m.ShortcutsSection }))),
    rows: SHORTCUT_DEFS.map((d) => ({ id: d.id, titleKey: d.label, ...(d.feature ? { feature: d.feature } : {}) })),
  },
  {
    // The providers; the account switcher and the limit warnings are on the page of the last row.
    id: 'providers', titleKey: 'Dostawcy i konta', icon: 'plug', group: 'app',
    component: lazyPart(() => import('../providers/ProvidersSection')),
    rows: [
      { id: 'default', titleKey: 'Nowi agenci, czaty i komórki', keywords: ['Domyślny dostawca', 'Model'] },
      { id: 'connected', titleKey: 'Twoi dostawcy', keywords: ['Włączeni'] },
      { id: 'others', titleKey: 'Dodaj dostawcę', keywords: ['Inni dostawcy'] },
      { id: 'custom', titleKey: 'Własne polecenie', keywords: ['Własny adres API', 'Własne polecenia i punkty końcowe'] },
      { id: 'accounts', page: 'accounts', titleKey: 'Konta i limity', keywords: ['Switcher kont', 'Ostrzeżenia o limitach'] },
      { id: 'switch-enabled', page: 'accounts', titleKey: 'Przełączaj konta, gdy skończy się limit', keywords: ['Switcher kont', 'Przełączaj konto Claude automatycznie', 'Także konta Codex', 'Przełączanie kont…'] },
      // Only who had the accounts of Codex left out sees their own switch.
      { id: 'switch-codex', page: 'accounts', titleKey: 'Także konta Codex', keywords: ['Switcher kont'], isShown: ({ state }) => isCodexLeftOut(state.settings.accountSwitch) },
      { id: 'switch-mode', page: 'accounts', titleKey: 'Zanim przełączysz', keywords: ['Switcher kont', 'Gdy jest konto z zapasem'] },
      { id: 'switch-sessions', page: 'accounts', titleKey: 'Otwarte rozmowy Claude po zmianie konta', keywords: ['Switcher kont'] },
      { id: 'account-groups', page: 'accounts', titleKey: 'Grupy kont', keywords: ['Switcher kont', 'Konto rezerwowe', 'Po równo'] },
      { id: 'limits-enabled', page: 'accounts', titleKey: 'Ostrzegaj, gdy zostanie mniej niż', keywords: ['Ostrzeżenia o limitach', 'Ostrzeżenia o limitach i Switcher kont'] },
      // Behind "Zaawansowane".
      { id: 'switch-fiveHour', page: 'accounts', titleKey: 'Limit 5 godzin: mniej niż', descriptionKey: 'Przełączanie', keywords: ['Switcher kont', 'Limit 5-godzinny'] },
      { id: 'switch-sevenDay', page: 'accounts', titleKey: 'Limit 7 dni: mniej niż', descriptionKey: 'Przełączanie', keywords: ['Switcher kont', 'Limit 7-dniowy'] },
      { id: 'switch-cooldown', page: 'accounts', titleKey: 'Najwyżej jedno przełączenie na', keywords: ['Switcher kont'] },
      { id: 'login-resume', page: 'accounts', titleKey: 'Po zmianie konta wznawiaj sesje wstrzymane przez Claude Code' },
      { id: 'switch-strategy', page: 'accounts', titleKey: 'Wybór konta', keywords: ['Switcher kont'] },
      { id: 'switch-target-claude', page: 'accounts', titleKey: 'Przełączaj na', descriptionKey: 'Na jakie konto przełączać', keywords: ['Switcher kont'] },
      { id: 'switch-primary-claude', page: 'accounts', titleKey: 'Konto podstawowe', descriptionKey: 'Na jakie konto przełączać', keywords: ['Switcher kont'] },
      { id: 'switch-target-codex', page: 'accounts', titleKey: 'Przełączaj na', descriptionKey: 'Także konta Codex', keywords: ['Switcher kont'], isShown: ({ state }) => state.settings.accountSwitch.codex },
      { id: 'switch-primary-codex', page: 'accounts', titleKey: 'Konto podstawowe', descriptionKey: 'Także konta Codex', keywords: ['Switcher kont'], isShown: ({ state }) => state.settings.accountSwitch.codex },
      { id: 'switch-return', page: 'accounts', titleKey: 'Wracaj na konto podstawowe po resecie', keywords: ['Switcher kont'] },
      { id: 'limit-fiveHour', page: 'accounts', titleKey: 'Limit 5 godzin: mniej niż', descriptionKey: 'Ostrzeżenia', keywords: ['Ostrzeżenia o limitach', 'Limit 5-godzinny'] },
      { id: 'limit-sevenDay', page: 'accounts', titleKey: 'Limit 7 dni: mniej niż', descriptionKey: 'Ostrzeżenia', keywords: ['Ostrzeżenia o limitach', 'Limit 7-dniowy'] },
      { id: 'limits-resets', page: 'accounts', titleKey: 'Powiadom, gdy limit znowu jest dostępny', keywords: ['Ostrzeżenia o limitach'] },
      { id: 'ai-usage', page: 'accounts', titleKey: 'Pokazuj pierścienie limitów' },
      { id: 'usage-interval', page: 'accounts', titleKey: 'Odświeżanie limitów' },
    ],
  },
  {
    id: 'behaviour', titleKey: 'Działanie aplikacji', icon: 'layout', group: 'computer',
    component: lazyPart(() => import('./sections/BehaviourSection').then((m) => ({ default: m.BehaviourSection }))),
    rows: [
      { id: 'start-with-system', service: 'startWithSystem', titleKey: 'Uruchamiaj unimux razem z systemem', descriptionKey: 'Startuje po cichu, bez otwierania okna.', keywords: ['autostart', 'zasobnik'] },
      { id: 'background', service: 'background', titleKey: 'Zostaw unimux w tle po zamknięciu okna', descriptionKey: 'Agenci i zaplanowane zadania pracują dalej.', keywords: ['zasobnik', 'tło', 'zamykanie'] },
      { id: 'keep-awake', service: 'keepAwake', titleKey: 'Nie usypiaj komputera', keywords: ['uśpienie', 'bateria'] },
      { id: 'island', service: 'island', titleKey: 'Wyspa', descriptionKey: 'Mała pigułka u góry ekranu.' },
      { id: 'island-screens', service: 'island', titleKey: 'Gdzie jest wyspa', keywords: ['Wyspa'] },
      { id: 'dock', service: 'dock', titleKey: 'Dok agentów', descriptionKey: 'Twoi agenci przy krawędzi ekranu.' },
      { id: 'dock-edge', service: 'dock', titleKey: 'Strona doku', keywords: ['Dok agentów'] },
      { id: 'dock-auto-hide', service: 'dock', titleKey: 'Chowaj dok, gdy coś go zasłania', descriptionKey: 'Wysuwa się, gdy najedziesz na krawędź ekranu.', keywords: ['Dok agentów'] },
      { id: 'agent-browser', feature: 'agentBrowser', titleKey: 'Agenci mogą używać przeglądarki w unimux', descriptionKey: 'Formularze pytają zawsze, ale strona potrafi wysłać wpisany tekst także bez pytania.', keywords: ['Przeglądarka'] },
      { id: 'browser-search', feature: 'agentBrowser', titleKey: 'Wyszukiwarka', descriptionKey: 'Gdy w polu adresu wpiszesz słowa zamiast adresu.', keywords: ['Przeglądarka'] },
      { id: 'browser-clear', feature: 'agentBrowser', titleKey: 'Wyczyść dane przeglądarki', descriptionKey: 'Zalogowania, pliki stron i lista tego, co robili agenci.', keywords: ['Przeglądarka'] },
      { id: 'control', feature: 'computerControl', titleKey: 'Agenci mogą używać programów na tym komputerze', keywords: ['Sterowanie komputerem'] },
    ],
  },
  {
    id: 'terminal', titleKey: 'Terminal i SSH', icon: 'terminal', group: 'computer',
    component: lazyPart(() => import('./sections/TerminalSection').then((m) => ({ default: m.TerminalSection }))),
    rows: [
      { id: 'shell', titleKey: 'Powłoka', keywords: ['Shell'] },
      { id: 'copy-on-select', titleKey: 'Kopiuj zaznaczony tekst', descriptionKey: 'Tekst zaznaczony myszą w terminalu od razu trafia do schowka.' },
      { id: 'ssh-theme', titleKey: 'Motyw terminala SSH' },
      { id: 'ssh-restore', titleKey: 'Przywracaj połączenia SSH', descriptionKey: 'Po ponownym uruchomieniu unimux.', keywords: ['Przywracaj sesje SSH po ponownym uruchomieniu'] },
      { id: 'forget-remembered-key-passphrases', titleKey: 'Zapamiętane hasła kluczy', keywords: ['Sejf haseł', 'Zapomnij zapamiętane hasła kluczy'] },
      { id: 'clear-all-command-history', titleKey: 'Historia poleceń SSH', keywords: ['Wyczyść całą historię poleceń', 'Podpowiedzi poleceń'] },
    ],
  },
  {
    id: 'advanced', titleKey: 'Zaawansowane', icon: 'checklist', group: 'computer',
    component: lazyPart(() => import('./sections/AdvancedSection').then((m) => ({ default: m.AdvancedSection }))),
    rows: [
      { id: 'profiles', page: 'profiles', titleKey: 'Polecenia w komórkach', keywords: ['Profile agentów', 'Terminal'] },
      { id: 'mcpServers', page: 'mcpServers', titleKey: 'Własne narzędzia', keywords: ['Serwery MCP', 'Sekrety', 'Importuj narzędzia'] },
      { id: 'delegation-max', titleKey: 'Najwięcej agentów naraz' },
      { id: 'trustedFolders', page: 'trustedFolders', titleKey: 'Zaufane foldery', feature: 'agentMode' },
      { id: 'links-opened-without-asking', page: 'trustedLinks', titleKey: 'Zaufane strony', keywords: ['Linki otwierane bez pytania'], isShown: ({ state }) => trustedHosts(state.settings.trustedLinkHosts).length > 0 },
      { id: 'scripts', titleKey: 'Skrypty odświeżania', keywords: ['skrypt', 'odświeżanie', 'Pulpit', 'Wstrzymaj wszystkie skrypty odświeżania'], feature: 'dashboard', open: () => void import('../shell/railView').then((m) => m.openRailView('dashboard')) },
      { id: 'routinesEnabled', titleKey: 'Automatyzacje', keywords: ['Uruchamiaj automatyzacje', 'Harmonogram', 'Przepływy pracy'], feature: 'agentMode', open: () => void import('../shell/railView').then((m) => m.openRailView('workflows')) },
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
