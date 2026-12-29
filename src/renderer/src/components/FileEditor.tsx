import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { CodeEditor } from './CodeEditor';
import { checkFileOnDisk, closeFile, editFile, fileErrorLabel, fileLabel, isFileDirty, loadDiskText, overwriteFileOnDisk, reloadFileFromDisk, retryFile, saveFile, saveFileAs, setFileDataView, setFileMarkdownView, toggleFileWrap, useFileStore } from '../files';
import { detectDelimiter, isDelimitedPath, parseDelimited, TABLE_VIEW_ROWS } from '../../../shared/csv';
import { DataTable, ImageView, LargeTextView } from './FileViews';
import { handleZoomKey, setFileZoom, stepFileZoom, useFileZoom } from '../fileZoom';
import { isMarkdownPath, MarkdownPreview } from './MarkdownPreview';
import { findKey } from '../../../shared/findText';
import { useI18n } from '../i18n';
import { getUi, useStore } from '../store';
import { matchesShortcut } from '../shortcuts';
import { FILE_GONE } from '../../../shared/editorSource';
import { fullProjectPath } from '../../../shared/platform';
import { FileIcon } from './FileIcon';
import { useShownFileId, useSplitItems } from '../splitView';
import { ensureSession, liveSession, useRemoteSessions } from '../remoteSessions';
import { useSftpStore } from '../sftpStore';
import { downloadRemoteFile } from '../remoteOpen';
import { RemoteLogin } from './RemoteLogin';
import { Button, Callout, EmptyState, SegmentedControl, Spinner, type CalloutProps, type MenuItem } from '../ui';
import { Problem } from '../ui/Problem';
import { useIsNarrow } from '../ui/useIsNarrow';
import { WorkHead } from '../ui/WorkHead';

const GitDiffView = lazy(() => import('./GitDiffView'));
const TextDiffView = lazy(() => import('./TextDiffView'));

const formatSize = (bytes: number, language: string): string =>
  bytes >= 1024 * 1024 ? `${new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(bytes / 1024 / 1024)} MB` : `${new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(bytes / 1024)} KB`;

/**
 * A notice above the text of a tab. A danger callout is an alert by itself; the others are announced through the box around them
 * (`live`), except a plain hint without it.
 */
function Notice({ live, ...callout }: CalloutProps & { live?: 'alert' | 'status' }) {
  return <div className="file-notice" role={callout.tone === 'danger' ? undefined : live}><Callout {...callout} /></div>;
}

/** What the file operations say of a path that is not there (files_core::ops): advice for a list, not for a tab. */
const ENTRY_GONE = 'Plik lub folder już nie istnieje. Odśwież listę.';

/** The view is being read. */
function Loading({ text }: { text: string }) {
  return <div className="file-preview-message"><Spinner /><span>{text}</span></div>;
}

export function FileEditor() {
  const { tr, language, errorText } = useI18n();
  const shownId = useShownFileId();
  const doc = useFileStore((s) => s.documents.find((d) => d.id === shownId));
  const splitItems = useSplitItems(shownId);
  const zoom = useFileZoom();
  /** The tab whose disk vs editor diff is shown (a conflict's "Show diff"). */
  const [diffFor, setDiffFor] = useState<string | null>(null);
  const section = useRef<HTMLElement>(null);
  /** Opens the find widget of the code editor or the Markdown preview on screen (each sets it while mounted). */
  const finder = useRef<((replace: boolean) => void) | null>(null);
  // Ctrl + wheel zooms (a plain wheel scrolls); the listener is native because React's wheel events are passive.
  useEffect(() => {
    const el = section.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => { if (!(e.ctrlKey || e.metaKey)) return; e.preventDefault(); stepFileZoom(e.deltaY < 0 ? 1 : -1); };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [doc?.id]);
  const project = useStore((s) => s.s.projects.find((p) => p.id === doc?.projectId));
  const remote = doc?.source?.kind === 'remote' ? doc.source : null;
  const hostLabel = useStore((s) => (remote ? s.s.sshHosts.find((h) => h.id === remote.hostId)?.label ?? '?' : ''));
  // Whether a remote tab has a connection decides its reconnect button: the same rule as the tab's reads and saves (a connected
  // session with the SSH user's own rights; the view's sudo session never counts). Both stores re-render the tab.
  const fromSessions = useRemoteSessions(() => (remote ? liveSession(remote.hostId) : null));
  const fromView = useSftpStore(() => (remote ? liveSession(remote.hostId) : null));
  const hasSession = !remote || (fromView ?? fromSessions) !== null;
  const sudoHost = useStore((s) => !!remote && s.s.sshHosts.some((h) => h.id === remote.hostId && h.sftpSudo === true));
  const connecting = useRemoteSessions((st) => (remote ? !!st.connecting[remote.hostId] : false));
  useEffect(() => {
    if (!doc) return;
    const onKey = (event: KeyboardEvent) => {
      if (getUi().dialog || getUi().modal || getUi().palette || getUi().settingsActive) return;
      // Beside the grid the save belongs to the file only while it is in front (a click in the grid puts the grid there).
      if (useFileStore.getState().activeFileId !== doc.id) return;
      if (matchesShortcut('editor.save', event)) {
        event.preventDefault(); event.stopPropagation(); void saveFile(doc.id);
        return;
      }
      if (matchesShortcut('editor.saveAs', event)) {
        event.preventDefault(); event.stopPropagation(); void saveFileAs(doc.id);
        return;
      }
      // Ctrl+F / Ctrl+H with the keyboard in this tab but outside the text (the toolbar, a notice) or nowhere: find in this file.
      // The editor and the widget handle the keys themselves; a terminal or a field elsewhere keeps them.
      const find = findKey(event, window.mc.platform);
      if (!find || !finder.current) return;
      const target = event.target instanceof Element ? event.target : null;
      const here = !!target && !!section.current?.contains(target);
      if (here ? target.closest('.cm-editor, .find-widget') : target && target !== document.body && target !== document.documentElement) return;
      event.preventDefault(); event.stopPropagation();
      finder.current(find === 'replace');
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [doc?.id]);
  const [head, isNarrow] = useIsNarrow<HTMLDivElement>();
  const delimited = !!doc && !doc.diff && isDelimitedPath(doc.relativePath) && (doc.status === 'ready' || doc.status === 'truncated');
  const table = useMemo(() => {
    if (!delimited || !doc) return null;
    const extension = doc.relativePath.slice(doc.relativePath.lastIndexOf('.') + 1).toLowerCase();
    return parseDelimited(doc.text, detectDelimiter(doc.text, extension), TABLE_VIEW_ROWS);
  }, [delimited, doc?.text, doc?.relativePath]);
  // The same array while the text stays the same: the table's find indexes it once, not at every render.
  const tableRows = useMemo(() => table?.rows.slice(1) ?? [], [table]);
  if (!doc) return null;
  const dirty = isFileDirty(doc);
  const showDiff = diffFor === doc.id && !!doc.diskConflict && doc.externalText !== undefined;
  const markdown = isMarkdownPath(doc.relativePath);
  const preview = markdown && doc.markdownView !== 'source';
  const tableView = delimited && doc.dataView !== 'source' && !!table;
  const path = project ? fullProjectPath(project.path, doc.relativePath, window.mc.platform) : doc.relativePath;
  /** Of every file on screen: its size, and the grid beside it. */
  const viewItems: MenuItem[] = [
    ...(zoom !== 1 ? [{ id: 'zoom-reset', label: tr('Przywróć rozmiar 100%'), shortcut: `${Math.round(zoom * 100)}%`, onSelect: () => setFileZoom(1) }] : []),
    ...splitItems,
  ];
  if (doc.diff) {
    return (
      <section ref={section} data-testid="file-editor" className="file-editor file-workspace-editor" aria-label={doc.relativePath} style={{ ['--file-zoom' as string]: zoom }} onKeyDownCapture={(e) => { handleZoomKey(e); }}>
        <Suspense fallback={<Loading text={tr('Wczytywanie…')} />}>
          <GitDiffView key={doc.id} projectId={doc.projectId} {...doc.diff} finder={finder} more={viewItems} />
        </Suspense>
      </section>
    );
  }
  const largeNotice = doc.status === 'truncated'
    ? fileLabel('largeNotice', language).replace('{shown}', formatSize(doc.text.length, language)).replace('{total}', formatSize(doc.size ?? doc.text.length, language))
    : '';
  const local = doc.source?.kind === 'local';
  const canOpenExternally = !!project || local;
  const parts = doc.relativePath.split(/[\\/]/).filter(Boolean);
  const from = remote ? hostLabel : project?.name;
  // A narrow head has room for the name and for Save: the way to the file is in the tooltip. Whose server it is always stays.
  const steps = isNarrow && parts.length
    ? [...(remote ? [hostLabel] : []), { label: parts[parts.length - 1], title: [from, ...parts].filter(Boolean).join(' / ') }]
    : [...(from !== undefined ? [from] : []), ...parts];
  /** Preview or source: a switch, or in a narrow head two items of the menu. */
  const views = markdown || delimited ? [{ value: 'read' as const, label: markdown ? tr('Podgląd') : tr('Tabela') }, { value: 'source' as const, label: tr('Źródło') }] : [];
  const view = preview || tableView ? 'read' as const : 'source' as const;
  const showView = (next: 'read' | 'source') => { if (markdown) setFileMarkdownView(doc.id, next === 'read' ? 'preview' : 'source'); else setFileDataView(doc.id, next === 'read' ? 'table' : 'source'); };
  /** The button goes with the last change, so the keyboard goes back to the text. */
  const saveHere = async () => {
    await saveFile(doc.id);
    if (document.activeElement === document.body) section.current?.querySelector<HTMLElement>('.cm-content')?.focus();
  };
  const conflictText = remote
    ? { save: tr('Nie zapisano: plik zmienił się na serwerze w trakcie edycji.'), changed: tr('Plik zmienił się na serwerze. Masz tu niezapisane zmiany.'), reload: tr('Wczytaj z serwera (odrzuć moje zmiany)') }
    : { save: tr('Nie zapisano: plik zmienił się na dysku w trakcie edycji.'), changed: tr('Plik zmienił się na dysku. Masz tu niezapisane zmiany.'), reload: tr('Wczytaj z dysku (odrzuć moje zmiany)') };
  // A file the editor cannot show: why, and what can be done with it.
  const unshownText = remote ? tr('Tego pliku nie można pokazać w edytorze (plik binarny lub za duży). Możesz go pobrać na ten komputer.')
      : doc.status === 'binary' ? tr('Ten plik jest binarny lub ma nieobsługiwane kodowanie. Otwórz go w edytorze albo menedżerze plików.') : undefined;
  const reconnect = remote && !hasSession && !connecting ? { label: tr('Połącz ponownie'), onClick: () => void ensureSession(remote.hostId) } : undefined;
  const again = { label: tr('Spróbuj ponownie'), onClick: () => void retryFile(doc.id) };
  const outside = canOpenExternally ? { label: tr('Otwórz w edytorze'), onClick: () => window.mc.openInEditor(path) } : undefined;
  const isMissing = doc.error === FILE_GONE || doc.error === ENTRY_GONE;
  const fileActions = <>
    <Button onClick={() => void retryFile(doc.id)}>{tr('Spróbuj ponownie')}</Button>
    {remote && (doc.status === 'binary' || doc.status === 'tooLarge') && <Button variant="primary" onClick={() => void downloadRemoteFile(remote.hostId, remote.path)}>{tr('Pobierz')}</Button>}
    {canOpenExternally && <Button onClick={() => window.mc.openInEditor(path)}>{tr('Otwórz w edytorze')}</Button>}
  </>;
  return (
    <section ref={section} data-testid="file-editor" className="file-editor file-workspace-editor" aria-label={doc.relativePath} style={{ ['--file-zoom' as string]: zoom }} onKeyDownCapture={(e) => { handleZoomKey(e); }}>
      <WorkHead
        ref={head} testId="file-editor-toolbar" mark={<FileIcon name={doc.relativePath} />} path={steps} moreTestId="file-more"
        action={(dirty || doc.saving) && doc.status === 'ready' ? { id: 'save', testId: 'file-save', label: tr('Zapisz'), primary: true, loading: doc.saving, onClick: () => void saveHere() } : undefined}
        more={[
          ...(isNarrow && views.length ? [...views.map((v) => ({ id: `view-${v.value}`, label: v.label, checked: view === v.value, onSelect: () => showView(v.value) })), { separator: true } as const] : []),
          ...(!preview && !tableView && doc.status === 'ready' ? [{ id: 'wrap', label: tr('Zawijaj wiersze'), checked: doc.wrap, onSelect: () => toggleFileWrap(doc.id) }] : []),
          ...viewItems,
          ...(canOpenExternally ? [{ id: 'open-editor', label: tr('Otwórz w edytorze'), icon: 'external' as const, onSelect: () => window.mc.openInEditor(path) }] : []),
          ...(doc.untitled ? [] : [{ id: 'copy-path', label: tr('Kopiuj ścieżkę'), icon: 'copy' as const, onSelect: () => window.mc.clipboardWrite(remote ? doc.relativePath : path) }]),
        ]}
      >
        {views.length > 0 && !isNarrow && <SegmentedControl testId="markdown-view-toggle" size="sm" ariaLabel={tr('Widok')} value={view} options={views} onChange={showView} />}
      </WorkHead>
      <span role="status" data-testid="editor-save-status" data-state={dirty ? 'dirty' : undefined} className="editor-save-status">{doc.saving ? fileLabel('saving', language) : dirty ? fileLabel('dirty', language) : doc.status === 'ready' ? fileLabel('saved', language) : ''}</span>
      {remote && <RemoteLogin hostId={remote.hostId} hostLabel={hostLabel} />}
      {sudoHost && <Notice tone="info" testId="remote-notice" data-field="sudo-rights">{tr('Karty edytora otwierają pliki z uprawnieniami użytkownika SSH (bez sudo).')}</Notice>}
      {/* Nothing is shown of this file: what happened and the ways out are one thing. */}
      {doc.status === 'error' && <div className="file-notice"><Problem testId="remote-notice" action={reconnect ?? again}
        second={isMissing ? { label: tr('Zamknij kartę'), onClick: () => void closeFile(doc.id) } : reconnect ? again : outside}>
        {isMissing ? tr('Tego pliku już nie ma.') : errorText(fileErrorLabel(doc.error ?? '', language)) || tr('Nie udało się wczytać pliku.')}
      </Problem></div>}
      {doc.error && doc.status !== 'error' && <Notice tone="danger" testId="remote-notice"
        actions={remote && !hasSession && !connecting ? <Button size="sm" onClick={() => void ensureSession(remote.hostId)}>{tr('Połącz ponownie')}</Button> : undefined}>
        <span className="file-notice-text">{errorText(fileErrorLabel(doc.error, language))}</span>
      </Notice>}
      {remote && !hasSession && !connecting && !doc.error && dirty && <Notice tone="warning" live="status" testId="remote-notice"
        actions={<Button size="sm" onClick={() => void ensureSession(remote.hostId)}>{tr('Połącz ponownie')}</Button>}>
        {tr('Brak połączenia z {host}. Połącz ponownie, aby wczytać lub zapisać plik.', { host: hostLabel })}
      </Notice>}
      {/* A clean tab without a connection is not checked any more: it may show an old version of the server file. */}
      {remote && !hasSession && !connecting && !doc.error && !dirty && doc.status === 'ready' && <Notice tone="info" live="status" testId="remote-stale"
        actions={<Button size="sm" onClick={() => void ensureSession(remote.hostId).then((r) => { if (r.ok) void checkFileOnDisk(doc.id, true); })}>{tr('Połącz ponownie')}</Button>}>
        {tr('Brak połączenia z {host} - zawartość może być nieaktualna.', { host: hostLabel })}
      </Notice>}
      {doc.notice && <Notice tone="warning" live="status" testId="remote-notice"><span className="file-notice-text">{doc.notice}</span></Notice>}
      {doc.diskConflict && <Notice tone={doc.diskConflict === 'save' ? 'danger' : 'warning'} live="alert" testId="file-disk-conflict" data-state={doc.diskConflict}
        actions={<span data-testid="file-disk-conflict-actions" className="file-notice-actions">
          <Button size="sm" disabled={doc.saving} onClick={() => { setDiffFor(null); void reloadFileFromDisk(doc.id); }}>{conflictText.reload}</Button>
          <Button size="sm" aria-pressed={showDiff} onClick={() => { if (showDiff) setDiffFor(null); else void loadDiskText(doc.id).then(() => setDiffFor(doc.id)); }}>{showDiff ? tr('Ukryj różnice') : tr('Pokaż różnice')}</Button>
          <Button size="sm" variant="danger" disabled={doc.saving} onClick={() => { setDiffFor(null); void overwriteFileOnDisk(doc.id); }}>{tr('Nadpisz (zachowaj moje)')}</Button>
        </span>}>
        <span data-testid="file-disk-conflict-text">{doc.diskConflict === 'save' ? conflictText.save : conflictText.changed}</span>
      </Notice>}
      {doc.status === 'loading' && <Loading text={tr('Wczytywanie pliku…')} />}
      {tableView && table && <DataTable columns={table.rows[0] ?? []} rows={tableRows} finder={finder} {...(table.truncated ? { note: fileLabel('largeNotice', language).replace('{shown}', `${table.rows.length}`).replace('{total}', formatSize(doc.size ?? doc.text.length, language)) } : {})} />}
      {showDiff && <Suspense fallback={<Loading text={tr('Wczytywanie…')} />}>
        <TextDiffView disk={doc.externalText ?? ''} editor={doc.text} remote={!!remote} finder={finder} />
      </Suspense>}
      {!tableView && !showDiff && doc.status === 'ready' && (preview
        ? <MarkdownPreview key={doc.id} text={doc.text} projectId={doc.projectId} path={doc.relativePath} finder={finder} />
        : <CodeEditor key={doc.id} id={doc.id} path={doc.relativePath} text={doc.text} wrap={doc.wrap} onChange={text => editFile(doc.id, text)} finder={finder} />)}
      {doc.status === 'image' && doc.view?.kind === 'image' && <ImageView src={doc.view.dataUrl} name={doc.name} size={doc.size} />}
      {doc.status === 'table' && doc.view?.kind === 'table' && <DataTable columns={doc.view.columns} types={doc.view.types} rows={doc.view.rows} finder={finder} note={`${doc.view.format.toUpperCase()} · ${doc.view.totalRows.toLocaleString(language)} ${{ en: 'rows', pl: 'wierszy', de: 'Zeilen', es: 'filas', fr: 'lignes', pt: 'linhas' }[language]} · ${doc.view.columns.length} ${{ en: 'columns', pl: 'kolumn', de: 'Spalten', es: 'columnas', fr: 'colonnes', pt: 'colunas' }[language]}${doc.view.rows.length < doc.view.totalRows ? ` · ${{ en: 'showing the first', pl: 'pokazano pierwsze', de: 'angezeigt: die ersten', es: 'mostrando las primeras', fr: 'affichage des premières', pt: 'a mostrar as primeiras' }[language]} ${doc.view.rows.length.toLocaleString(language)}` : ''}`} />}
      {doc.status === 'truncated' && !tableView && <LargeTextView key={doc.id} text={doc.text} notice={largeNotice} finder={finder} />}
      {doc.status === 'truncated' && <div className="file-editor-foot" data-keeps-clear="">{fileActions}</div>}
      {(doc.status === 'binary' || doc.status === 'tooLarge') && <EmptyState className="file-unshown" icon="file" title={doc.name} description={unshownText} actions={fileActions} />}
    </section>
  );
}
