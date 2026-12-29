// The "..." (the order and the most used tags) and the plus in the head of the Library, and the same rows for the menu of its ground.
import { useMemo } from 'react';
import { libraryItems, libraryTagCounts, parseLibraryQuery, visibleLibrary, type LibraryFields } from '../../../shared/library';
import type { NoteSort } from '../../../shared/noteTools';
import { featureOn, useFeature } from '../features';
import { tr, useI18n } from '../i18n';
import { captureSelectionToNote, createNote, pickNoteFiles } from '../notesUi';
import { shortcutText } from '../shortcuts';
import { openGallery } from '../starterGallery/openGallery';
import { useStore } from '../store';
import { openMenuAt } from '../ui/ContextMenu';
import { IconButton } from '../ui/IconButton';
import { MoreButton } from '../ui/MoreButton';
import type { MenuItem } from '../ui/types';
import { createPrompt, setLibraryQuery, setLibrarySort, useLibraryUi } from './libraryUi';

/** Tags in the "..." menu, the most used ones; a single tag has nothing to tell apart. */
const TAGS_SHOWN = 5;
const TAGS_FROM = 2;

type TagCounts = ReturnType<typeof libraryTagCounts>;

export function shownTags(items: readonly LibraryFields[]): TagCounts {
  const counts = libraryTagCounts(items as LibraryFields[]);
  return counts.length >= TAGS_FROM ? counts.slice(0, TAGS_SHOWN) : [];
}

/** The search text with `#tag` added, or removed when it is there already. */
export function toggleQueryTag(query: string, tag: string): string {
  const words = query.trim().split(/\s+/).filter(Boolean);
  const word = `#${tag}`.toLowerCase();
  const has = words.some((w) => w.toLowerCase() === word);
  return has ? words.filter((w) => w.toLowerCase() !== word).join(' ') : `${[...words, `#${tag}`].join(' ')} `;
}

/** Puts the tag into the search, or takes it out; the user goes on typing there. */
export function toggleLibraryTag(tag: string): void {
  setLibraryQuery(toggleQueryTag(useLibraryUi.getState().query, tag));
  document.querySelector<HTMLInputElement>('.lib-search input, input.lib-search')?.focus();
}

export function newLibraryItems(hasGallery = featureOn('agentMode')): MenuItem[] {
  return [
    { id: 'note', label: tr('Notatka'), icon: 'note-blank', onSelect: () => createNote() },
    { id: 'prompt', label: tr('Prompt'), icon: 'snippet', onSelect: () => { createPrompt(); } },
    { id: 'capture', label: tr('Z zaznaczonego tekstu'), icon: 'capture', shortcut: shortcutText('notes.capture') || undefined, onSelect: captureSelectionToNote },
    ...(hasGallery ? [{ id: 'gallery', label: tr('Gotowe prompty'), icon: 'layout' as const, testId: 'library-new-gallery', onSelect: () => openGallery('prompts') }] : []),
    { id: 'more', label: tr('Więcej'), testId: 'library-new-more', submenu: [
      { id: 'daily', label: tr('Notatka dzienna'), icon: 'calendar', onSelect: () => createNote('daily') },
      { id: 'meeting', label: tr('Spotkanie'), icon: 'people', onSelect: () => createNote('meeting') },
      { id: 'checklist', label: tr('Lista zadań'), icon: 'checklist', onSelect: () => createNote('checklist') },
      { id: 'import', label: tr('Importuj pliki .md…'), icon: 'import', onSelect: pickNoteFiles },
    ] },
  ];
}

export function viewLibraryItems(tags: TagCounts): MenuItem[] {
  const { sort, query } = useLibraryUi.getState();
  const chosen = parseLibraryQuery(query).tags;
  return [
    { header: tr('Kolejność') },
    ...([['manual', tr('Własna (przeciągnij)')], ['recent', tr('Ostatnio zmienione')], ['name', tr('Nazwa')]] as const)
      .map(([id, label]): MenuItem => ({ id: `sort-${id}`, label, checked: sort === id, testId: `library-sort-${id}`, onSelect: () => setLibrarySort(id as NoteSort) })),
    ...(tags.length > 0 ? [
      { separator: true as const },
      { header: tr('Tagi') },
      ...tags.map(({ tag, count }): MenuItem => ({ id: `tag-${tag}`, label: `#${tag}`, shortcut: String(count), checked: chosen.includes(tag), testId: `library-tag-${tag}`, onSelect: () => toggleLibraryTag(tag) })),
    ] : []),
  ];
}

export function LibraryPanelActions() {
  const { tr: say, language } = useI18n();
  const hasGallery = useFeature('agentMode');
  const notes = useStore((st) => st.s.notes);
  const snippets = useStore((st) => st.s.snippets);
  const projectId = useStore((st) => st.s.activeProjectId);
  const isItemOpen = useLibraryUi((st) => st.openId !== null);
  // The rows of "..." are made anew when these change.
  useLibraryUi((st) => st.sort);
  useLibraryUi((st) => st.query);
  const scoped = useMemo(
    () => visibleLibrary(libraryItems({ notes, snippets }), { query: '', filter: 'all', sort: 'manual', projectId, locale: language, max: Number.POSITIVE_INFINITY }),
    [notes, snippets, projectId, language],
  );
  // An open item has a head of its own, and an empty library says itself how to begin.
  if (isItemOpen || scoped.length === 0) return null;
  return (
    <>
      <MoreButton testId="library-sort" size="sm" items={viewLibraryItems(shownTags(scoped))} />
      <IconButton testId="library-new" icon="plus" size="sm" label={say('Dodaj')} aria-haspopup="menu" onClick={(e) => openMenuAt(e.currentTarget, newLibraryItems(hasGallery))} />
    </>
  );
}
