// The tab "Historia" of the right panel beside a SQL editor (1.0.6): the statements this connection ran (kept by main on this
// computer), newest first, with search and favourites. A click puts a statement at the editor's cursor, a double click (or Shift+Enter)
// puts it there and runs it. "Zapisuj historię" (in "...") turns recording off for every connection.
import { useEffect, useMemo, useRef, useState } from 'react';
import { hasFailedInHistory, searchHistory, type DbHistoryItem } from '../../../../shared/dbHistory';
import { historyChanged, onHistoryChanged } from '../../db/tabs';
import { countOf } from '../../../../shared/dbCounts';
import { useI18n } from '../../i18n';
import { RightHead } from '../../shell/RightHead';
import { askChoice, toast } from '../../store';
import { IconButton, SearchField } from '../../ui';
import { useCodeHighlight } from '../../useCodeHighlight';



/** Entries the list shows at most (the search reaches every one). */
const SHOWN = 300;

export function SqlHistoryPanel({ connectionId, onInsert, onRun }: { connectionId: string; onInsert(sql: string): void; onRun(sql: string): void }) {
  const { tr, language } = useI18n();
  const [entries, setEntries] = useState<DbHistoryItem[] | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [query, setQuery] = useState('');
  const [starred, setStarred] = useState(false);
  /**
   * Entries added while the pointer is over the list (a double click ran one): shown when it leaves, so the entry under the
   * pointer (and its tooltip) stays where it was instead of the list moving down by one.
   */
  const [held, setHeld] = useState<ReadonlySet<string>>(() => new Set());
  const hovered = useRef(false);
  const shownIds = useRef<ReadonlySet<string> | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      void window.mc.db.history.list(connectionId).then((r) => {
        if (!alive) return;
        const before = shownIds.current;
        if (hovered.current && before) {
          const added = r.entries.filter((e) => !before.has(e.id)).map((e) => e.id);
          if (added.length) setHeld((h) => new Set([...h, ...added]));
        }
        setEntries(r.entries);
        setEnabled(r.enabled);
      }).catch(() => undefined);
    };
    load();
    const off = onHistoryChanged((id) => { if (id === connectionId) load(); });
    return () => { alive = false; off(); };
  }, [connectionId]);
  const visible = useMemo(() => (entries && held.size ? entries.filter((e) => !held.has(e.id)) : entries), [entries, held]);
  useEffect(() => { shownIds.current = visible ? new Set(visible.map((e) => e.id)) : null; }, [visible]);
  const found = useMemo(() => searchHistory(visible ?? [], query, { starred }), [visible, query, starred]);
  const highlight = useCodeHighlight()?.highlightHtml;
  const time = useMemo(() => {
    const at = new Intl.DateTimeFormat(language, { timeStyle: 'short' });
    const on = new Intl.DateTimeFormat(language, { dateStyle: 'medium' });
    const near = new Intl.RelativeTimeFormat(language, { numeric: 'auto' });
    const dayOf = (moment: number) => new Date(moment).setHours(0, 0, 0, 0);
    return (moment: number): string => {
      const now = Date.now();
      if (now - moment < 60_000) return tr('przed chwilą');
      const days = Math.round((dayOf(now) - dayOf(moment)) / 86_400_000);
      return days <= 0 ? at.format(moment) : days === 1 ? near.format(-1, 'day') : on.format(moment);
    };
  }, [language, tr]);

  const star = async (e: DbHistoryItem) => {
    const r = await window.mc.db.history.star(connectionId, e.id, !e.star);
    if (!r.ok) { toast(tr('Nie udało się zapisać zmian'), 'error'); return; }
    historyChanged(connectionId);
  };
  const clear = async () => {
    const stars = (entries ?? []).filter((e) => e.star).length;
    const choice = await askChoice(tr('Wyczyścić historię zapytań?'), stars ? tr('Ulubione ({count}) zostaną zachowane.', { count: stars }) : tr('Historia tego połączenia zostanie usunięta z tego komputera.'), [
      { label: tr('Wyczyść historię'), value: 'clear', danger: true },
    ]);
    if (choice !== 'clear') return;
    const r = await window.mc.db.history.clear(connectionId);
    if (!r.ok) toast(tr('Nie udało się zapisać zmian'), 'error');
    historyChanged(connectionId);
  };
  const toggleEnabled = async (on: boolean) => {
    const r = await window.mc.db.history.setEnabled(on);
    if (r.ok) setEnabled(on); else toast(tr('Nie udało się zapisać zmian'), 'error');
  };

  return (
    <div className="db-history" data-testid="db-field-history">
      <RightHead more={[
        { id: 'history-starred', label: tr('Tylko ulubione'), checked: starred, onSelect: () => setStarred((v) => !v) },
        { id: 'history-enabled', label: tr('Zapisuj historię'), checked: enabled, onSelect: () => void toggleEnabled(!enabled) },
        { id: 'history-clear', label: tr('Wyczyść'), disabled: !entries?.some((e) => !e.star), onSelect: () => void clear() },
      ]} />
      <SearchField className="db-history-search" data-testid="db-field-history-search" placeholder={tr('Szukaj')} aria-label={tr('Szukaj')} value={query} onChange={setQuery} />
      <div className="db-history-list" role="list" aria-label={tr('Historia zapytań')}
        onMouseEnter={() => { hovered.current = true; }} onMouseLeave={() => { hovered.current = false; setHeld((h) => (h.size ? new Set() : h)); }}>
        {entries !== null && !found.length && <p className="db-status">{query || starred ? tr('Nic nie pasuje') : enabled ? tr('Historia zapytań jest pusta') : tr('Historia zapytań jest wyłączona')}</p>}
        {found.slice(0, SHOWN).map((e) => {
          const sql = e.sql.replace(/\s+/g, ' ').slice(0, 400);
          return (
            <div key={e.id} data-testid="db-history-item" data-state={hasFailedInHistory(e) ? 'error' : undefined} className="ui-row db-history-item" role="listitem" tabIndex={0} data-history-id={e.id}
              title={`${e.sql}${e.error ? `\n\n${e.error}` : ''}`}
              onClick={(ev) => { if (ev.detail <= 1) onInsert(e.sql); }} onDoubleClick={(ev) => { ev.preventDefault(); onRun(e.sql); }}
              onKeyDown={(ev) => { if (ev.key === 'Enter' && ev.target === ev.currentTarget) { ev.preventDefault(); if (ev.shiftKey) onRun(e.sql); else onInsert(e.sql); } }}>
              {highlight
                ? <div data-testid="db-history-sql" className="db-history-sql code-hl" dangerouslySetInnerHTML={{ __html: highlight(sql, 'sql') }} />
                : <div data-testid="db-history-sql" className="db-history-sql">{sql}</div>}
              <div className={`db-history-meta ${hasFailedInHistory(e) ? 'is-error' : ''}`}>
                {[time(e.at), e.ok ? e.rows !== null && countOf({ tr, language }, 'rows', e.rows) : e.error ?? tr('błąd'), `${e.timeMs} ms`].filter(Boolean).join(' · ')}
              </div>
              <IconButton testId="db-history-star" className={`db-history-star ${e.star ? 'is-on' : ''}`} icon="star" size="sm" label={e.star ? tr('Usuń z ulubionych') : tr('Dodaj do ulubionych')} pressed={!!e.star}
                onClick={(ev) => { ev.stopPropagation(); void star(e); }} onDoubleClick={(ev) => ev.stopPropagation()} />
            </div>
          );
        })}
        {found.length > SHOWN && <p className="db-status">{tr('…i jeszcze {count}', { count: found.length - SHOWN })}</p>}
      </div>
    </div>
  );
}
