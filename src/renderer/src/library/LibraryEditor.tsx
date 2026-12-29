// One Library item open for reading and writing (1.3.0, grown from the 1.0.7 note editor): a note or a prompt, in the column
// (narrow, with a way back to the list) or as a tab of the strip (wide, with the editor and the preview side by side).
// Markdown items open as their preview; a double click or "Edit" writes. Changes are written after a short pause, at once on
// blur, on Back and when the editor goes away, always by id through `editLibraryItem`, so a save lands on the item whatever
// its kind is by then and never brings a deleted one back. A prompt adds its variables with the filled text, and sending to a
// cell or to an agent chat. What is set once (the language, the tags and "send right away" of a prompt)
// is folded under "Szczegóły"; the pin, the kind, the colour and the rest are in "...".
import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { useI18n } from '../i18n';
import { formatAgo } from '../../../shared/i18n';
import type { Note, Snippet } from '../../../shared/types';
import { NOTE_LIMITS, notePreviewMarkdown } from '../../../shared/notes';
import { noteTags, noteTasks, noteWordCount, toggleTask, toggleTaskLine } from '../../../shared/noteTools';
import { CODE_LANGUAGES, codeLanguageLabel, type CodeLanguage } from '../../../shared/codeLanguages';
import {
  editLibraryItem, findLibraryItem, libraryFields, promptVariables, type LibraryItem, type LibraryPatch,
} from '../../../shared/library';
import { getS, update, useStore } from '../store';
import { useFeature } from '../features';
import { useAppMode } from '../shell/appModeActions';
import { filterNotesByTag, openNoteInPanel, saveNoteImage } from '../notesUi';
import { LazyTextCodeEditor } from '../components/LazyTextCodeEditor';
import type { TextCodeEditorApi } from '../components/TextCodeEditor';
import { Button } from '../ui/Button';
import { CodeBox } from '../ui/CodeBox';
import { openMenuAt } from '../ui/ContextMenu';
import { Field } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { mayTakeFocus } from '../ui/layers';
import { Input } from '../ui/Input';
import { SectionLabel } from '../ui/SectionLabel';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Select } from '../ui/Select';
import { Switch } from '../ui/Switch';
import { cx } from '../ui/cx';
import { libraryMenuItems, libraryTitle, openLibraryTab } from './libraryMenu';
import { sendLibraryItem, sendLibraryItemToChat } from './librarySend';
import { useLibraryChatTarget } from './chatTarget';
import '../components/notes.css';
import './library.css';

// The preview (marked, DOMPurify) loads on first use, like the file editor's.
const MarkdownPreview = lazy(() => import('../components/MarkdownPreview').then((m) => ({ default: m.MarkdownPreview })));
/** Typing is written to the state after this pause, and at once when the editor loses focus or closes. */
const SAVE_DELAY_MS = 500;

export type LibraryEditorMode = 'edit' | 'preview' | 'split';
/** The mode each item was last shown in, per place (panel or tab), kept while the app runs. */
const modes = new Map<string, LibraryEditorMode>();
/** Whether "Szczegóły" was left open, kept while the app runs. */
let wereDetailsOpen = false;

/** The item with this id as stored now, kept as the same object while it does not change (null: gone or never there). */
export function useLibraryItem(id: string): LibraryItem | null {
  const raw = useStore((st) => {
    const item = id ? findLibraryItem(st.s, id) : null;
    return item ? (item.kind === 'note' ? item.note : item.snippet) : null;
  });
  const kind = useStore((st) => (id ? findLibraryItem(st.s, id)?.kind ?? null : null));
  return useMemo((): LibraryItem | null => {
    if (!raw || !kind) return null;
    return kind === 'note' ? { kind, note: raw as Note } : { kind, snippet: raw as Snippet };
  }, [raw, kind]);
}

/** The tags field of a prompt as the list `editLibraryItem` cleans. */
const splitTags = (text: string): string[] => text.split(',').map((tag) => tag.trim()).filter(Boolean);

export interface LibraryEditorProps {
  item: LibraryItem;
  variant: 'panel' | 'tab';
  /** Just created: the name is selected (rename) or the editor takes the keyboard. */
  rename?: boolean;
  fresh?: boolean;
  /** Where the cursor starts in an item made from a template. */
  cursor?: number | null;
  /** Changes when the same item is asked for again (the editor takes the focus again). */
  focusSeq?: number;
  onBack?: () => void;
}

export function LibraryEditor({ item, variant, rename = false, fresh = false, cursor = null, focusSeq = 0, onBack }: LibraryEditorProps) {
  const { tr, language: uiLanguage } = useI18n();
  const id = (item.kind === 'note' ? item.note : item.snippet).id;
  const live = useLibraryItem(id) ?? item;
  const f = libraryFields(live);
  const prompt = live.kind === 'prompt';
  const language: CodeLanguage = f.language;
  const markdown = language === 'markdown';
  const agentMode = useFeature('agentMode');
  const chat = useLibraryChatTarget();
  /** Where the one send button leads: where the user works. The other places are in the menu beside it. */
  const toChat = useAppMode() === 'agent' && agentMode && !!chat;
  const [name, setName] = useState(f.name);
  const [text, setText] = useState(f.text);
  const [tagsText, setTagsText] = useState(f.tags.join(', '));
  /** Values typed into the variables section (the rest come from the last use or the defaults). */
  const [entered, setEntered] = useState<Record<string, string>>({});
  const modeKey = `${variant}:${id}`;
  const [mode, setModeState] = useState<LibraryEditorMode>(() => {
    const kept = modes.get(modeKey);
    if (kept && (kept !== 'split' || variant === 'tab')) return kept;
    if (fresh || rename || prompt || !f.text.trim()) return 'edit';
    return variant === 'tab' && markdown ? 'split' : 'preview';
  });
  const [hasDetails, setHasDetails] = useState(wereDetailsOpen);
  const toggleDetails = () => { wereDetailsOpen = !hasDetails; setHasDetails(wereDetailsOpen); };
  const detailsId = useId();
  const draft = useRef({ name: f.name, text: f.text, tags: tagsText, tagsDirty: false });
  const timer = useRef<number | undefined>(undefined);
  const nameInput = useRef<HTMLInputElement>(null);
  const tagsInput = useRef<HTMLInputElement>(null);
  const editor = useRef<TextCodeEditorApi | null>(null);
  // A new item: the cursor starts where the template wants it, or at the end.
  const focusAt = useRef<number | null>(fresh && !rename ? cursor ?? -1 : null);

  const flush = () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    const d = draft.current;
    const tags = d.tagsDirty ? splitTags(d.tags) : undefined;
    d.tagsDirty = false;
    // By id whatever the kind is now: an unknown id or no change gives the same state, so a blur without typing writes nothing.
    update((st) => {
      const now = findLibraryItem(st, id);
      if (!now) return st;
      const patch: LibraryPatch = { name: d.name, text: d.text };
      if (tags && now.kind === 'prompt') patch.tags = tags;
      return editLibraryItem(st, id, patch);
    });
  };
  const change = (patch: Partial<{ name: string; text: string; tags: string }>) => {
    draft.current = { ...draft.current, ...patch, tagsDirty: draft.current.tagsDirty || patch.tags !== undefined };
    if (patch.name !== undefined) setName(patch.name);
    if (patch.text !== undefined) setText(patch.text);
    if (patch.tags !== undefined) setTagsText(patch.tags);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, SAVE_DELAY_MS);
  };
  // The same item may be open in the panel and in a tab, or changed from outside (a task ticked, MCP, a conversion): with
  // nothing waiting to be written, this editor takes the stored values.
  useEffect(() => {
    if (timer.current !== undefined) return;
    if (f.text !== draft.current.text) { draft.current = { ...draft.current, text: f.text }; setText(f.text); }
    if (f.name !== draft.current.name && document.activeElement !== nameInput.current) { draft.current = { ...draft.current, name: f.name }; setName(f.name); }
    const joined = f.tags.join(', ');
    if (!draft.current.tagsDirty && document.activeElement !== tagsInput.current && splitTags(draft.current.tags).join(', ') !== joined) {
      draft.current = { ...draft.current, tags: joined };
      setTagsText(joined);
    }
  }, [f.text, f.name, f.tags]);
  const setMode = (next: LibraryEditorMode, focus = false) => {
    flush();
    modes.set(modeKey, next);
    setModeState(next);
    if (focus && next !== 'preview') requestAnimationFrame(() => editor.current?.focus());
  };
  const edit = (patch: LibraryPatch) => {
    flush();
    update((st) => editLibraryItem(st, id, patch));
  };
  const toggleTaskAt = (index: number, checked: boolean) => {
    const next = toggleTask(draft.current.text, index, checked);
    if (next === draft.current.text) return;
    change({ text: next });
    flush();
  };
  useEffect(() => {
    if (rename) nameInput.current?.select();
    window.addEventListener('beforeunload', flush);
    return () => { window.removeEventListener('beforeunload', flush); if (timer.current !== undefined || draft.current.tagsDirty) flush(); };
  }, []);
  useEffect(() => { if (focusSeq && !rename && mode !== 'preview' && mayTakeFocus(nameInput.current)) editor.current?.focus(); }, [focusSeq]);
  const back = () => { flush(); onBack?.(); };
  const escapeBack = (e: KeyboardEvent) => { if (onBack && e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); back(); } };
  const languageName = (lang: CodeLanguage) => lang === 'text' ? tr('Zwykły tekst') : codeLanguageLabel(lang);
  const tasks = useMemo(() => noteTasks(text), [text]);
  // Empty tasks (a template's `- [ ] `) are not counted, like on the card.
  const counted = tasks.filter((t) => t.text);
  const done = counted.filter((t) => t.checked).length;
  const headTags = useMemo(() => (prompt ? f.tags : noteTags(text)), [prompt, f.tags, text]);
  // Markdown syntax (task boxes, link targets, fences) is no words: ticking a task keeps the count (noteWordCount).
  const count = useMemo(() => noteWordCount(text, markdown), [text, markdown]);
  const variables = useMemo(() => (live.kind === 'prompt' ? promptVariables({ ...live.snippet, text }, entered) : null), [live, text, entered]);
  const hasVars = !!variables && variables.vars.length > 0;
  /** The item as stored right now, after writing what is waiting (null once it is gone). */
  const flushed = (): LibraryItem | null => { flush(); return findLibraryItem(getS(), id); };
  const sendToCell = (all: boolean) => {
    const now = flushed();
    if (now) sendLibraryItem(now, all ? 'all' : 'focused', variables?.values);
  };
  const sendToChat = () => {
    const now = flushed();
    if (now) void sendLibraryItemToChat(now, variables?.values);
  };
  /** Under its button: a click made with the keyboard has no place of its own. */
  const menu = (e: MouseEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    flush();
    openMenuAt(e.currentTarget, libraryMenuItems(live, { place: variant, onRename: () => nameInput.current?.select() }));
  };
  const title = libraryTitle({ name, kind: live.kind });

  const editorView = (
    <LazyTextCodeEditor key="editor" value={text} language={language} onChange={(value) => change({ text: value })} onBlur={flush}
      ariaLabel={prompt ? tr('Treść promptu') : tr('Treść notatki')}
      placeholder={markdown && !prompt ? tr('Pisz tutaj… Markdown, #tagi, - [ ] zadania') : tr('Pisz tutaj…')}
      autoFocus={!rename && mode !== 'preview' && (fresh || variant === 'tab' || focusSeq > 0)} maxLength={prompt ? undefined : NOTE_LIMITS.text} tabIndents
      onKeyDown={escapeBack}
      onToggleLine={markdown ? toggleTaskLine : undefined}
      onPasteImage={markdown && !prompt ? saveNoteImage : undefined}
      onApi={(api) => {
        editor.current = api;
        if (api && focusAt.current !== null) { const at = focusAt.current; focusAt.current = null; api.focus(at); }
      }} />
  );
  const previewView = (
    <div key="preview" data-testid="note-preview" className="note-preview" onKeyDown={escapeBack} onContextMenu={(e) => e.stopPropagation()}>
      {text.trim() ? (
        <Suspense fallback={null}>
          <MarkdownPreview text={notePreviewMarkdown(text, language)} projectId="" path={title} codeTools={{ copyLabel: tr('Kopiuj kod') }}
            note={markdown ? { tasks: tasks.length, noteImages: !prompt, tags: true } : undefined} onToggleTask={toggleTaskAt} onTag={(tag) => { flush(); filterNotesByTag(tag); }}
            onDoubleClick={(e) => { if (!(e.target as Element).closest('a, input, button') && mode === 'preview') setMode('edit', true); }} />
        </Suspense>
      ) : (
        <button className="note-preview-empty" onClick={() => setMode('edit', true)}>{tr('Pusta notatka')}</button>
      )}
    </div>
  );
  const modeOptions = [
    { value: 'edit' as const, label: tr('Edytuj'), testId: 'note-mode-edit' },
    { value: 'preview' as const, label: tr('Podgląd'), testId: 'note-mode-preview' },
    ...(variant === 'tab' ? [{ value: 'split' as const, label: tr('Obok'), testId: 'note-mode-split' }] : []),
  ];

  return (
    <div data-testid="library-editor" data-kind={live.kind} data-variant={variant}
      className={cx('note-editor', `note-editor-${variant}`, `mode-${mode}`, 'lib-editor')}>
      <div className="note-editor-head">
        {onBack && (
          <IconButton testId="library-back" icon="arrow-left" size="sm" label={tr('Wróć do biblioteki')} onClick={back} />
        )}
        <input ref={nameInput} className="note-name" aria-label={prompt ? tr('Nazwa') : tr('Nazwa notatki')}
          placeholder={prompt ? tr('Prompt bez nazwy') : tr('Notatka bez nazwy')} value={name} maxLength={prompt ? undefined : NOTE_LIMITS.name}
          onChange={(e) => change({ name: e.target.value })} onBlur={flush}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); if (mode === 'preview') setMode('edit', true); else editor.current?.focus(); }
            if (e.key === 'Escape' && onBack) { e.preventDefault(); back(); }
          }}
          onContextMenu={(e) => e.stopPropagation()} />
        {variant === 'panel'
          ? <IconButton testId="library-open-tab" icon="open-tab" size="sm" label={tr('Otwórz w karcie')} onClick={() => { const now = flushed(); if (now) openLibraryTab(now); }} />
          : <IconButton testId="library-open-tab" icon="panel-right" size="sm" label={tr('Pokaż w bibliotece')} onClick={() => { flush(); openNoteInPanel(id); }} />}
        <IconButton testId="library-more" icon="more-horizontal" size="sm" label={tr('Więcej akcji')} aria-haspopup="menu" onClick={menu} />
      </div>
      <div className="note-editor-tools">
        <SegmentedControl testId="note-modes" size="sm" ariaLabel={tr('Widok notatki')} value={mode} options={modeOptions}
          onChange={(next) => setMode(next, next !== 'preview')} />
        <span className="note-head-tags">{variant === 'tab' && headTags.slice(0, 6).map((tag) => <span key={tag} className="note-tag">#{tag}</span>)}</span>
        <IconButton testId="library-details-toggle" icon="sliders" size="sm" label={tr('Szczegóły')} pressed={hasDetails} aria-expanded={hasDetails} aria-controls={detailsId} onClick={toggleDetails} />
      </div>
      <div className={cx('lib-editor-scroll', (hasDetails || hasVars) && 'is-joined')}>
        <div id={detailsId} data-testid="library-details" className="lib-editor-form" hidden={!hasDetails}>
          {live.kind === 'prompt' && <>
            <Field label={tr('Tagi')} inline>
              <Input ref={tagsInput} testId="library-tags" value={tagsText}
                placeholder={tr('Tagi oddzielone przecinkami')} onChange={(value) => change({ tags: value })} onBlur={flush}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); flush(); } }} />
            </Field>
            <Field label={tr('Wyślij od razu')} inline>
              <Switch testId="library-autosend" checked={live.snippet.autoSend === true} label={tr('Wyślij od razu')} onChange={(on) => edit({ autoSend: on })} />
            </Field>
          </>}
          <Field label={prompt ? tr('Język kodu') : tr('Język notatki')} inline>
            <Select className="note-language" value={language} onChange={(e) => edit({ language: e.target.value })}>
              {CODE_LANGUAGES.map((l) => <option key={l.id} value={l.id}>{languageName(l.id)}</option>)}
            </Select>
          </Field>
          <p className="lib-editor-facts">
            <span data-testid="library-kind">{prompt ? tr('Prompt') : tr('Notatka')}</span>
            {f.projectId && <span>{tr('Tylko w tym projekcie')}</span>}
            <span>{tr('Słowa: {count}', { count })}</span>
            {markdown && !prompt && <span title={tr('Ctrl+Enter zamienia wiersz w zadanie albo je odhacza. Obraz ze schowka wkleja się do notatki.')}>{tr('{key}: zadanie', { key: window.mc.platform === 'darwin' ? 'Cmd+Enter' : 'Ctrl+Enter' })}</span>}
          </p>
        </div>
        <div className="note-body">
          {mode === 'edit' ? editorView : mode === 'preview' ? previewView : <>{editorView}{previewView}</>}
        </div>
        {variables && hasVars && (
          <div className="lib-editor-form" data-testid="library-vars">
            <SectionLabel className="lib-editor-label">{tr('Zmienne')}</SectionLabel>
            {variables.vars.map((v) => (
              <Field key={v.name} label={v.name} inline>
                <Input testId={`library-var-${v.name}`} value={variables.values[v.name] ?? ''} placeholder={v.default}
                  onChange={(value) => setEntered((e) => ({ ...e, [v.name]: value }))} />
              </Field>
            ))}
            <SectionLabel className="lib-editor-label">{tr('Po wypełnieniu')}</SectionLabel>
            <CodeBox testId="library-filled" onPage>{variables.preview}</CodeBox>
          </div>
        )}
      </div>
      <div className="lib-editor-actions">
        {toChat
          ? <Button testId="library-send-chat" size="sm" icon="chat" disabled={!text} onClick={sendToChat}>{tr('Wyślij do czatu')}</Button>
          : <Button testId="library-send-cell" size="sm" icon="send" disabled={!text} title={tr('Shift+klik: do wszystkich komórek')}
              onClick={(e) => sendToCell(e.shiftKey)}>{tr('Wyślij do komórki')}</Button>}
        <IconButton testId="library-send-more" icon="chevron-down" size="sm" label={tr('Wyślij gdzie indziej')} disabled={!text} aria-haspopup="menu"
          onClick={(e) => openMenuAt(e.currentTarget, [
            ...(agentMode && !toChat ? [{ id: 'chat', label: tr('Wyślij do czatu'), icon: 'chat' as const, testId: 'library-send-chat', disabled: !chat, onSelect: sendToChat }] : []),
            ...(toChat ? [{ id: 'cell', label: tr('Wyślij do komórki'), icon: 'send' as const, testId: 'library-send-cell', onSelect: () => sendToCell(false) }] : []),
            { id: 'all', label: tr('Wyślij do wszystkich komórek'), icon: 'grid', onSelect: () => sendToCell(true) },
          ])} />
      </div>
      {(f.updatedAt > 0 || counted.length > 0) && <div className="note-editor-foot">
        {f.updatedAt > 0 && <span className="note-foot-time">{tr('Zmieniono {ago}', { ago: formatAgo(uiLanguage, f.updatedAt) })}</span>}
        {counted.length > 0 && <span className={`note-foot-tasks ${done === counted.length ? 'all' : ''}`} title={tr('Zadania: {done} z {total}', { done, total: counted.length })}><Icon name="checklist" size={12} /> {done}/{counted.length}</span>}
      </div>}
    </div>
  );
}
