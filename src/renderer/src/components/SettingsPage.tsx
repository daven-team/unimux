import { Select } from './Select';
import { SettingRow, SettingsGroup } from './SettingRow';
import { ColorPicker } from './ColorPicker';
import { ProfileOptions } from './ProfileOptions';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { pickLanguage, useI18n } from '../i18n';
import { update, useStore } from '../store';
import { updateSettings, upsertProfile, removeProfile, uid } from '../../../shared/state';
import type { CliKind, ShellKind } from '../../../shared/types';
import { normalizeUpdateMode } from '../../../shared/updateMode';
import { AlertsSettings } from './AlertsSettings';
import { AccountsSettings } from './AccountsSettings';
import { SETTINGS_SECTION_IDS, SETTINGS_SECTIONS } from '../settingsSections';
import { ShortcutsSettings } from './ShortcutsSettings';
import { isLanguage, LANGUAGES } from '../../../shared/languages';
import { shellsForPlatform } from '../../../shared/platform';
import { profileCliChoices, shownProfileName } from '../../../shared/profiles';
import { providerDisplayName, type ProviderNameSource } from '../../../shared/providers';
import { featureOn } from '../features';
import { BACKGROUND_LOAD_MODES, BACKGROUND_MAX_CELLS, normalizeBackgroundLoad, type BackgroundLoadMode } from '../../../shared/backgroundLoad';
import type { MessageKey } from '../../../shared/i18n';
import { DEFAULT_SCROLLBACK_LINES, normalizeScrollback, SCROLLBACK_CHOICES } from '../../../shared/terminalLimits';
import { normalizeStripScope } from '../../../shared/workspaceOrder';
import { searchText, settingsSearchMatches } from '../../../shared/settingsSearch';
import { ISearch, IX, TSettings } from './icons';
import { trustedHosts, withoutTrustedHost } from '../../../shared/linkTrust';
import { SshSettings } from './ssh/SshSettings';
import { delegationOf, MAX_AGENTS_MAX, MAX_AGENTS_MIN, normalizeDelegation, normalizeMaxAgents } from '../../../shared/delegation';
import { BUILT_IN_SQL_ASK_FUNCTIONS, parseSqlAskFunctions } from '../../../shared/sqlAskFunctions';

const BACKGROUND_LABEL: Record<BackgroundLoadMode, MessageKey> = { visible: 'Tylko widoczne (jak dotąd)', project: 'Zakładki aktywnego projektu', all: 'Wszystkie projekty' };
const BACKGROUND_HINT: Record<BackgroundLoadMode, MessageKey> = {
  visible: 'Sesje startują dopiero po otwarciu zakładki. Zakładki bez uruchomionych sesji nie pokazują statusu ani alertów.',
  project: 'Pozostałe zakładki aktywnego projektu startują w tle (do {max} sesji po uruchomieniu). Inne projekty i reszta sesji startują po otwarciu.',
  all: 'Zakładki wszystkich projektów startują w tle, po kolei (do {max} sesji po uruchomieniu). Reszta startuje po otwarciu. Zużywa więcej pamięci i procesora.',
};
// 1.0.7: six sections instead of eight (updates joined the general settings). 1.1.2: "Konta i limity" (see settingsSections).
const sections = SETTINGS_SECTIONS;

/**
 * Hides, inside the rendered sections, what does not match the search: the rows of a settings card, then the groups and sections
 * left without a row. A hit in a section or group title keeps all of it. Marks with data-search-hidden (display: none in CSS),
 * so React's own markup stays as it is; returns how many rows each section keeps (the navigation shows the counts).
 */
function applySearch(root: HTMLElement, query: string): number[] {
  for (const el of root.querySelectorAll('[data-search-hidden]')) el.removeAttribute('data-search-hidden');
  const hide = (el: Element) => el.setAttribute('data-search-hidden', '');
  const hit = (el: Element | null | undefined) => !!el && settingsSearchMatches(el.textContent ?? '', query);
  const counts: number[] = [];
  for (const section of root.querySelectorAll<HTMLElement>('.settings-section')) {
    const sectionHit = hit(section.querySelector(':scope > h2'));
    let sectionAny = false;
    let shown = 0;
    // The shortcuts list filters itself (ShortcutsSettings gets the query): it counts when it still shows a row.
    for (const self of section.querySelectorAll('[data-search-self]')) {
      const rows = self.querySelectorAll('.shortcut-row').length;
      if (sectionHit || rows) { sectionAny = true; shown += rows; }
      else hide(self.closest('.settings-group') ?? self);
    }
    for (const group of section.querySelectorAll<HTMLElement>('.settings-group')) {
      if (group.querySelector('[data-search-self]')) continue;
      const groupHit = sectionHit || hit(group.querySelector(':scope > .settings-group-title')) || hit(group.querySelector(':scope > .settings-group-desc'));
      const rows = Array.from(group.querySelectorAll(':scope > .settings-card > *'));
      let groupAny = groupHit && !rows.length;
      if (groupAny) shown += 1;
      for (const row of rows) {
        if (groupHit || hit(row)) { groupAny = true; shown += 1; }
        else hide(row);
      }
      if (groupAny) sectionAny = true;
      else hide(group);
    }
    if (!sectionAny) hide(section);
    counts.push(sectionAny ? Math.max(1, shown) : 0);
  }
  return counts;
}

/**
 * 1.2.8: PostgreSQL functions whose call makes an agent's unimux MCP query ask first, on top of the built-in ones (listed
 * read-only under the hint). The text is kept as typed while the field has focus and saved, normalized, when it loses it.
 */
function SqlAskFunctionsRow({ value, disabled, onChange }: { value: string[]; disabled: boolean; onChange: (list: string[]) => void }) {
  const { tr } = useI18n();
  const [draft, setDraft] = useState<string | null>(null);
  // What is typed and not saved yet, and the latest save: a section switch or a closed Settings page saves it too.
  const pending = useRef<string | null>(null);
  const save = useRef(onChange);
  useEffect(() => { save.current = onChange; }, [onChange]);
  useEffect(() => () => { if (pending.current !== null) save.current(parseSqlAskFunctions(pending.current)); }, []);
  const edit = (text: string) => { pending.current = text; setDraft(text); };
  const commit = () => {
    if (draft === null) return;
    const list = parseSqlAskFunctions(draft);
    pending.current = null;
    setDraft(null);
    if (list.join('\n') !== value.join('\n')) onChange(list);
  };
  return <SettingRow title={tr('Funkcje PostgreSQL, które zawsze pytają o zgodę')} htmlFor="settings-agent-sql-ask" hint={<>
    {tr('Zapytanie agenta, które wywołuje taką funkcję, czeka na Twoją zgodę. Jedna nazwa w wierszu albo po przecinku; nazwa* obejmuje każdą funkcję zaczynającą się od nazwa. Podawaj nazwy bez schematu (http_get, nie net.http_get).')}
    <div className="agent-sql-ask-builtin">{tr('Wbudowane, pytają zawsze (także funkcje, których nazwa zaczyna się od jednej z nich): {list}', { list: BUILT_IN_SQL_ASK_FUNCTIONS.join(', ') })}</div>
  </>}>
    <textarea id="settings-agent-sql-ask" className="textarea agent-sql-ask-input" rows={4} spellCheck={false} disabled={disabled}
      placeholder={'audit_log\nnotify_*'} value={draft ?? value.join('\n')}
      onChange={(e) => edit(e.target.value)} onBlur={commit} />
  </SettingRow>;
}

export function SettingsPage() {
  const { tr, language } = useI18n();
  // Only the slices shown here: the page stays mounted (hidden) after a visit and must not re-render on every state edit.
  const settings = useStore((st) => st.s.settings);
  const profiles = useStore((st) => st.s.profiles);
  const [section, setSection] = useState(0);
  const [query, setQuery] = useState('');
  // While searching: how many rows each section keeps (the navigation's badges); empty when not searching.
  const [hits, setHits] = useState<number[]>([]);
  const noMatch = hits.length > 0 && hits.every((n) => n === 0);
  const settingsId = useId();
  const contentRef = useRef<HTMLDivElement>(null);
  const sectionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const searching = searchText(query) !== '';
  const selectSection = (index: number) => {
    setSection(index);
    setQuery('');
    contentRef.current?.scrollTo({ top: 0 });
  };
  const setSetting = (patch: Partial<typeof settings>) => update((st) => updateSettings(st, patch));
  const delegation = delegationOf({ settings });
  // 1.1.2: "Ustawienia przełączania" of the limits panel opens a section here and scrolls to its row (and focuses it).
  const sectionRequest = useStore((st) => st.ui.settingsSection);
  useEffect(() => {
    if (!sectionRequest) return;
    selectSection(Math.max(0, Math.min(sections.length - 1, sectionRequest.index)));
    const focus = sectionRequest.focus;
    if (focus) setTimeout(() => {
      const el = document.getElementById(focus);
      el?.scrollIntoView({ block: 'center' });
      el?.focus({ preventScroll: true });
    }, 50);
  }, [sectionRequest?.seq]);
  // While searching, a section may re-render on its own (a list loads, a setting changes) and add rows: the filter runs again
  // on every change of the markup (only childList, so its own data-search-hidden marks do not trigger it).
  useLayoutEffect(() => {
    const root = contentRef.current;
    if (!root) return;
    if (!searching) { setHits([]); return; }
    const run = () => {
      const next = applySearch(root, query);
      setHits((prev) => (prev.length === next.length && prev.every((n, i) => n === next[i]) ? prev : next));
    };
    run();
    let frame = 0;
    const observer = new MutationObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(run); });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [searching, query]);

  const body = (index: number): ReactNode => {
    switch (index) {
      case 0: return <>
        <SettingsGroup>
          <SettingRow title={tr('Język aplikacji')} htmlFor="settings-language" hint={tr('Zmiana języka działa od razu.')}>
            <Select id="settings-language" className="select" value={language} onChange={(event) => {
              // The new language's texts load first, so the page never shows untranslated keys.
              if (isLanguage(event.target.value)) pickLanguage(event.target.value, (language) => setSetting({ language }));
            }}>
              {LANGUAGES.map((option) => <option key={option.code} value={option.code} lang={option.code}>{option.name}</option>)}
            </Select>
          </SettingRow>
          <SettingRow title={tr('Pytaj przed zamknięciem pracujących agentów')} htmlFor="settings-confirm-close" hint={tr('Zamknięcie zakładki, komórki lub aplikacji, gdy agent Claude lub Codex jest w trakcie tury, najpierw pyta o potwierdzenie.')}>
            <input id="settings-confirm-close" className="setting-switch" type="checkbox" role="switch" checked={settings.confirmCloseWorking} onChange={(e) => setSetting({ confirmCloseWorking: e.target.checked })} />
          </SettingRow>
          {/* 1.2.5: hosts whose terminal links open without asking ("Nie pytaj więcej o ten adres"). */}
          <SettingRow title={tr('Linki otwierane bez pytania')} hint={trustedHosts(settings.trustedLinkHosts).length
            ? tr('Linki z tych adresów otwierają się z terminala od razu. Usuń adres, aby znów pytać.')
            : tr('Brak. Zaznacz „Nie pytaj więcej o ten adres”, otwierając link z terminala.')}>
            <div className="trusted-hosts">
              {trustedHosts(settings.trustedLinkHosts).map((host) => (
                <span key={host} className="trusted-host">{host}
                  <button className="btn ghost icon" title={tr('Usuń {host}', { host })} aria-label={tr('Usuń {host}', { host })}
                    onClick={() => setSetting({ trustedLinkHosts: withoutTrustedHost(settings.trustedLinkHosts, host) })}><IX /></button>
                </span>
              ))}
            </div>
          </SettingRow>
          <SettingRow title={tr('Karty na górnym pasku')} htmlFor="settings-strip-scope" hint={tr(settings.stripScope === 'project'
            ? 'Pasek pokazuje tylko gridy i pliki aktywnego projektu (oraz karty spoza projektów). Wybór innego projektu po lewej pokazuje jego karty.'
            : 'Pasek pokazuje otwarte gridy i pliki wszystkich projektów naraz.')}>
            <Select id="settings-strip-scope" className="select" value={settings.stripScope}
              onChange={(e) => setSetting({ stripScope: normalizeStripScope(e.target.value) })}>
              <option value="all">{tr('Wszystkich projektów')}</option>
              <option value="project">{tr('Tylko aktywnego projektu')}</option>
            </Select>
          </SettingRow>
        </SettingsGroup>
        {/* 1.0.9: optional tiles of the left rail, off by default. */}
        <SettingsGroup title={tr('Panele po lewej')}>
          <SettingRow title={tr('Panel „Monitor”')} htmlFor="settings-panel-monitor" hint={tr('Co obciąża komputer: procesor i pamięć agentów, terminali i aplikacji. Dodaje kafelek na lewym pasku.')}>
            <input id="settings-panel-monitor" className="setting-switch" type="checkbox" role="switch" checked={settings.sidePanels?.monitor === true} onChange={(e) => setSetting({ sidePanels: { ...settings.sidePanels, monitor: e.target.checked } })} />
          </SettingRow>
          <SettingRow title={tr('Panel „Czeka na Ciebie”')} htmlFor="settings-panel-waiting" hint={tr('Lista komórek, które czekają na Ciebie, ze wszystkich gridów i okien, z licznikiem na kafelku. Skróty do następnej i poprzedniej czekającej komórki działają także bez niego.')}>
            <input id="settings-panel-waiting" className="setting-switch" type="checkbox" role="switch" checked={settings.sidePanels?.waiting === true} onChange={(e) => setSetting({ sidePanels: { ...settings.sidePanels, waiting: e.target.checked } })} />
          </SettingRow>
        </SettingsGroup>
        <SettingsGroup title={tr('Aktualizacje')}>
          <SettingRow title={tr('Sposób instalowania aktualizacji')} htmlFor="settings-updates" hint={{
              manual: tr('Aplikacja startuje od razu. Aktualizacje pobierają się w tle, a przycisk w stopce zainstaluje je, gdy zechcesz.'),
              ask: tr('Przy starcie aplikacja sprawdza aktualizacje i pyta, czy zainstalować od razu. Pobieranie rusza w tle już podczas pytania. „Później” uruchamia obecną wersję, a przycisk w stopce zainstaluje aktualizację.'),
            }[settings.updateMode]}>
            <Select id="settings-updates" className="select" value={settings.updateMode}
              onChange={(e) => setSetting({ updateMode: normalizeUpdateMode(e.target.value) })}>
              <option value="ask">{tr('Automatycznie')}</option>
              <option value="manual">{tr('Ręcznie')}</option>
            </Select>
          </SettingRow>
        </SettingsGroup>
      </>;
      case 1: return <SettingsGroup>
        <SettingRow title={tr("Rozmiar czcionki terminala (nowe komórki)")} htmlFor="settings-font-size" hint={tr('Dotyczy nowo otwieranych komórek terminala.')}>
          <input id="settings-font-size" className="input" type="number" min={8} max={32} value={settings.fontSize} style={{ width: 72 }}
            onChange={(e) => setSetting({ fontSize: Math.max(8, Math.min(32, Number(e.target.value) || 13)) })} />
        </SettingRow>
        <SettingRow title={tr("Shell")} htmlFor="settings-shell" hint={tr('Powłoka uruchamiana w nowych komórkach shell.')}>
          <Select id="settings-shell" className="select" value={settings.shell} onChange={(e) => setSetting({ shell: e.target.value as ShellKind })}>
            {shellsForPlatform(window.mc.platform).map((shell) => <option key={shell.code} value={shell.code}>{shell.name}</option>)}
          </Select>
        </SettingRow>
        <SettingRow title={tr('Historia przewijania terminala')} htmlFor="settings-scrollback" hint={tr('Ile wierszy historii trzyma każdy terminal. Więcej wierszy to więcej pamięci. Zmiana działa od razu we wszystkich terminalach; zmniejszenie usuwa najstarsze wiersze.')}>
          <Select id="settings-scrollback" className="select" value={settings.scrollbackLines}
            onChange={(e) => setSetting({ scrollbackLines: normalizeScrollback(Number(e.target.value)) })}>
            {SCROLLBACK_CHOICES.map((lines) => <option key={lines} value={lines}>
              {tr(lines === DEFAULT_SCROLLBACK_LINES ? '{count} wierszy (domyślnie)' : '{count} wierszy', { count: lines.toLocaleString(language) })}
            </option>)}
          </Select>
        </SettingRow>
        <SettingRow title={tr('Wczytywanie sesji w tle po uruchomieniu')} htmlFor="settings-background-load" hint={tr(BACKGROUND_HINT[settings.backgroundLoad], { max: BACKGROUND_MAX_CELLS })}>
          <Select id="settings-background-load" className="select" value={settings.backgroundLoad}
            onChange={(e) => setSetting({ backgroundLoad: normalizeBackgroundLoad(e.target.value) })}>
            {BACKGROUND_LOAD_MODES.map((mode) => <option key={mode} value={mode}>{tr(BACKGROUND_LABEL[mode])}</option>)}
          </Select>
        </SettingRow>
      </SettingsGroup>;
      case 2: return <AlertsSettings />;
      case 3: return <AccountsSettings />;
      case 4: return <>
        <section className="settings-group settings-group-head">
          <h3 className="settings-group-title">{tr('Profile agentów')}</h3>
          <p className="settings-group-desc">{tr('Profil to gotowy sposób uruchamiania agenta: wybierasz polecenie (Claude, Codex lub zwykła powłoka), nazwę, kolor i opcje startowe. Każda nowa komórka z tym profilem startuje z tymi opcjami.')}</p>
        </section>
        {profiles.map((p) => (
          <SettingsGroup key={p.id}>
            <div className="profile-card" role="group" aria-label={shownProfileName(p, settings.shell, tr) || tr('Nowy profil')}>
              <div className="profile-head">
                <ColorPicker value={p.color} label={`${tr('Kolor')}: ${shownProfileName(p, settings.shell, tr)}`} onChange={(color) => update((st) => upsertProfile(st, { ...p, color }))} />
                <input id={`settings-profile-name-${p.id}`} className="input profile-name" aria-label={tr('Nazwa')} value={shownProfileName(p, settings.shell, tr)} placeholder={tr('Nazwa')} onChange={(e) => update((st) => upsertProfile(st, { ...p, name: e.target.value }))} />
                <Select id={`settings-profile-cli-${p.id}`} className="select profile-cli" aria-label="CLI" value={p.cli} onChange={(e) => update((st) => upsertProfile(st, { ...p, cli: e.target.value as CliKind }))}>
                  {profileCliChoices(p.cli, settings.providers, featureOn('providers')).map(({ cli, available }) => {
                    const name = cli === 'shell' ? 'shell' : providerDisplayName(cli, settings as ProviderNameSource);
                    return <option key={cli} value={cli}>{available ? name : tr('{name} (niedostępny)', { name })}</option>;
                  })}
                </Select>
                <button className="btn ghost icon" aria-label={tr('Usuń profil')} title={tr("Usuń profil")} onClick={() => update((st) => removeProfile(st, p.id))}><IX /></button>
              </div>
              <ProfileOptions profile={p} onChange={(args) => update((st) => upsertProfile(st, { ...p, args }))} />
            </div>
          </SettingsGroup>
        ))}
        {!searching && <div>
          <button className="btn" onClick={() => update((st) => upsertProfile(st, { id: uid(), name: tr("Nowy profil"), cli: 'claude', args: '', color: '#8b5cf6' }))}>{tr("+ Dodaj profil")}</button>
        </div>}
        {/* 1.2.8: the unimux MCP app tools for every Claude and Codex cell (also without a role); applies at the agent's next start. */}
        <SettingsGroup title={tr('Agenci i unimux')}>
          <SettingRow title={tr('Narzędzia unimux dla agentów')} htmlFor="settings-agent-tools" hint={tr('Agenci Claude i Codex mogą zarządzać projektami, SSH, bazami, gitem, notatkami i snippetami. Zmiana działa po restarcie agenta.')}>
            <input id="settings-agent-tools" className="setting-switch" type="checkbox" role="switch" checked={settings.agentTools} onChange={(e) => setSetting({ agentTools: e.target.checked })} />
          </SettingRow>
          <SettingRow title={tr('Pytaj przed usuwaniem, pushem i zapisem na serwerach')} htmlFor="settings-agent-tools-confirm" hint={tr('Agent czeka, aż zezwolisz na to w unimux. Zapytania zmieniające bazę danych i dodanie klucza na serwerze pytają zawsze.')}>
            <input id="settings-agent-tools-confirm" className="setting-switch" type="checkbox" role="switch" checked={settings.agentToolsConfirm} disabled={!settings.agentTools} onChange={(e) => setSetting({ agentToolsConfirm: e.target.checked })} />
          </SettingRow>
          <SqlAskFunctionsRow value={settings.agentSqlAskFunctions ?? []} disabled={!settings.agentTools} onChange={(agentSqlAskFunctions) => setSetting({ agentSqlAskFunctions })} />
        </SettingsGroup>
        {/* 1.1.4: how a coordinator delegates (shared/delegation.ts); applies at the coordinator's next start. */}
        <SettingsGroup title={tr('Zespół AI: koordynator')}>
          <SettingRow title={tr('Kiedy koordynator tworzy agentów')} htmlFor="settings-delegation-mode" hint={tr(delegation.mode === 'auto'
            ? 'Gdy zadanie jest duże i dzieli się na niezależne części, koordynator sam tworzy zespół albo zleca części istniejącym wykonawcom. Małe zadania robi sam i zawsze mówi, co zlecił. Działa od następnego uruchomienia koordynatora.'
            : 'Koordynator tworzy agentów tylko wtedy, gdy o to poprosisz. Działa od następnego uruchomienia koordynatora.')}>
            <Select id="settings-delegation-mode" className="select" value={delegation.mode}
              onChange={(e) => setSetting({ delegation: normalizeDelegation({ ...delegation, mode: e.target.value }) })}>
              <option value="auto">{tr('Sam, gdy się opłaca')}</option>
              <option value="ask">{tr('Tylko na prośbę')}</option>
            </Select>
          </SettingRow>
          <SettingRow title={tr('Najwięcej agentów naraz')} htmlFor="settings-delegation-max" hint={tr('Ilu agentów koordynator może używać jednocześnie ({min}-{max}). Więcej agentów to szybsza praca i większe zużycie limitów.', { min: MAX_AGENTS_MIN, max: MAX_AGENTS_MAX })}>
            <input id="settings-delegation-max" className="input" type="number" min={MAX_AGENTS_MIN} max={MAX_AGENTS_MAX} value={delegation.maxAgents} style={{ width: 72 }}
              onChange={(e) => setSetting({ delegation: { ...delegation, maxAgents: normalizeMaxAgents(e.target.value) } })} />
          </SettingRow>
        </SettingsGroup>
      </>;
      case 5: return <SettingsGroup><ShortcutsSettings search={searching ? query : undefined} /></SettingsGroup>;
      default: return <SshSettings />;
    }
  };

  return <div data-testid="settings-page" className="settings-page">
    <nav data-testid="settings-nav" className="settings-nav" aria-label={tr('Ustawienia')}>
      <div className="settings-nav-title"><TSettings />{tr('Ustawienia')}</div>
      <label data-testid="settings-search" className="settings-search">
        <ISearch />
        <input type="search" aria-label={tr('Szukaj w ustawieniach')} placeholder={tr('Szukaj w ustawieniach') + '…'} value={query}
          onChange={(e) => { setQuery(e.target.value); contentRef.current?.scrollTo({ top: 0 }); }}
          onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.preventDefault(); e.stopPropagation(); setQuery(''); } }} />
      </label>
      <div role="tablist" aria-label={tr('Ustawienia')} aria-orientation="vertical">
        {sections.map((label, index) => <button key={label} type="button" role="tab" data-testid={`settings-section-${SETTINGS_SECTION_IDS[label]}`}
          id={`${settingsId}-section-${index}`} aria-controls={`${settingsId}-content`} aria-selected={!searching && section === index}
          tabIndex={section === index ? 0 : -1} ref={(element) => { sectionRefs.current[index] = element; }}
          className={!searching && section === index ? 'on' : searching && !hits[index] ? 'no-hits' : ''}
          title={searching && hits[index] ? tr('Znalezione ustawienia: {count}', { count: hits[index] }) : undefined}
          onClick={() => {
            // While searching, a section with hits scrolls to its results; any other click opens the section.
            const found = searching && hits[index] ? contentRef.current?.querySelectorAll<HTMLElement>('.settings-section')[index] : undefined;
            if (found) found.scrollIntoView({ block: 'start', behavior: 'smooth' });
            else selectSection(index);
          }}
          onKeyDown={(event) => {
            const next = event.key === 'ArrowDown' ? (index + 1) % sections.length
              : event.key === 'ArrowUp' ? (index + sections.length - 1) % sections.length
                : event.key === 'Home' ? 0 : event.key === 'End' ? sections.length - 1 : undefined;
            if (next === undefined) return;
            event.preventDefault();
            selectSection(next);
            sectionRefs.current[next]?.focus();
          }}><span className="settings-nav-label">{tr(label)}</span>{searching && hits[index] > 0 && <span className="settings-nav-count" aria-hidden="true">{hits[index]}</span>}</button>)}
      </div>
    </nav>
    <div data-testid="settings-content" className="settings-content" ref={contentRef} role="tabpanel" id={`${settingsId}-content`}
      aria-labelledby={searching ? undefined : `${settingsId}-section-${section}`} aria-label={searching ? tr('Szukaj w ustawieniach') : undefined} tabIndex={0}>
      {searching
        ? <>
          {sections.map((label, index) => <section key={label} data-testid="settings-content-section" className="settings-section">
            <h2 data-testid="settings-content-title">{tr(label)}</h2>
            <div className="settings-groups">{body(index)}</div>
          </section>)}
          {noMatch && <p className="settings-no-match">{tr('Nic nie znaleziono.')}</p>}
        </>
        : <>
          <h2 data-testid="settings-content-title">{tr(sections[section])}</h2>
          <div className="settings-groups">{body(section)}</div>
        </>}
    </div>
  </div>;
}
