// The Settings page (1.3.0): the section list and the content come from the registry (settings/registry.ts); each section is
// its own lazy component under settings/sections or components.
import { Fragment, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MessageKey } from '../../../shared/i18n';
import { searchText, settingsSearchMatches } from '../../../shared/settingsSearch';
import { useFeatureFlags } from '../features';
import { useI18n } from '../i18n';
import { orderedSettingsSections, type SettingsSectionDef, type SettingsSectionId } from '../settings/registry';
import '../settings/settings.css';
import { useStore } from '../store';
import { Icon, Skeleton } from '../ui';
import { ISearch, TSettings } from './icons';
import { SettingsQueryContext, SettingsSectionContext } from './SettingRow';

const GROUP_TITLE: Record<SettingsSectionDef['group'], MessageKey> = { app: 'Aplikacja', agents: 'Agenci', connections: 'Połączenia' };

/** How long a deep link waits for its row: the section's code and the data behind the row may still load. */
const TARGET_POLL_MS = 50;
const TARGET_POLL_TRIES = 60;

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

/** The content of one section; its rows get the section's id for their `data-settings-row`. */
function SectionBody({ section }: { section: SettingsSectionDef }) {
  const Content = section.component;
  return <SettingsSectionContext.Provider value={section.id}>
    <div className="settings-groups">
      <Suspense fallback={<Skeleton lines={4} className="settings-section-loading" />}><Content /></Suspense>
    </div>
  </SettingsSectionContext.Provider>;
}

export function SettingsPage() {
  const { tr } = useI18n();
  const features = useFeatureFlags();
  const sections = useMemo(() => orderedSettingsSections().filter((s) => !s.feature || features[s.feature]), [features]);
  const [selected, setSelected] = useState<SettingsSectionId>('general');
  const [query, setQuery] = useState('');
  // While searching: how many rows each section keeps (the navigation's badges); empty when not searching.
  const [hits, setHits] = useState<number[]>([]);
  const noMatch = hits.length > 0 && hits.every((n) => n === 0);
  const settingsId = useId();
  const contentRef = useRef<HTMLDivElement>(null);
  const sectionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  /** The pending scroll of a deep link; opening another section or a search drops it. */
  const targetTimer = useRef(0);
  const searching = searchText(query) !== '';
  const current = sections.find((s) => s.id === selected) ?? sections[0];
  const selectSection = (id: SettingsSectionId) => {
    window.clearTimeout(targetTimer.current);
    setSelected(id);
    setQuery('');
    contentRef.current?.scrollTo({ top: 0 });
  };
  // 1.1.2: "Ustawienia przełączania" of the limits panel opens a section here and scrolls to its row (and focuses it).
  const sectionRequest = useStore((st) => st.ui.settingsSection);
  useEffect(() => {
    if (!sectionRequest) return;
    const { section, row, focus } = sectionRequest;
    if (!sections.some((s) => s.id === section)) return;
    selectSection(section);
    if (!focus && !row) return;
    let tries = 0;
    const reveal = () => {
      const control = focus ? document.getElementById(focus) : null;
      const target = control ?? (row ? contentRef.current?.querySelector<HTMLElement>(`[data-settings-row="${CSS.escape(`${section}.${row}`)}"]`) : null);
      if (!target) {
        if (++tries < TARGET_POLL_TRIES) targetTimer.current = window.setTimeout(reveal, TARGET_POLL_MS);
        return;
      }
      target.scrollIntoView({ block: 'center' });
      control?.focus({ preventScroll: true });
    };
    targetTimer.current = window.setTimeout(reveal, TARGET_POLL_MS);
    return () => window.clearTimeout(targetTimer.current);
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

  return <SettingsQueryContext.Provider value={searching ? query : ''}><div data-testid="settings-page" className="settings-page">
    <nav data-testid="settings-nav" className="settings-nav" aria-label={tr('Ustawienia')}>
      <div className="settings-nav-title"><TSettings />{tr('Ustawienia')}</div>
      <label data-testid="settings-search" className="settings-search">
        <ISearch />
        <input type="search" aria-label={tr('Szukaj w ustawieniach')} placeholder={tr('Szukaj w ustawieniach') + '…'} value={query}
          onChange={(e) => { window.clearTimeout(targetTimer.current); setQuery(e.target.value); contentRef.current?.scrollTo({ top: 0 }); }}
          onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.preventDefault(); e.stopPropagation(); setQuery(''); } }} />
      </label>
      <div role="tablist" aria-label={tr('Ustawienia')} aria-orientation="vertical">
        {sections.map((section, index) => <Fragment key={section.id}>
          {section.group !== sections[index - 1]?.group && <div role="presentation" className="settings-nav-group">{tr(GROUP_TITLE[section.group])}</div>}
          <button type="button" role="tab" data-testid={`settings-section-${section.id}`}
            id={`${settingsId}-section-${section.id}`} aria-controls={`${settingsId}-content`} aria-selected={!searching && section === current}
            tabIndex={section === current ? 0 : -1} ref={(element) => { sectionRefs.current[index] = element; }}
            className={!searching && section === current ? 'on' : searching && !hits[index] ? 'no-hits' : ''}
            title={searching && hits[index] ? tr('Znalezione ustawienia: {count}', { count: hits[index] }) : undefined}
            onClick={() => {
              // While searching, a section with hits scrolls to its results; any other click opens the section.
              const found = searching && hits[index] ? contentRef.current?.querySelectorAll<HTMLElement>('.settings-section')[index] : undefined;
              if (found) found.scrollIntoView({ block: 'start', behavior: 'smooth' });
              else selectSection(section.id);
            }}
            onKeyDown={(event) => {
              const next = event.key === 'ArrowDown' ? (index + 1) % sections.length
                : event.key === 'ArrowUp' ? (index + sections.length - 1) % sections.length
                  : event.key === 'Home' ? 0 : event.key === 'End' ? sections.length - 1 : undefined;
              if (next === undefined) return;
              event.preventDefault();
              selectSection(sections[next].id);
              sectionRefs.current[next]?.focus();
            }}><Icon name={section.icon} size={14} /><span className="settings-nav-label">{tr(section.titleKey)}</span>{searching && hits[index] > 0 && <span className="settings-nav-count" aria-hidden="true">{hits[index]}</span>}</button>
        </Fragment>)}
      </div>
    </nav>
    <div data-testid="settings-content" className="settings-content" ref={contentRef} role="tabpanel" id={`${settingsId}-content`}
      aria-labelledby={searching ? undefined : `${settingsId}-section-${current.id}`} aria-label={searching ? tr('Szukaj w ustawieniach') : undefined} tabIndex={0}>
      {searching
        ? <>
          {sections.map((section) => <section key={section.id} data-testid="settings-content-section" className="settings-section">
            <h2 data-testid="settings-content-title">{tr(section.titleKey)}</h2>
            <SectionBody section={section} />
          </section>)}
          {noMatch && <p className="settings-no-match">{tr('Nic nie znaleziono.')}</p>}
        </>
        : <>
          <h2 data-testid="settings-content-title">{tr(current.titleKey)}</h2>
          <SectionBody key={current.id} section={current} />
        </>}
    </div>
  </div></SettingsQueryContext.Provider>;
}
