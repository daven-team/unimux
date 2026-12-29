// The search of Settings (1.3.0): the field at the top of the section list and the results it puts in the content area. It
// ranks the rows of the registry (shared/settingsSearch.ts), so no section has to be rendered to be found.
import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { rankSettingsRows, searchText, type SettingsHit } from '../../../shared/settingsSearch';
import { polishPlural } from '../../../shared/teamPanel';
import { useI18n } from '../i18n';
import { EmptyState, Item, PanelList, SearchField, SectionLabel } from '../ui';
import { PageHead } from '../ui/PageHead';
import { searchableRows, type SettingsRowDef, type SettingsSectionDef } from './registry';

export interface SettingsSearchProps {
  /** The sections to search, in nav order, with only the rows that can be shown. */
  sections: readonly SettingsSectionDef[];
  query: string;
  onQuery: (query: string) => void;
  /** The element the results are rendered into while there is a query (the content area of the page). */
  resultsIn: HTMLElement | null;
  onOpen: (hit: SettingsHit) => void;
}

interface Group { section: SettingsSectionDef; hits: Array<{ hit: SettingsHit; row: SettingsRowDef; index: number }> }

/** The hits under their sections: the section of the best hit first; `index` is the place in the list as shown. */
function groupHits(hits: readonly SettingsHit[], sections: readonly SettingsSectionDef[]): Group[] {
  const groups = new Map<string, Group>();
  for (const hit of hits) {
    const section = sections.find((s) => s.id === hit.sectionId);
    const row = section?.rows.find((r) => r.id === hit.rowId);
    if (!section || !row) continue;
    const group = groups.get(section.id) ?? { section, hits: [] };
    group.hits.push({ hit, row, index: 0 });
    groups.set(section.id, group);
  }
  let index = 0;
  for (const group of groups.values()) for (const entry of group.hits) entry.index = index++;
  return [...groups.values()];
}

const COUNT = { one: '{count} ustawienie', few: '{count} ustawienia', many: '{count} ustawień' } as const;

export function SettingsSearch({ sections, query, onQuery, resultsIn, onOpen }: SettingsSearchProps) {
  const { tr } = useI18n();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const searching = searchText(query) !== '';
  const groups = useMemo(
    () => groupHits(rankSettingsRows(searchableRows(sections), query, tr), sections),
    [sections, query, tr],
  );
  const shown = groups.flatMap((group) => group.hits);
  // The selection belongs to the query it was made for: another query starts at its first hit again.
  const [picked, setPicked] = useState({ query: '', index: 0 });
  const selected = picked.query === query ? Math.min(picked.index, shown.length - 1) : 0;
  const optionId = (index: number) => `${id}-hit-${index}`;

  const onFieldKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!shown.length || e.nativeEvent.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      onOpen(shown[selected].hit);
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const index = Math.max(0, Math.min(shown.length - 1, selected + (e.key === 'ArrowDown' ? 1 : -1)));
    setPicked({ query, index });
    document.getElementById(optionId(index))?.scrollIntoView({ block: 'nearest' });
  };

  /** What two hits of one name belong to. */
  const aboutRow = ({ descriptionKey, keywords }: SettingsRowDef) => { const key = descriptionKey ?? keywords?.[0]; return key && tr(key); };

  const results = <div className="settings-column">
    <PageHead as="h2" className="settings-head" title={tr('Wyniki wyszukiwania')} titleTestId="settings-content-title">
      <span role="status" className="sr-only">{tr(COUNT[polishPlural(shown.length)], { count: shown.length })}</span>
    </PageHead>
    {shown.length === 0
      ? <EmptyState icon="search" title={tr('Nic nie znaleziono.')} />
      : <PanelList id={`${id}-results`} role="listbox" ariaLabel={tr('Wyniki wyszukiwania')} className="settings-results"
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopPropagation();
            onQuery('');
            input.current?.focus();
          }}>
        {groups.map(({ section, hits }) => <div key={section.id} role="group" aria-labelledby={`${id}-${section.id}`} className="settings-results-group">
          <SectionLabel id={`${id}-${section.id}`} className="settings-results-title">{tr(section.titleKey)}</SectionLabel>
          {hits.map(({ hit, row, index }) => <Item key={row.id} id={optionId(index)} testId={`settings-hit-${section.id}.${row.id}`} density="setting"
            title={tr(row.titleKey)} description={shown.some((other) => other.row !== row && other.row.titleKey === row.titleKey) ? aboutRow(row) : undefined}
            selected={index === selected} onFocus={() => setPicked({ query, index })} onClick={() => onOpen(hit)} />)}
        </div>)}
      </PanelList>}
  </div>;

  return <>
    <SearchField ref={input} testId="settings-search" className="settings-search" value={query} onChange={onQuery} onKeyDown={onFieldKey}
      aria-label={tr('Szukaj w ustawieniach')} placeholder={tr('Szukaj')}
      aria-controls={searching && shown.length ? `${id}-results` : undefined}
      aria-activedescendant={searching && shown.length ? optionId(selected) : undefined} />
    {searching && resultsIn ? createPortal(results, resultsIn) : null}
  </>;
}
