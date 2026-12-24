// The Library column (1.3.0): notes and prompts in one list at the right of the terminals, behind the `library` switch until
// LB-2.5. The header (help, new item), the search field (#tag, typ:prompt, words), the chips (kind, pinned, this project), the
// order, the tag chips and the cards; the item open in the column shows its editor in place of the list. A prompt card sends
// itself to the active cell, in Agent mode to the chat (Shift: every cell), a note card opens; a card dragged onto a cell pastes it, a card dragged within
// the list moves it among the items of its own kind (only in the user's own order); .md and .txt files dropped on the panel
// become notes.
import { Fragment, useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent } from 'react';
import {
  findLibraryItem, libraryItems, libraryTagCounts, moveLibraryItem, parseLibraryQuery, toggleLibraryPin, visibleLibrary,
  type LibraryFields, type LibraryFilter, type LibraryItem, type LibraryKind,
} from '../../../shared/library';
import type { NoteSort } from '../../../shared/noteTools';
import { PANEL_LIMITS } from '../../../shared/panels';
import type { DropEdge } from '../../../shared/state';
import { useI18n } from '../i18n';
import { shortcutText, useShortcutText } from '../shortcuts';
import { useFeature } from '../features';
import { getAppMode, useAppMode } from '../shell/appModeActions';
import { openGallery } from '../starterGallery/openGallery';
import { getS, update, useStore } from '../store';
import { captureSelectionToNote, createNote, importNoteFiles, pickNoteFiles } from '../notesUi';
import { SNIPPET_MIME } from '../components/CellView';
import { HelpPopover } from '../components/HelpPopover';
import { dropEdge, scrollDragList } from '../components/listDrag';
import type { PanelResizeProps } from '../components/PanelResizeHandle';
import { Button } from '../ui/Button';
import { Chip } from '../ui/Chip';
import { openMenu, openMenuAt } from '../ui/ContextMenu';
import { EmptyState } from '../ui/EmptyState';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { PanelHeader, PanelList, PanelToolbar } from '../ui/Panel';
import { SearchField } from '../ui/SearchField';
import { SegmentedControl } from '../ui/SegmentedControl';
import type { MenuItem } from '../ui/types';
import { cx } from '../ui/cx';
import { LibraryCard, promptHint } from './LibraryCard';
import { LibraryEditor } from './LibraryEditor';
import { libraryMenuItems } from './libraryMenu';
import { sendLibraryItem, sendLibraryItemToChat } from './librarySend';
import {
  closeLibraryItem, createPrompt, openLibraryItem, setLibraryFilter, setLibraryQuery, setLibrarySort, showLibrary, useLibraryUi,
} from './libraryUi';
import './library.css';

/** A card dragged within the list carries its id under this type (a cell takes the SNIPPET_MIME text instead). */
const LIBRARY_MIME = 'application/x-mc-library-item';
/** The list draws at most this many cards (a search or a chip narrows it). */
export const LIBRARY_SHOWN_MAX = 500;
/** Tag chips above the list. */
const TAGS_SHOWN = 14;
/** The relative times of the cards follow the clock at this pace. */
const CLOCK_MS = 60_000;

const hasFiles = (e: DragEvent): boolean => e.dataTransfer.types.includes('Files');
const onCard = (e: DragEvent): boolean => e.target instanceof Element && !!e.target.closest('.lib-card');
const itemKey = (f: Pick<LibraryFields, 'kind' | 'id'>): string => `${f.kind}:${f.id}`;

/** The search text with `#tag` added, or removed when it is there already. */
export function toggleQueryTag(query: string, tag: string): string {
  const words = query.trim().split(/\s+/).filter(Boolean);
  const word = `#${tag}`.toLowerCase();
  const has = words.some((w) => w.toLowerCase() === word);
  return has ? words.filter((w) => w.toLowerCase() !== word).join(' ') : `${[...words, `#${tag}`].join(' ')} `;
}

/** What a cell pastes from a dragged card: a prompt as itself, a note's text without Enter. */
export function dragPayload(item: LibraryItem): { id: string; name: string; text: string; autoSend: boolean } {
  return item.kind === 'note'
    ? { id: item.note.id, name: item.note.name, text: item.note.text, autoSend: false }
    : { id: item.snippet.id, name: item.snippet.name, text: item.snippet.text, autoSend: item.snippet.autoSend === true };
}

interface DragState { id: string; kind: LibraryKind }
interface OverState { key: string | null; edge: DropEdge }

interface CardHandlers {
  onActivate(e: { shift: boolean }): void;
  onEdit(): void;
  onTogglePin(): void;
  onTag(tag: string): void;
  onMenu(e: MouseEvent): void;
  drag: {
    draggable: boolean;
    onDragStart(e: DragEvent<HTMLDivElement>): void;
    onDragEnd(): void;
    onDragOver(e: DragEvent<HTMLDivElement>): void;
    onDrop(e: DragEvent<HTMLDivElement>): void;
  };
}

/** `onHide`: how the place that shows the panel hides it (the column closes itself). */
export function LibraryPanel({ resize, onHide }: { resize?: PanelResizeProps; onHide?: () => void }) {
  const { tr, language } = useI18n();
  useShortcutText();
  const notes = useStore((st) => st.s.notes);
  const snippets = useStore((st) => st.s.snippets);
  const projectId = useStore((st) => st.s.activeProjectId);
  const { openId, rename, fresh, cursor, seq, query, filter: chosenFilter, sort } = useLibraryUi();
  // "Ten projekt" exists only with an active project; without one the list shows everything.
  const filter: LibraryFilter = chosenFilter === 'project' && !projectId ? 'all' : chosenFilter;
  const [drag, setDrag] = useState<DragState | null>(null);
  const [over, setOver] = useState<OverState | null>(null);
  const [fileDrop, setFileDrop] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(timer);
  }, []);

  const items = useMemo(() => libraryItems({ notes, snippets }), [notes, snippets]);
  /** The card's item by its fields (the fields object is cached per stored item, see libraryFields). */
  const itemOf = useMemo(() => {
    const map = new Map<string, LibraryItem>();
    for (const item of items) {
      const id = item.kind === 'note' ? item.note.id : item.snippet.id;
      const key = itemKey({ kind: item.kind, id });
      if (!map.has(key)) map.set(key, item);
    }
    return map;
  }, [items]);
  const parsed = useMemo(() => parseLibraryQuery(query), [query]);
  // Everything this project sees (for the empty state and the tag chips), then the list as the search and the chip narrow it.
  const scoped = useMemo(
    () => visibleLibrary(items, { query: '', filter: 'all', sort: 'manual', projectId, locale: language, max: Number.POSITIVE_INFINITY }),
    [items, projectId, language],
  );
  const matching = useMemo(
    () => visibleLibrary(items, { query, filter, sort, projectId, locale: language, max: Number.POSITIVE_INFINITY }),
    [items, query, filter, sort, projectId, language],
  );
  const shown = useMemo(() => matching.slice(0, LIBRARY_SHOWN_MAX), [matching]);
  const tags = useMemo(() => libraryTagCounts(scoped).slice(0, TAGS_SHOWN), [scoped]);
  const canReorder = sort === 'manual';
  // The open item, while it is still there and belongs to this project (another project's item or a deleted one closes it).
  const opened = useMemo(() => {
    if (!openId) return null;
    const item = findLibraryItem({ notes, snippets }, openId);
    if (!item) return null;
    const scope = item.kind === 'note' ? item.note.projectId : item.snippet.projectId;
    return scope && scope !== projectId ? null : item;
  }, [openId, notes, snippets, projectId]);

  // The cards keep the same handlers for the life of the panel (memoized cards re-render only when their own props change);
  // the handlers read the current list, order and drag through this ref.
  const latest = useRef({ shown, canReorder, drag, over, query });
  latest.current = { shown, canReorder, drag, over, query };
  const handlers = useRef(new Map<string, CardHandlers>());
  // Handlers of items that are gone go with them.
  useEffect(() => {
    for (const key of handlers.current.keys()) if (!itemOf.has(key)) handlers.current.delete(key);
  }, [itemOf]);

  const endDrag = () => { setDrag(null); setOver(null); };
  const toggleTag = (tag: string) => {
    setLibraryQuery(toggleQueryTag(latest.current.query, tag));
    search.current?.focus();
  };
  /** May the card being dragged land next to this one? Only in the user's own order and only among items of its kind. */
  const reorderTarget = (e: DragEvent, kind: LibraryKind | null): boolean => {
    const { drag: d, canReorder: can } = latest.current;
    return !!d && can && e.dataTransfer.types.includes(LIBRARY_MIME) && (kind === null || kind === d.kind);
  };

  const handlersFor = (f: LibraryFields): CardHandlers => {
    const key = itemKey(f);
    const cached = handlers.current.get(key);
    if (cached) return cached;
    const { id, kind } = f;
    const current = (): LibraryItem | null => {
      const item = findLibraryItem(getS(), id);
      return item && item.kind === kind ? item : null;
    };
    const neighbour = (step: -1 | 1): LibraryFields | null => {
      const list = latest.current.shown;
      const at = list.findIndex((x) => x.id === id && x.kind === kind);
      const next = at < 0 ? undefined : list[at + step];
      return next && next.kind === kind ? next : null;
    };
    const made: CardHandlers = {
      onActivate: ({ shift }) => {
        const item = current();
        if (!item) return;
        if (item.kind !== 'prompt') openLibraryItem(id);
        else if (getAppMode() === 'agent' && !shift) void sendLibraryItemToChat(item);
        else sendLibraryItem(item, shift ? 'all' : 'focused');
      },
      onEdit: () => openLibraryItem(id),
      onTogglePin: () => update((s) => toggleLibraryPin(s, id)),
      onTag: (tag) => toggleTag(tag),
      onMenu: (e) => {
        e.preventDefault();
        e.stopPropagation();
        const item = current();
        if (!item) return;
        const up = latest.current.canReorder ? neighbour(-1) : null;
        const down = latest.current.canReorder ? neighbour(1) : null;
        openMenu(e.clientX, e.clientY, libraryMenuItems(item, {
          place: 'card',
          onOpen: () => openLibraryItem(id),
          onRename: () => openLibraryItem(id, { rename: true }),
          onMoveUp: up ? () => update((s) => moveLibraryItem(s, id, up.id, 'before')) : undefined,
          onMoveDown: down ? () => update((s) => moveLibraryItem(s, id, down.id, 'after')) : undefined,
        }));
      },
      drag: {
        draggable: true,
        onDragStart: (e) => {
          const item = current();
          if (!item) { e.preventDefault(); return; }
          e.dataTransfer.setData(LIBRARY_MIME, id);
          // A cell takes a dragged card like a snippet: a prompt as it is, a note's text without Enter.
          e.dataTransfer.setData(SNIPPET_MIME, JSON.stringify(dragPayload(item)));
          e.dataTransfer.effectAllowed = 'copyMove';
          setDrag({ id, kind });
        },
        onDragEnd: endDrag,
        onDragOver: (e) => {
          if (!reorderTarget(e, kind)) {
            // Another kind or another order: no drop here and no line drawn.
            if (latest.current.over) setOver(null);
            return;
          }
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          const edge = dropEdge(e.currentTarget, e.clientY);
          const was = latest.current.over;
          if (was?.key !== key || was.edge !== edge) setOver({ key, edge });
        },
        onDrop: (e) => {
          const d = latest.current.drag;
          if (!d || !reorderTarget(e, kind)) return;
          e.preventDefault();
          e.stopPropagation();
          const edge = dropEdge(e.currentTarget, e.clientY);
          update((s) => moveLibraryItem(s, d.id, id, edge));
          endDrag();
        },
      },
    };
    handlers.current.set(key, made);
    return made;
  };

  const hasGallery = useFeature('agentMode');
  const mode = useAppMode();
  const hide = onHide ?? (() => showLibrary(null));
  const newItems = (): MenuItem[] => [
    { id: 'note', label: tr('Nowa notatka'), icon: 'note-blank', onSelect: () => createNote() },
    { id: 'daily', label: tr('Notatka dzienna'), icon: 'calendar', onSelect: () => createNote('daily') },
    { id: 'meeting', label: tr('Spotkanie'), icon: 'people', onSelect: () => createNote('meeting') },
    { id: 'checklist', label: tr('Lista zadań'), icon: 'checklist', onSelect: () => createNote('checklist') },
    { id: 'prompt', label: tr('Nowy prompt'), icon: 'snippet', onSelect: () => { createPrompt(); } },
    ...(hasGallery ? [{ id: 'gallery', label: tr('Prompty z galerii'), icon: 'layout' as const, testId: 'library-new-gallery', onSelect: () => openGallery('prompts') }] : []),
    ...(projectId ? [
      { separator: true } as const,
      { id: 'note-project', label: tr('Nowa notatka tylko w tym projekcie'), icon: 'note' as const, onSelect: () => createNote(null, projectId) },
      { id: 'prompt-project', label: tr('Nowy prompt tylko w tym projekcie'), icon: 'snippet' as const, onSelect: () => { createPrompt(projectId); } },
    ] : []),
    { separator: true },
    { id: 'capture', label: tr('Z zaznaczonego tekstu'), icon: 'capture', shortcut: shortcutText('notes.capture') || undefined, onSelect: captureSelectionToNote },
    { id: 'import', label: tr('Importuj pliki .md…'), icon: 'import', onSelect: pickNoteFiles },
  ];
  const sortItems = (): MenuItem[] => [
    { header: tr('Kolejność') },
    ...([['manual', tr('Własna (przeciągnij)')], ['recent', tr('Ostatnio zmienione')], ['name', tr('Nazwa')]] as const)
      .map(([id, label]): MenuItem => ({ id: `sort-${id}`, label, checked: sort === id, testId: `library-sort-${id}`, onSelect: () => setLibrarySort(id as NoteSort) })),
  ];
  const backgroundMenu = (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, input, textarea, .lib-card, .note-editor')) return;
    e.preventDefault();
    openMenu(e.clientX, e.clientY, [
      ...newItems(),
      { separator: true },
      ...sortItems(),
      { separator: true },
      ...(resize ? [{ id: 'width', label: tr('Przywróć szerokość panelu'), icon: 'width' as const, onSelect: () => resize.onFinish(PANEL_LIMITS.snippets.default) }] : []),
      { id: 'hide', label: tr('Ukryj bibliotekę'), icon: 'eye-off', shortcut: (!onHide && shortcutText('library.toggle')) || undefined, onSelect: hide },
    ]);
  };
  // Markdown and text files dropped anywhere on the panel become notes.
  const fileDropProps = {
    onDragOver: (e: DragEvent) => { if (!hasFiles(e) || drag) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; if (!fileDrop) setFileDrop(true); },
    onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFileDrop(false); },
    onDrop: (e: DragEvent) => {
      if (!hasFiles(e) || drag) return;
      e.preventDefault();
      setFileDrop(false);
      void importNoteFiles(Array.from(e.dataTransfer.files));
    },
  };
  const filterOptions = [
    { value: 'all' as const, label: tr('Wszystko'), testId: 'library-filter-all' },
    { value: 'notes' as const, label: tr('Notatki'), testId: 'library-filter-notes' },
    { value: 'prompts' as const, label: tr('Prompty'), testId: 'library-filter-prompts' },
    { value: 'pinned' as const, label: tr('Przypięte'), testId: 'library-filter-pinned' },
    ...(projectId ? [{ value: 'project' as const, label: tr('Ten projekt'), testId: 'library-filter-project' }] : []),
  ];
  const pinnedCount = shown.filter((f) => f.pinned).length;
  const clearFilters = () => { setLibraryQuery(''); setLibraryFilter('all'); search.current?.focus(); };

  const help = (
    <HelpPopover
      label={tr('Pomoc: {panel}', { panel: tr('Biblioteka') })}
      intro={tr('Notatki i prompty, zawsze pod ręką, obok terminali.')}
      rows={[
        [tr('Prompt'), tr(promptHint(mode))],
        [tr('Notatka'), tr('Klik: otwórz · przeciągnij na komórkę, aby wkleić')],
        [tr('Prawy klik'), tr('otwórz w karcie, wklej do komórki, przypnij i więcej')],
        [tr('Przeciągnij'), tr('zmień kolejność albo wklej do komórki')],
        ['#tag', tr('słowo z # w treści to tag; kliknij go, aby filtrować')],
        ...(shortcutText('notes.capture') ? [[shortcutText('notes.capture'), tr('notatka z zaznaczonego tekstu')] as const] : []),
        ['.md', tr('upuść pliki .md lub .txt na panel, aby dodać je jako notatki')],
      ]}
    />
  );

  let body;
  if (opened) {
    const id = opened.kind === 'note' ? opened.note.id : opened.snippet.id;
    body = <LibraryEditor key={id} item={opened} variant="panel" rename={rename} fresh={fresh} cursor={cursor} focusSeq={seq} onBack={closeLibraryItem} />;
  } else if (!scoped.length) {
    body = (
      <EmptyState testId="library-empty" className="lib-empty" icon="library" title={tr('Biblioteka jest pusta')}
        description={tr('Notatki i prompty, zawsze pod ręką, obok terminali.')}
        actions={<>
          <Button testId="library-empty-note" size="sm" icon="note-blank" onClick={() => createNote()}>{tr('Nowa notatka')}</Button>
          <Button testId="library-empty-prompt" size="sm" icon="snippet" onClick={() => { createPrompt(); }}>{tr('Nowy prompt')}</Button>
          {hasGallery && <Button testId="library-empty-gallery" size="sm" icon="layout" onClick={() => openGallery('prompts')}>{tr('Prompty z galerii')}</Button>}
        </>} />
    );
  } else {
    body = (
      <>
        <PanelToolbar className="lib-toolbar">
          <SearchField ref={search} testId="library-search" className="lib-search" aria-label={tr('Szukaj w bibliotece')}
            placeholder={tr('Szukaj, #tag albo typ:prompt')} value={query} onChange={setLibraryQuery} />
          <IconButton testId="library-sort" icon="sort" size="sm" label={tr('Kolejność')} pressed={sort !== 'manual'}
            onClick={(e) => openMenuAt(e.currentTarget, sortItems())} />
        </PanelToolbar>
        <div className="lib-filters">
          <SegmentedControl testId="library-filter" size="sm" ariaLabel={tr('Biblioteka')} value={filter} options={filterOptions} onChange={setLibraryFilter} />
        </div>
        {tags.length > 0 && (
          <div className="lib-tags" role="group" aria-label={tr('Tagi')}>
            {tags.map(({ tag, count }) => {
              const on = parsed.tags.includes(tag);
              return (
                <Chip key={tag} testId={`library-tag-${tag}`} className={cx('lib-tag', on && 'is-on')} tone={on ? 'accent' : 'neutral'}
                  role="button" tabIndex={0} aria-pressed={on} title={tr('Z tagiem #{tag}: {count}', { tag, count })}
                  onClick={() => toggleTag(tag)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleTag(tag); } }}>#{tag}</Chip>
              );
            })}
          </div>
        )}
        <PanelList testId="library-list" className="lib-list" ariaLabel={tr('Biblioteka')} data-total={matching.length}
          onDragOver={(e) => {
            if (!reorderTarget(e, null)) return;
            scrollDragList(e.currentTarget, e.clientY);
            // Over a card the card decides (a card of the other kind takes nothing); below the cards: the end of the kind.
            if (onCard(e)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            if (over?.key !== null) setOver({ key: null, edge: 'after' });
          }}
          onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null); }}
          onDrop={(e) => {
            if (!drag || !reorderTarget(e, null) || onCard(e)) return;
            e.preventDefault();
            // Below the last card: the end of its own kind.
            update((s) => moveLibraryItem(s, drag.id, null, 'after'));
            endDrag();
          }}
        >
          {shown.map((f, i) => {
            const key = itemKey(f);
            const item = itemOf.get(key);
            if (!item) return null;
            const h = handlersFor(f);
            const section = pinnedCount > 0 && (i === 0 || (i === pinnedCount && pinnedCount < shown.length))
              ? <div className="lib-section">{i === 0 ? <><Icon name="pin" size={12} />{tr('Przypięte')}</> : tr('Pozostałe')}</div>
              : null;
            const dragging = drag?.id === f.id && drag.kind === f.kind;
            return (
              <Fragment key={key}>
                {section}
                <LibraryCard item={item} fields={f} terms={parsed.terms} activeTags={parsed.tags} now={now}
                  dragging={dragging} drop={over?.key === key && !dragging ? over.edge : null}
                  onActivate={h.onActivate} onEdit={h.onEdit} onTogglePin={h.onTogglePin} onTag={h.onTag} onMenu={h.onMenu} drag={h.drag} />
              </Fragment>
            );
          })}
          {shown.length > 0 && <div className={cx('lib-list-end', over?.key === null && 'is-drop')} aria-hidden="true" />}
          {!shown.length && (
            <div data-testid="library-no-match" className="lib-no-match">
              {tr('Nic nie pasuje do filtrów.')} <Button variant="link" size="sm" onClick={clearFilters}>{tr('Wyczyść')}</Button>
            </div>
          )}
        </PanelList>
        {hasGallery && filter === 'prompts' && (
          <div className="lib-gallery"><Button variant="link" size="sm" testId="library-gallery" onClick={() => openGallery('prompts')}>{tr('Prompty z galerii')}</Button></div>
        )}
      </>
    );
  }

  return (
    <aside data-testid="library-panel" className={cx('rpanel', 'lib-panel', fileDrop && 'is-file-drop')} aria-label={tr('Panel biblioteki')}
      onContextMenu={backgroundMenu} {...fileDropProps}>
      <PanelHeader className="lib-header" title={tr('Biblioteka')}
        actions={<>
          {help}
          <IconButton testId="library-new" icon="plus" size="sm" label={tr('Dodaj')}
            onClick={(e) => openMenuAt(e.currentTarget, newItems())} />
        </>} />
      {body}
      {fileDrop && (
        <div className="lib-drop-hint" aria-hidden="true">
          <Icon name="import" size={20} />
          <span>{tr('Upuść pliki .md lub .txt, aby dodać je jako notatki')}</span>
        </div>
      )}
    </aside>
  );
}
