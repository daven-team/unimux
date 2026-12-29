// The Settings page (settings/SettingsScreen.tsx shows it over the window): the list of sections on the left, the open section beside it. Both come from the registry
// (settings/registry.ts); each section, and each page of a list inside a section, is its own lazy component.
import { Fragment, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentType, type LazyExoticComponent } from 'react';
import { changedLeftovers, LEFTOVERS } from '../../../shared/settingsLeftovers';
import { searchText, type SettingsHit } from '../../../shared/settingsSearch';
import { useFeatureFlags } from '../features';
import { useI18n } from '../i18n';
import { leaveSettings } from '../settings/openSettings';
import { opensPage, SETTINGS_PAGES, visibleSections, type SettingsPageId, type SettingsSectionId } from '../settings/registry';
import { SettingsSearch } from '../settings/SettingsSearch';
import { getS, useStore } from '../store';
import { Icon, IconButton, ItemButton, SectionLabel, Select, Skeleton } from '../ui';
import { PageHead } from '../ui/PageHead';
import { SettingsHomeContext, SettingsPageContext, SettingsSectionContext, SettingsTargetContext } from './SettingRow';

/** How long a deep link waits for its row: the section's code and the data behind the row may still load. */
const TARGET_POLL_MS = 50;
const TARGET_POLL_TRIES = 60;

/** How long the row opened from the search stays marked (`data-search-match`). */
const MATCH_MS = 1500;

/** What is open: a section, a page of a list in it, and the row a link or the search leads to. */
interface Place {
  section: SettingsSectionId;
  page: SettingsPageId | null;
  row: string | null;
}

/** The content of a section or of a page in it; its rows get the section's id for their `data-settings-row`. */
function Body({ section, target, content: Content, onPage, onHome }: { section: SettingsSectionId; target: Place; content: LazyExoticComponent<ComponentType>; onPage: (page: SettingsPageId) => void; onHome: () => void }) {
  return <SettingsSectionContext.Provider value={section}>
    <SettingsPageContext.Provider value={onPage}>
      <SettingsHomeContext.Provider value={onHome}>
        <SettingsTargetContext.Provider value={target}>
          <div className="settings-groups">
            <Suspense fallback={<Skeleton lines={4} className="settings-section-loading" />}><Content /></Suspense>
          </div>
        </SettingsTargetContext.Provider>
      </SettingsHomeContext.Provider>
    </SettingsPageContext.Provider>
  </SettingsSectionContext.Provider>;
}

/** The last request that was followed (`settingsSection.seq`): the page that is opened again later does not follow it once more. */
let followedRequest: number | undefined;

export function SettingsPage() {
  const { tr } = useI18n();
  const flags = useFeatureFlags();
  const settings = useStore((st) => st.s.settings);
  const leftovers = useStore((st) => changedLeftovers(st.s, window.mc.platform).map((row) => row.id).join());
  const sections = useMemo(() => visibleSections({ state: getS(), flags, platform: window.mc.platform }), [settings, leftovers, flags]);
  const [place, setPlace] = useState<Place>({ section: 'general', page: null, row: null });
  const [query, setQuery] = useState('');
  const settingsId = useId();
  const contentRef = useRef<HTMLDivElement>(null);
  /** The content area as state: the search renders its results into it. */
  const [content, setContent] = useState<HTMLDivElement | null>(null);
  const setContentRef = useCallback((el: HTMLDivElement | null) => { contentRef.current = el; setContent(el); }, []);
  const sectionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const back = useRef<HTMLButtonElement>(null);
  /** The pending scroll of a deep link; opening another section or a search drops it. */
  const targetTimer = useRef(0);
  const searching = searchText(query) !== '';
  const current = sections.find((s) => s.id === place.section) ?? sections[0];
  const page = place.page && SETTINGS_PAGES[place.page];
  const search = (next: string) => {
    window.clearTimeout(targetTimer.current);
    setQuery(next);
    contentRef.current?.scrollTo({ top: 0 });
  };
  const open = (next: Place) => {
    setPlace(next);
    search('');
  };
  const selectSection = (section: SettingsSectionId) => open({ section, page: null, row: null });
  /** Runs `show` with the element `find` returns, once the opened section has rendered it. */
  const whenRendered = (find: () => HTMLElement | null | undefined, show: (target: HTMLElement) => void) => {
    let tries = 0;
    const look = () => {
      const target = find();
      if (target) show(target);
      else if (++tries < TARGET_POLL_TRIES) targetTimer.current = window.setTimeout(look, TARGET_POLL_MS);
    };
    targetTimer.current = window.setTimeout(look, TARGET_POLL_MS);
  };
  const rowElement = (section: string, row: string) =>
    contentRef.current?.querySelector<HTMLElement>(`[data-settings-row="${CSS.escape(`${section}.${row}`)}"]`);
  /** Takes the mark off the row opened last. */
  const clearMatch = useRef<(() => void) | null>(null);
  useEffect(() => () => { window.clearTimeout(targetTimer.current); clearMatch.current?.(); }, []);
  /** The keys scroll the content, which shows no ring of its own until it gets the focus another way. */
  const focusContent = () => {
    const content = contentRef.current;
    if (!content) return;
    content.setAttribute('data-quiet-focus', '');
    // While the user is in another window it stays the active element, so that blur does not count.
    const loud = () => {
      if (document.activeElement === content) return;
      content.removeAttribute('data-quiet-focus');
      content.removeEventListener('blur', loud);
    };
    content.addEventListener('blur', loud);
    content.focus({ preventScroll: true });
  };
  const focusHome = useCallback(() => { if (back.current) back.current.focus(); else focusContent(); }, []);
  /** Scrolls to a row that was opened by its name, marks it for a moment and gives its control the focus. */
  const showRow = (row: HTMLElement) => {
    row.scrollIntoView({ block: 'center' });
    clearMatch.current?.();
    row.setAttribute('data-search-match', '');
    const timer = window.setTimeout(() => clearMatch.current?.(), MATCH_MS);
    clearMatch.current = () => {
      window.clearTimeout(timer);
      row.removeAttribute('data-search-match');
      clearMatch.current = null;
    };
    const id = row.querySelector<HTMLLabelElement>('label[for]')?.htmlFor;
    const control = id ? document.getElementById(id) : row.querySelector<HTMLElement>('[aria-expanded]');
    control?.focus({ preventScroll: true });
    // A click on a hit leaves no focus behind (the results are gone): the content takes it. The row is marked.
    if (document.activeElement === document.body) focusContent();
  };
  const openPage = (next: SettingsPageId) => {
    open({ section: current.id, page: next, row: null });
    whenRendered(() => back.current, (button) => button.focus({ preventScroll: true }));
  };
  /** Back to the section, with the row that opened the page under the keyboard again. */
  const closePage = () => {
    if (!page) return;
    selectSection(current.id);
    whenRendered(() => rowElement(current.id, page.row)?.querySelector('button'), (button) => button.focus());
  };
  /** The page of a section a row stands on; a control has the id of its row. */
  const rowPage = (section: SettingsSectionId, rowId: string | undefined) => sections.find((s) => s.id === section)?.rows.find((r) => r.id === rowId)?.page ?? null;
  /** Opens the section or the page a row stands on and shows the row; `section` is one of those listed. */
  const openRow = (section: SettingsSectionId, rowId: string) => {
    const row = sections.find((s) => s.id === section)?.rows.find((r) => r.id === rowId);
    if (row?.open) {
      leaveSettings();
      row.open();
      return;
    }
    if (row?.page && opensPage(row)) {
      open({ section, page: row.page, row: null });
      whenRendered(() => back.current, (button) => button.focus({ preventScroll: true }));
      return;
    }
    open({ section, page: row?.page ?? null, row: rowId });
    // A setting of an earlier version that is as it should be has no row: its section is all there is to show.
    if (!row && LEFTOVERS.some(({ id }) => id === rowId) && !leftovers.split(',').includes(rowId)) return;
    whenRendered(() => rowElement(section, rowId), (target) => {
      // The keyboard may still be in what Settings covered, say the terminal the command palette was opened from.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      showRow(target);
    });
  };

  // A link of another view opens a section here and shows its row or gives a control the focus.
  const sectionRequest = useStore((st) => st.ui.settingsSection);
  useEffect(() => {
    if (!sectionRequest || sectionRequest.seq === followedRequest) return;
    followedRequest = sectionRequest.seq;
    const { section, row, focus } = sectionRequest;
    // A section with nothing to show on this computer: the first one stands in for it.
    if (!sections.some((s) => s.id === section)) return selectSection(sections[0].id);
    if (row && !focus) openRow(section, row);
    else open({ section, page: rowPage(section, row ?? focus?.replace(/^settings-/, '')), row: null });
    if (focus) {
      const control = () => document.getElementById(focus);
      whenRendered(() => control() ?? (row ? rowElement(section, row) : null), (target) => {
        target.scrollIntoView({ block: 'center' });
        control()?.focus({ preventScroll: true });
      });
    }
    return () => window.clearTimeout(targetTimer.current);
  }, [sectionRequest?.seq]);

  const appSections = sections.filter((s) => s.group === 'app');
  const ownSections = sections.filter((s) => s.group === 'computer');
  const option = ({ id, titleKey }: (typeof sections)[number]) => <option key={id} value={id}>{tr(titleKey)}</option>;

  return <div data-testid="settings-page" className="settings-page">
    <nav data-testid="settings-nav" className="settings-nav" aria-label={tr('Ustawienia')}>
      <h1 className="settings-title">{tr('Ustawienia')}</h1>
      <SettingsSearch sections={sections} query={query} onQuery={search} resultsIn={content} onOpen={(hit: SettingsHit) => openRow(hit.sectionId as SettingsSectionId, hit.rowId)} />
      {/* A narrow page has no room for the list: one Select stands in for it (settings.css). */}
      <Select className="settings-nav-select" testId="settings-section-select" aria-label={tr('Sekcja ustawień')} value={current.id} onChange={(e) => selectSection(e.target.value as SettingsSectionId)}>
        {appSections.map(option)}
        <optgroup label={tr('Ten komputer')}>{ownSections.map(option)}</optgroup>
      </Select>
      <div role="tablist" className="settings-nav-list" aria-label={tr('Ustawienia')} aria-orientation="vertical">
        {sections.map((section, index) => <Fragment key={section.id}>
          {section === ownSections[0] && <div role="presentation" className="settings-nav-group"><SectionLabel>{tr('Ten komputer')}</SectionLabel></div>}
          <ItemButton role="tab" density="setting" iconRight={null} testId={`settings-section-${section.id}`} media={<Icon name={section.icon} size={16} />} title={tr(section.titleKey)}
            id={`${settingsId}-section-${section.id}`} aria-controls={`${settingsId}-content`} aria-selected={!searching && section === current}
            tabIndex={section === current ? 0 : -1} ref={(element) => { sectionRefs.current[index] = element; }}
            onClick={() => selectSection(section.id)}
            onKeyDown={(event) => {
              const next = event.key === 'ArrowDown' ? (index + 1) % sections.length
                : event.key === 'ArrowUp' ? (index + sections.length - 1) % sections.length
                  : event.key === 'Home' ? 0 : event.key === 'End' ? sections.length - 1 : undefined;
              if (next === undefined) return;
              event.preventDefault();
              selectSection(sections[next].id);
              sectionRefs.current[next]?.focus();
            }} />
        </Fragment>)}
      </div>
    </nav>
    <div data-testid="settings-content" className="settings-content" ref={setContentRef} role="tabpanel" id={`${settingsId}-content`}
      aria-labelledby={searching ? undefined : `${settingsId}-section-${current.id}`} aria-label={searching ? tr('Wyniki wyszukiwania') : undefined} tabIndex={0}>
      {/* While searching, SettingsSearch renders its results here. */}
      {!searching && <div className="settings-column">
        <PageHead as="h2" className="settings-head" title={tr(page ? page.titleKey : current.titleKey)} titleTestId="settings-content-title"
          before={page && <IconButton ref={back} icon="arrow-left" label={tr('Wstecz')} testId="settings-back" onClick={closePage} />} />
        <Body key={`${current.id}.${place.page ?? ''}`} section={current.id} target={place} content={page ? page.component : current.component} onPage={openPage} onHome={focusHome} />
      </div>}
    </div>
  </div>;
}
