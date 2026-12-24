// The Settings page (1.3.0): the section list and the content come from the registry (settings/registry.ts); each section is
// its own lazy component under settings/sections or components.
import { Fragment, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { MessageKey } from '../../../shared/i18n';
import { searchText, type SettingsHit } from '../../../shared/settingsSearch';
import { useFeatureFlags } from '../features';
import { useI18n } from '../i18n';
import { orderedSettingsSections, type SettingsSectionDef, type SettingsSectionId } from '../settings/registry';
import { SettingsSearch } from '../settings/SettingsSearch';
import { useStore } from '../store';
import { Icon, Skeleton } from '../ui';
import { SettingsSectionContext } from './SettingRow';

const GROUP_TITLE: Record<SettingsSectionDef['group'], MessageKey> = { app: 'Aplikacja', agents: 'Agenci', connections: 'Połączenia' };

/** How long a deep link waits for its row: the section's code and the data behind the row may still load. */
const TARGET_POLL_MS = 50;
const TARGET_POLL_TRIES = 60;

/** How long the row opened from the search stays marked (`data-search-match`). */
const MATCH_MS = 1500;

/** The content of one section; its rows get the section's id for their `data-settings-row`. */
function SectionBody({ section }: { section: SettingsSectionDef }) {
  const Content = section.component;
  return <SettingsSectionContext.Provider value={section.id}>
    <div className="settings-groups">
      <Suspense fallback={<Skeleton lines={4} className="settings-section-loading" />}><Content /></Suspense>
    </div>
  </SettingsSectionContext.Provider>;
}

/** The last request that was followed (`settingsSection.seq`): the page that is opened again later does not follow it once more. */
let followedRequest: number | undefined;

export function SettingsPage() {
  const { tr } = useI18n();
  const features = useFeatureFlags();
  const sections = useMemo(() => orderedSettingsSections().filter((s) => !s.feature || features[s.feature])
    .map((s) => ({ ...s, rows: s.rows.filter((r) => !r.feature || features[r.feature]) })), [features]);
  const [selected, setSelected] = useState<SettingsSectionId>('general');
  const [query, setQuery] = useState('');
  const settingsId = useId();
  const contentRef = useRef<HTMLDivElement>(null);
  /** The content area as state: the search renders its results into it. */
  const [content, setContent] = useState<HTMLDivElement | null>(null);
  const setContentRef = useCallback((el: HTMLDivElement | null) => { contentRef.current = el; setContent(el); }, []);
  const sectionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  /** The pending scroll of a deep link; opening another section or a search drops it. */
  const targetTimer = useRef(0);
  const searching = searchText(query) !== '';
  const current = sections.find((s) => s.id === selected) ?? sections[0];
  const search = (next: string) => {
    window.clearTimeout(targetTimer.current);
    setQuery(next);
    contentRef.current?.scrollTo({ top: 0 });
  };
  const selectSection = (id: SettingsSectionId) => {
    setSelected(id);
    search('');
  };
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
    if (id) document.getElementById(id)?.focus({ preventScroll: true });
    // A click on a hit leaves no focus behind (the results are gone): the content takes it, so the keys scroll the section.
    // The row is marked, so the content shows no ring of its own until it gets the focus another way. While the user is in
    // another window it stays the active element, so that blur does not count.
    const content = contentRef.current;
    if (document.activeElement !== document.body || !content) return;
    content.setAttribute('data-quiet-focus', '');
    const loud = () => {
      if (document.activeElement === content) return;
      content.removeAttribute('data-quiet-focus');
      content.removeEventListener('blur', loud);
    };
    content.addEventListener('blur', loud);
    content.focus({ preventScroll: true });
  };
  // 1.1.2: "Ustawienia przełączania" of the limits panel opens a section here and scrolls to its row (and focuses it).
  const sectionRequest = useStore((st) => st.ui.settingsSection);
  useEffect(() => {
    if (!sectionRequest || sectionRequest.seq === followedRequest) return;
    const { section, row, focus } = sectionRequest;
    if (!sections.some((s) => s.id === section)) return;
    followedRequest = sectionRequest.seq;
    selectSection(section);
    if (!focus && !row) return;
    if (row && !focus) {
      whenRendered(() => rowElement(section, row), (target) => {
        // The keyboard may still be in what Settings covered, say the terminal the command palette was opened from.
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        showRow(target);
      });
      return () => window.clearTimeout(targetTimer.current);
    }
    const control = () => (focus ? document.getElementById(focus) : null);
    whenRendered(() => control() ?? (row ? rowElement(section, row) : null), (target) => {
      target.scrollIntoView({ block: 'center' });
      control()?.focus({ preventScroll: true });
    });
    return () => window.clearTimeout(targetTimer.current);
  }, [sectionRequest?.seq]);

  const openHit = (hit: SettingsHit) => {
    selectSection(hit.sectionId as SettingsSectionId);
    whenRendered(() => rowElement(hit.sectionId, hit.rowId), showRow);
  };

  return <div data-testid="settings-page" className="settings-page">
    <nav data-testid="settings-nav" className="settings-nav" aria-label={tr('Ustawienia')}>
      <div className="settings-nav-title"><Icon name="settings" size={14} />{tr('Ustawienia')}</div>
      <SettingsSearch sections={sections} query={query} onQuery={search} resultsIn={content} onOpen={openHit} />
      <div role="tablist" aria-label={tr('Ustawienia')} aria-orientation="vertical">
        {sections.map((section, index) => <Fragment key={section.id}>
          {section.group !== sections[index - 1]?.group && <div role="presentation" className="settings-nav-group">{tr(GROUP_TITLE[section.group])}</div>}
          <button type="button" role="tab" data-testid={`settings-section-${section.id}`}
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
            }}><Icon name={section.icon} size={14} /><span className="settings-nav-label">{tr(section.titleKey)}</span></button>
        </Fragment>)}
      </div>
    </nav>
    <div data-testid="settings-content" className="settings-content" ref={setContentRef} role="tabpanel" id={`${settingsId}-content`}
      aria-labelledby={searching ? undefined : `${settingsId}-section-${current.id}`} aria-label={searching ? tr('Wyniki wyszukiwania') : undefined} tabIndex={0}>
      {/* While searching, SettingsSearch renders its results here. */}
      {!searching && <>
        <h2 data-testid="settings-content-title">{tr(current.titleKey)}</h2>
        <SectionBody key={current.id} section={current} />
      </>}
    </div>
  </div>;
}
