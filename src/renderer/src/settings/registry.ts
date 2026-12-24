// The Settings section registry (1.3.0): one entry per section with its title, icon, nav group, lazy component and the
// rows the search finds without rendering the section. Section owners append their entry to SETTINGS_SECTIONS; the
// Settings page sorts the sections by SETTINGS_SECTION_ORDER.

import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { FeatureId } from '../../../shared/features';
import type { MessageKey } from '../../../shared/i18n';
import type { SearchableRow } from '../../../shared/settingsSearch';
import { SHORTCUT_DEFS } from '../../../shared/shortcuts';
import { AGENT_MODE_ROWS } from '../agent/agentModeSettings';
import type { IconName } from '../ui/icons/registry';

export type SettingsSectionId =
  | 'general'
  | 'appearance'
  | 'terminal'
  | 'alerts'
  | 'providers'
  | 'agents'
  | 'agentMode'
  | 'skills'
  | 'mcpServers'
  | 'dashboard'
  | 'schedule'
  | 'usage'
  | 'shortcuts'
  | 'ssh';

/** One searchable row of a section; `platform` keeps a row to Windows or macOS only. */
export interface SettingsRowDef {
  id: string;
  titleKey: MessageKey;
  descriptionKey?: MessageKey;
  keywords?: MessageKey[];
  platform?: 'win' | 'mac';
  /** The row is shown (and found) only while this feature is on. */
  feature?: FeatureId;
}

export interface SettingsSectionDef {
  id: SettingsSectionId;
  titleKey: MessageKey;
  icon: IconName;
  group: 'app' | 'agents' | 'connections';
  component: LazyExoticComponent<ComponentType>;
  rows: SettingsRowDef[];
  /** The section is shown only while this feature is on. */
  feature?: FeatureId;
}

/** Nav order: the `app` group, then `agents`, then `connections`. */
export const SETTINGS_SECTION_ORDER: readonly SettingsSectionId[] = [
  'general',
  'appearance',
  'terminal',
  'alerts',
  'shortcuts',
  'usage',
  'providers',
  'agents',
  'agentMode',
  'skills',
  'mcpServers',
  'dashboard',
  'schedule',
  'ssh',
];

/** The nav icon of every section. */
export const SETTINGS_SECTION_ICONS: Readonly<Record<SettingsSectionId, IconName>> = {
  general: 'settings',
  appearance: 'palette',
  terminal: 'terminal',
  alerts: 'bell',
  shortcuts: 'keyboard',
  providers: 'plug',
  agents: 'users',
  agentMode: 'chat',
  skills: 'sparkle',
  mcpServers: 'server',
  dashboard: 'dashboard',
  schedule: 'clock',
  usage: 'chart',
  ssh: 'key',
};

/**
 * Every section of Settings; section owners append their entry here (the page sorts them by SETTINGS_SECTION_ORDER).
 * A row whose hint changes with the setting, or has numbers in it, declares the hint that reads well on its own (or none):
 * the search translates the texts without parameters.
 */
export const SETTINGS_SECTIONS: SettingsSectionDef[] = [
  {
    id: 'general', titleKey: 'Ogólne', icon: SETTINGS_SECTION_ICONS.general, group: 'app',
    component: lazy(() => import('./sections/GeneralSection').then((m) => ({ default: m.GeneralSection }))),
    rows: [
      { id: 'language', titleKey: 'Język aplikacji', descriptionKey: 'Zmiana języka działa od razu.' },
      { id: 'confirm-close', titleKey: 'Pytaj przed zamknięciem pracujących agentów', descriptionKey: 'Zamknięcie zakładki, komórki lub aplikacji, gdy agent Claude lub Codex jest w trakcie tury, najpierw pyta o potwierdzenie.' },
      { id: 'links-opened-without-asking', titleKey: 'Linki otwierane bez pytania', descriptionKey: 'Linki z tych adresów otwierają się z terminala od razu. Usuń adres, aby znów pytać.' },
      { id: 'strip-scope', titleKey: 'Karty na górnym pasku', descriptionKey: 'Pasek pokazuje otwarte siatki i pliki wszystkich projektów naraz.' },
      { id: 'panel-monitor', titleKey: 'Panel „Monitor”', descriptionKey: 'Co obciąża komputer: procesor i pamięć agentów, terminali i aplikacji. Dodaje kafelek na lewym pasku.' },
      { id: 'panel-waiting', titleKey: 'Panel „Czeka na Ciebie”', descriptionKey: 'Lista komórek, które czekają na Ciebie, ze wszystkich siatek i okien, z licznikiem na kafelku. Skróty do następnej i poprzedniej czekającej komórki działają także bez niego.' },
      { id: 'updates', titleKey: 'Sposób instalowania aktualizacji', descriptionKey: 'Aplikacja startuje od razu. Aktualizacje pobierają się w tle, a przycisk w stopce zainstaluje je, gdy zechcesz.', keywords: ['Aktualizacje'] },
      { id: 'data-folder', titleKey: 'Folder danych', descriptionKey: 'Projekty, ustawienia i rozmowy trybu Agent są zapisane w tym folderze. Tu trafiają też kopie uszkodzonych plików.' },
    ],
  },
  {
    id: 'appearance', titleKey: 'Wygląd', icon: SETTINGS_SECTION_ICONS.appearance, group: 'app',
    component: lazy(() => import('./sections/AppearanceSection')),
    rows: [
      { id: 'cellGap', titleKey: 'Odstęp między komórkami' },
      { id: 'density', titleKey: 'Gęstość interfejsu' },
      { id: 'fontSize', titleKey: 'Rozmiar czcionki terminala (nowe komórki)', descriptionKey: 'Dotyczy nowo otwieranych komórek terminala.' },
    ],
  },
  {
    id: 'terminal', titleKey: 'Terminal', icon: SETTINGS_SECTION_ICONS.terminal, group: 'app',
    component: lazy(() => import('./sections/TerminalSection').then((m) => ({ default: m.TerminalSection }))),
    rows: [
      { id: 'shell', titleKey: 'Shell', descriptionKey: 'Powłoka uruchamiana w nowych komórkach shell.' },
      { id: 'scrollback', titleKey: 'Historia przewijania terminala', descriptionKey: 'Ile wierszy historii trzyma każdy terminal. Więcej wierszy to więcej pamięci. Zmiana działa od razu we wszystkich terminalach; zmniejszenie usuwa najstarsze wiersze.' },
      { id: 'background-load', titleKey: 'Wczytywanie sesji w tle po uruchomieniu', descriptionKey: 'Sesje startują dopiero po otwarciu zakładki. Zakładki bez uruchomionych sesji nie pokazują statusu ani alertów.' },
    ],
  },
  {
    id: 'alerts', titleKey: 'Powiadomienia i dźwięki', icon: SETTINGS_SECTION_ICONS.alerts, group: 'app',
    component: lazy(() => import('../components/AlertsSettings').then((m) => ({ default: m.AlertsSettings }))),
    rows: [
      { id: 'alerts-enabled', titleKey: 'Powiadomienia i dźwięki', descriptionKey: 'Wyłącz, aby agenci niczego nie sygnalizowali: ani okienkami, ani dźwiękiem. Ustawienia poniżej zostają zapamiętane.', keywords: ['Zdarzenia agentów'] },
      { id: 'alert-volume', titleKey: 'Głośność', keywords: ['Dźwięk'] },
      { id: 'alert-focused', titleKey: 'Powiadamiaj i graj dźwięk także w aktywnym oknie', descriptionKey: 'Domyślnie, gdy patrzysz na komórkę w aktywnym oknie aplikacji, nie dostajesz ani powiadomienia, ani dźwięku. Po włączeniu dostaniesz je zawsze, gdy agent skończy pracę, potrzebuje Ciebie albo zgłosi błąd.' },
      { id: 'alert-actions', titleKey: 'Przyciski w powiadomieniach o zgodę', descriptionKey: 'Gdy agent prosi o zgodę na użycie narzędzia, powiadomienie ma przyciski Zezwól, Odrzuć i Pokaż. Zezwól i Odrzuć odpowiadają tylko wtedy, gdy to samo okno zgody jest wciąż otwarte i nic w komórce się nie zmieniło; inaczej tylko pokazują komórkę. Dotyczy Claude Code i Codex.' },
      { id: 'alert-flash', titleKey: 'Zwróć uwagę na okno, gdy agent potrzebuje Ciebie', descriptionKey: 'Tylko gdy okno nie jest aktywne. Windows: przycisk aplikacji na pasku zadań miga, aż przejdziesz do okna. macOS: ikona w Docku podskakuje raz.' },
      { id: 'quiet-enabled', titleKey: 'Godziny ciszy', descriptionKey: 'Nie powiadamiaj i nie graj dźwięku w godzinach ciszy' },
      { id: 'limit-warnings-and-the-account-switcher', titleKey: 'Ostrzeżenia o limitach i Switcher kont', descriptionKey: 'Są teraz w sekcji „Konta i limity”.' },
      { id: 'taskbar-badge', titleKey: 'Liczba agentów czekających na Ciebie', descriptionKey: 'Plakietka z liczbą na ikonie w Docku. Liczą się agenci, którzy czekają na zgodę albo odpowiedź, we wszystkich oknach; wyciszone komórki nie.', keywords: ['Pasek zadań i Dock'], platform: 'mac' },
    ],
  },
  {
    id: 'shortcuts', titleKey: 'Skróty klawiszowe', icon: SETTINGS_SECTION_ICONS.shortcuts, group: 'app',
    component: lazy(() => import('./sections/ShortcutsSection').then((m) => ({ default: m.ShortcutsSection }))),
    rows: SHORTCUT_DEFS.map((d) => ({ id: d.id, titleKey: d.label, ...(d.feature ? { feature: d.feature } : {}) })),
  },
  {
    // The providers page, with the accounts, the account switcher and the limit warnings ("Konta i limity" until 1.2.8) below it.
    id: 'providers', titleKey: 'Dostawcy', icon: SETTINGS_SECTION_ICONS.providers, group: 'agents',
    component: lazy(() => import('../providers/ProvidersSection')),
    rows: [
      { id: 'default', titleKey: 'Domyślny dostawca', descriptionKey: 'Nowe komórki i nowi agenci zaczynają od tego dostawcy.', keywords: ['Model'] },
      { id: 'connected', titleKey: 'Połączeni' },
      { id: 'others', titleKey: 'Inni dostawcy' },
      { id: 'custom', titleKey: 'Własne polecenia i punkty końcowe' },
      { id: 'ai-usage', titleKey: 'Pokazuj pierścienie limitów', descriptionKey: 'Ile zostało z limitów podłączonych dostawców, na pasku po lewej stronie okna.', keywords: ['Konta i limity'] },
      { id: 'usage-interval', titleKey: 'Odświeżanie limitów', descriptionKey: 'Jak często odświeżać zużycie limitów.' },
      { id: 'switch-enabled', titleKey: 'Przełączaj konto Claude automatycznie', keywords: ['Switcher kont'] },
      { id: 'switch-fiveHour', titleKey: 'Limit 5-godzinny', keywords: ['Switcher kont'] },
      { id: 'switch-sevenDay', titleKey: 'Limit 7-dniowy', keywords: ['Switcher kont'] },
      { id: 'switch-mode', titleKey: 'Gdy jest konto z zapasem', keywords: ['Switcher kont'] },
      { id: 'switch-strategy', titleKey: 'Wybór konta', descriptionKey: 'Dotyczy kont Claude i Codex, gdy kilka ma zapas. Najwcześniejszy reset tygodniowy najpierw zużywa limit, który i tak by przepadł (konto z co najmniej 10 punktami zapasu do progów ma pierwszeństwo). Konto wybrane w „Przełączaj na” zawsze wygrywa. Gdy konto główne wyczerpie limit, a wszystkie konta są ponad progami, aplikacja przełącza na konto z największym zapasem (co najmniej 3 punkty).', keywords: ['Switcher kont'] },
      { id: 'switch-target-claude', titleKey: 'Przełączaj na', keywords: ['Switcher kont'] },
      { id: 'switch-primary-claude', titleKey: 'Konto podstawowe', keywords: ['Switcher kont'] },
      { id: 'switch-return', titleKey: 'Wracaj na konto podstawowe po resecie', descriptionKey: 'Gdy konto podstawowe opuszczone z powodu limitu znowu jest poniżej progów po swoim resecie.', keywords: ['Switcher kont'] },
      { id: 'switch-cooldown', titleKey: 'Najwyżej jedno przełączenie na', keywords: ['Switcher kont'] },
      { id: 'switch-codex', titleKey: 'Także konta Codex', descriptionKey: 'Konta Codex zapisane w aplikacji. Otwarte sesje Codex mogą korzystać z poprzedniego konta, dopóki nie uruchomisz ich ponownie.', keywords: ['Switcher kont'] },
      { id: 'switch-target-codex', titleKey: 'Przełączaj na', descriptionKey: 'Także konta Codex', keywords: ['Switcher kont'] },
      { id: 'switch-primary-codex', titleKey: 'Konto podstawowe', descriptionKey: 'Także konta Codex', keywords: ['Switcher kont'] },
      { id: 'login-resume', titleKey: 'Po zmianie konta wznawiaj sesje wstrzymane przez Claude Code', descriptionKey: 'Gdy konto główne Claude zmieni się na konto z zapasem, aplikacja wyśle „continue” do sesji zatrzymanych na limicie: także gdy Claude Code pyta, czy czekać na reset limitu (aplikacja zamyka to pytanie klawiszem Esc), i gdy przerwał automatyczne wznowienie. Tylko gdy w sesji nic nie wpisano i nie czeka inne pytanie.' },
      { id: 'limits-enabled', titleKey: 'Ostrzeżenia o limitach', descriptionKey: 'Powiadomienie systemowe, gdy konto Claude lub Codex wykorzysta wybraną część limitu: raz na konto, okno i okres limitu, także po ponownym uruchomieniu aplikacji. Nie dotyczy kont z wygasłym logowaniem. Kliknięcie otwiera kartę limitów. Obowiązują główny przełącznik i godziny ciszy z sekcji „Powiadomienia i dźwięki”.' },
      { id: 'limit-fiveHour', titleKey: 'Limit 5-godzinny', keywords: ['Ostrzeżenia o limitach'] },
      { id: 'limit-sevenDay', titleKey: 'Limit 7-dniowy', keywords: ['Ostrzeżenia o limitach'] },
      { id: 'limits-resets', titleKey: 'Powiadom, gdy limit znowu jest dostępny', descriptionKey: 'Po resecie okna, które przekroczyło próg.', keywords: ['Ostrzeżenia o limitach'] },
    ],
  },
  {
    id: 'agents', titleKey: 'Agenci', icon: SETTINGS_SECTION_ICONS.agents, group: 'agents',
    component: lazy(() => import('./sections/AgentsSection').then((m) => ({ default: m.AgentsSection }))),
    rows: [
      { id: 'profiles', titleKey: 'Profile agentów', descriptionKey: 'Profil to gotowy sposób uruchamiania agenta: wybierasz polecenie (Claude, Codex lub zwykła powłoka), nazwę, kolor i opcje startowe. Każda nowa komórka z tym profilem startuje z tymi opcjami.' },
      { id: 'agent-tools', titleKey: 'Narzędzia unimux dla agentów', descriptionKey: 'Agenci Claude i Codex mogą zarządzać projektami, SSH, bazami, gitem i Biblioteką. Zmiana działa po restarcie agenta.', keywords: ['Agenci i unimux'] },
      { id: 'agent-tools-confirm', titleKey: 'Pytaj przed usuwaniem, pushem i zapisem na serwerach', descriptionKey: 'Agent czeka, aż zezwolisz na to w unimux. Zapytania zmieniające bazę danych, dodanie klucza na serwerze oraz zmiany harmonogramu i nowe przepływy pracy pytają zawsze.', keywords: ['Agenci i unimux'] },
      { id: 'agent-sql-ask', titleKey: 'Funkcje PostgreSQL, które zawsze pytają o zgodę', descriptionKey: 'Zapytanie agenta, które wywołuje taką funkcję, czeka na Twoją zgodę. Jedna nazwa w wierszu albo po przecinku; nazwa* obejmuje każdą funkcję zaczynającą się od nazwa. Podawaj nazwy bez schematu (http_get, nie net.http_get).', keywords: ['Agenci i unimux'] },
      { id: 'delegation-mode', titleKey: 'Kiedy koordynator tworzy agentów', descriptionKey: 'Koordynator tworzy agentów tylko wtedy, gdy o to poprosisz. Działa od następnego uruchomienia koordynatora.', keywords: ['Zespół AI: koordynator'] },
      { id: 'delegation-max', titleKey: 'Najwięcej agentów naraz', keywords: ['Zespół AI: koordynator'] },
      { id: 'memberWorktrees', titleKey: 'Osobny worktree dla agentów pomocniczych', descriptionKey: 'Agenci uruchomieni przez innych agentów, członkowie kanałów Dyrygenta i równoległe kroki przepływów pracy zmieniają pliki we własnym git worktree. Wątki uruchomione przez Ciebie pracują w folderze projektu.', feature: 'agentMode' },
      { id: 'trustedFolders', titleKey: 'Zaufane foldery', descriptionKey: 'Agenci w trybie Agent działają w tych folderach i w tym, co jest w środku, bez pytania o zaufanie. Foldery zaufane w Claude Code lub Codex też się liczą, ale nie ma ich na tej liście.', feature: 'agentMode' },
    ],
  },
  {
    id: 'agentMode', titleKey: 'Tryb Agent', icon: SETTINGS_SECTION_ICONS.agentMode, group: 'agents', feature: 'agentMode',
    component: lazy(() => import('./sections/AgentModeSection').then((m) => ({ default: m.AgentModeSection }))),
    rows: [...AGENT_MODE_ROWS],
  },
  {
    id: 'skills', titleKey: 'Umiejętności', icon: SETTINGS_SECTION_ICONS.skills, group: 'agents', feature: 'agentMode',
    component: lazy(() => import('./sections/SkillsSection').then((m) => ({ default: m.SkillsSection }))),
    rows: [
      { id: 'list', titleKey: 'Umiejętności', descriptionKey: 'Umiejętności użytkownika i otwartego projektu.' },
      { id: 'mirrors', titleKey: 'Kopie dla innych CLI', descriptionKey: 'unimux kopiuje umiejętności z folderów Claude Code dla CLI, które tych folderów nie czytają. Kopii zmienionej poza unimux nie nadpisuje.' },
    ],
  },
  {
    id: 'mcpServers', titleKey: 'Serwery MCP', icon: SETTINGS_SECTION_ICONS.mcpServers, group: 'agents',
    component: lazy(() => import('./sections/McpServersSection').then((m) => ({ default: m.McpServersSection }))),
    rows: [
      { id: 'list', titleKey: 'Serwery MCP', descriptionKey: 'Dodatkowe narzędzia dla agentów. Zmiany działają od następnego uruchomienia komórki albo wątku.', keywords: ['Sekrety'] },
      { id: 'import', titleKey: 'Importuj serwery MCP', descriptionKey: 'Dodaj serwer albo zaimportuj go z Claude Code, z projektu lub z Codex.' },
    ],
  },
  {
    id: 'dashboard', titleKey: 'Pulpit', icon: SETTINGS_SECTION_ICONS.dashboard, group: 'agents', feature: 'dashboard',
    component: lazy(() => import('./sections/DashboardSection').then((m) => ({ default: m.DashboardSection }))),
    rows: [
      { id: 'scriptsPaused', titleKey: 'Wstrzymaj wszystkie skrypty odświeżania', descriptionKey: 'Nie działa wtedy żaden skrypt pulpitu, harmonogramu ani przepływu pracy. Karty zachowują ostatnie wartości.', keywords: ['skrypt', 'odświeżanie'] },
      { id: 'scripts', titleKey: 'Skrypty odświeżania' },
    ],
  },
  {
    id: 'schedule', titleKey: 'Harmonogram', icon: SETTINGS_SECTION_ICONS.schedule, group: 'agents', feature: 'agentMode',
    component: lazy(() => import('./sections/ScheduleSection').then((m) => ({ default: m.ScheduleSection }))),
    rows: [
      { id: 'routinesEnabled', titleKey: 'Uruchamiaj zadania z harmonogramu', descriptionKey: 'Harmonogram uruchamia agentów bez Ciebie i zużywa Twoją subskrypcję.' },
    ],
  },
  {
    id: 'usage', titleKey: 'Użycie', icon: SETTINGS_SECTION_ICONS.usage, group: 'app', feature: 'usageLedger',
    component: lazy(() => import('./sections/UsageSection').then((m) => ({ default: m.UsageSection }))),
    rows: [
      { id: 'plans', titleKey: 'Plany i koszty', keywords: ['koszt', 'plan', 'cennik'] },
      { id: 'history', titleKey: 'Historia użycia' },
      { id: 'reset', titleKey: 'Wyczyść dziennik i wczytaj od nowa', descriptionKey: 'Dziennik użycia zostanie wyczyszczony i wczytany ponownie z rozmów na dysku. Dane trybu Agent sprzed tej chwili znikną.' },
    ],
  },
  {
    id: 'ssh', titleKey: 'SSH', icon: SETTINGS_SECTION_ICONS.ssh, group: 'connections',
    component: lazy(() => import('../components/ssh/SshSettings').then((m) => ({ default: m.SshSettings }))),
    rows: [
      { id: 'ssh-vault', titleKey: 'Sejf SSH' },
      { id: 'forget-remembered-key-passphrases', titleKey: 'Zapomnij zapamiętane hasła kluczy', descriptionKey: 'Hasła kluczy wpisane z opcją „Pamiętaj do zamknięcia aplikacji”.' },
      { id: 'ssh-restore', titleKey: 'Przywracaj sesje SSH po ponownym uruchomieniu', descriptionKey: 'Komórki SSH połączone w chwili zamknięcia aplikacji łączą się ponownie po jej uruchomieniu (z pytaniem o klucz hosta lub hasło, gdy jest potrzebne) i wracają do ostatniego katalogu. Pozostałe komórki czekają na połączenie. Host z opcją „Łącz ponownie po uruchomieniu aplikacji” łączy się zawsze.' },
      { id: 'ssh-bar', titleKey: 'Pasek stanu pod terminalami SSH', descriptionKey: 'Pod terminalem połączonej komórki SSH: system i nazwa hosta, procesor, pamięć, sieć, czas działania, zalogowani użytkownicy i zajętość dysku. Dane są odczytywane co 3 sekundy tym samym połączeniem SSH (krótki skrypt sh, bez ponownego logowania i bez wpisów w historii powłoki), tylko gdy komórka jest widoczna. Prawy przycisk myszy na pasku ukrywa go lub wybrane elementy.' },
      { id: 'bar-items', titleKey: 'Elementy paska', keywords: ['Pasek stanu'] },
      { id: 'cells-with-the-bar-hidden', titleKey: 'Pokaż we wszystkich', descriptionKey: 'Pasek stanu pod terminalami SSH' },
      { id: 'ssh-autocomplete', titleKey: 'Podpowiedzi poleceń w terminalach SSH', descriptionKey: 'Podczas pisania polecenia pod kursorem pojawiają się pasujące polecenia z historii hosta i jednowierszowe prompty z Biblioteki. Klawisze należą do powłoki; gdy lista jest widoczna, strzałka w dół wchodzi w nią, strzałka w prawo dopełnia szary tekst za kursorem, a Esc ją zamyka. Nie działa w programach pełnoekranowych (vim, htop, tmux).' },
      { id: 'ssh-path-complete', titleKey: 'Dopełnianie ścieżek z serwera', descriptionKey: 'Gdy wpisywane słowo jest ścieżką (po cd, ls, cat, vim, nano i podobnych poleceniach albo zawiera „/”), lista pokazuje pasujące pliki i foldery z serwera, foldery najpierw. Tab wstawia kolejne dopasowanie, Shift+Tab poprzednie, a Enter uruchamia polecenie. Folder jest odczytywany przez to samo połączenie SSH (polecenie ls), bez ponownego logowania.' },
      { id: 'clear-all-command-history', titleKey: 'Wyczyść całą historię poleceń', keywords: ['Podpowiedzi poleceń'] },
    ],
  },
];

/** The registry in nav order. */
export const orderedSettingsSections = (): SettingsSectionDef[] =>
  [...SETTINGS_SECTIONS].sort((a, b) => SETTINGS_SECTION_ORDER.indexOf(a.id) - SETTINGS_SECTION_ORDER.indexOf(b.id));

/** The rows of the sections as the search sees them, without the rows of the other platform. */
export function searchableRows(sections: readonly SettingsSectionDef[], platform: 'win32' | 'darwin'): SearchableRow[] {
  const other = platform === 'darwin' ? 'win' : 'mac';
  const rows: SearchableRow[] = [];
  for (const section of sections) {
    for (const row of section.rows) {
      if (row.platform === other) continue;
      rows.push({
        sectionId: section.id,
        sectionTitleKey: section.titleKey,
        rowId: row.id,
        titleKey: row.titleKey,
        ...(row.descriptionKey ? { descriptionKey: row.descriptionKey } : {}),
        ...(row.keywords?.length ? { keywords: row.keywords } : {}),
      });
    }
  }
  return rows;
}
