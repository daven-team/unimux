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
import { fullProjectPath } from '../../../shared/platform';
import { FileBreadcrumb } from './FileIcon';
import { openMenuAt } from '../ui/ContextMenu';
import { closeSplit, openBesideGrid, splitMenuItems, useShownFileId, useSplitStore } from '../splitView';
import { sourceTitle } from '../../../shared/editorSource';
import { ensureSession, liveSession, useRemoteSessions } from '../remoteSessions';
import { useSftpStore } from '../sftpStore';
import { downloadRemoteFile } from '../remoteOpen';
import { RemoteLogin } from './RemoteLogin';
import { Button, Callout, EmptyState, IconButton, SegmentedControl, Spinner, type CalloutProps } from '../ui';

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

/** The view is being read. */
function Loading({ text }: { text: string }) {
  return <div className="file-preview-message"><Spinner /><span>{text}</span></div>;
}

export function FileEditor() {
  const { tr, language, errorText } = useI18n();
  const shownId = useShownFileId();
  const doc = useFileStore((s) => s.documents.find((d) => d.id === shownId));
  const splitOn = useSplitStore((s) => s.on);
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
      if (getUi().dialog || getUi().modal || getUi().palette) return;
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
  const tableLabels = {
    en: ['Table', 'Source'], pl: ['Tabela', 'Źródło'], de: ['Tabelle', 'Quelltext'],
    es: ['Tabla', 'Código'], fr: ['Tableau', 'Source'], pt: ['Tabela', 'Fonte'],
  }[language];
  const viewLabels = {
    en: ['Preview', 'Edit source'], pl: ['Podgląd', 'Edytuj źródło'], de: ['Vorschau', 'Quelltext bearbeiten'],
    es: ['Vista previa', 'Editar código'], fr: ['Aperçu', 'Modifier la source'], pt: ['Pré-visualização', 'Editar fonte'],
  }[language];
  const path = project ? fullProjectPath(project.path, doc.relativePath, window.mc.platform) : doc.relativePath;
  const splitLabel = splitOn ? tr('Zamknij widok obok') : tr('Otwórz obok siatki');
  // While the split is on, a menu next to the button (and a right click on it) closes it or swaps the sides.
  const splitMenu = (e: React.MouseEvent<HTMLElement>) => { e.preventDefault(); openMenuAt(e.currentTarget, splitMenuItems(doc.id)); };
  const splitButton = <>
    <IconButton icon="split" label={splitLabel} pressed={splitOn} data-action="split-view" onClick={() => (splitOn ? closeSplit() : openBesideGrid(doc.id))} onContextMenu={splitMenu} />
    {splitOn && <IconButton className="split-more" icon="chevron-down" label={tr('Widok obok: więcej')} aria-haspopup="menu" data-action="split-view-menu" onClick={splitMenu} />}
  </>;
  const closeButton = <IconButton icon="close" label={tr('Zamknij podgląd pliku')} onClick={() => void closeFile(doc.id)} />;
  if (doc.diff) {
    return (
      <section ref={section} data-testid="file-editor" className="file-editor file-workspace-editor" aria-label={doc.relativePath} style={{ ['--file-zoom' as string]: zoom }} onKeyDownCapture={(e) => { handleZoomKey(e); }}>
        <div data-testid="file-editor-toolbar" className="file-editor-toolbar">
          <FileBreadcrumb projectName={project?.name} relativePath={doc.relativePath} fullPath={path} />
          <div className="file-editor-actions">
            {splitButton}
            {closeButton}
          </div>
        </div>
        <Suspense fallback={<Loading text={tr('Wczytywanie…')} />}>
          <GitDiffView key={doc.id} projectId={doc.projectId} {...doc.diff} finder={finder} />
        </Suspense>
      </section>
    );
  }
  const largeNotice = doc.status === 'truncated'
    ? fileLabel('largeNotice', language).replace('{shown}', formatSize(doc.text.length, language)).replace('{total}', formatSize(doc.size ?? doc.text.length, language))
    : '';
  // A remote file: "host:/path" with the host as the first crumb; a local file outside the projects: its full path.
  const crumbTitle = doc.source ? sourceTitle(doc.source, hostLabel) : path;
  const local = doc.source?.kind === 'local';
  const canOpenExternally = !!project || local;
  const conflictText = remote
    ? { save: tr('Nie zapisano: plik zmienił się na serwerze w trakcie edycji.'), changed: tr('Plik zmienił się na serwerze. Masz tu niezapisane zmiany.'), reload: tr('Wczytaj z serwera (odrzuć moje zmiany)') }
    : { save: tr('Nie zapisano: plik zmienił się na dysku w trakcie edycji.'), changed: tr('Plik zmienił się na dysku. Masz tu niezapisane zmiany.'), reload: tr('Wczytaj z dysku (odrzuć moje zmiany)') };
  // A file the editor cannot show: why (an error is in the notice above), and what can be done with it.
  const unshownText = doc.status === 'error' ? undefined
    : remote ? tr('Tego pliku nie można pokazać w edytorze (plik binarny lub za duży). Możesz go pobrać na ten komputer.')
      : doc.status === 'binary' ? tr('Ten plik jest binarny lub ma nieobsługiwane kodowanie. Otwórz go w edytorze albo menedżerze plików.') : undefined;
  const fileActions = <>
    <Button onClick={() => void retryFile(doc.id)}>{tr('Spróbuj ponownie')}</Button>
    {remote && (doc.status === 'binary' || doc.status === 'tooLarge') && <Button variant="primary" onClick={() => void downloadRemoteFile(remote.hostId, remote.path)}>{tr('Pobierz')}</Button>}
    {canOpenExternally && <Button onClick={() => window.mc.openInEditor(path)}>{tr('Otwórz w edytorze')}</Button>}
  </>;
  return (
    <section ref={section} data-testid="file-editor" className="file-editor file-workspace-editor" aria-label={doc.relativePath} style={{ ['--file-zoom' as string]: zoom }} onKeyDownCapture={(e) => { handleZoomKey(e); }}>
      <div data-testid="file-editor-toolbar" className="file-editor-toolbar">
        <FileBreadcrumb projectName={remote ? hostLabel : project?.name} relativePath={doc.relativePath} fullPath={crumbTitle} />
        <span role="status" data-testid="editor-save-status" data-state={dirty ? 'dirty' : undefined} className={`editor-save-status ${dirty ? 'dirty' : ''}`}>{doc.saving ? fileLabel('saving', language) : dirty ? `● ${fileLabel('dirty', language)}` : doc.status === 'ready' ? fileLabel('saved', language) : ''}</span>
        <div className="file-editor-actions">
          {markdown && <SegmentedControl testId="markdown-view-toggle" className="markdown-view-toggle" size="sm" ariaLabel="Markdown" value={preview ? 'preview' : 'source'}
            options={[{ value: 'preview', label: viewLabels[0] }, { value: 'source', label: viewLabels[1] }]} onChange={(view) => setFileMarkdownView(doc.id, view)} />}
          {zoom !== 1 && <Button size="sm" variant="ghost" title={tr('Przywróć rozmiar 100%')} aria-label={tr('Przywróć rozmiar 100%')} onClick={() => setFileZoom(1)}>{Math.round(zoom * 100)}%</Button>}
          {delimited && <SegmentedControl testId="markdown-view-toggle" className="markdown-view-toggle" size="sm" ariaLabel={tableLabels[0]} value={tableView ? 'table' : 'source'}
            options={[{ value: 'table', label: tableLabels[0] }, { value: 'source', label: tableLabels[1] }]} onChange={(view) => setFileDataView(doc.id, view)} />}
          {!preview && !tableView && doc.status === 'ready' && <IconButton icon="wrap" label={tr('Zawijaj wiersze')} pressed={doc.wrap} onClick={() => toggleFileWrap(doc.id)} />}
          <IconButton testId="file-save" icon="save" variant={dirty ? 'secondary' : 'ghost'} label={tr('Zapisz')} data-state={dirty ? 'dirty' : undefined} disabled={!dirty || doc.saving || doc.status !== 'ready'} onClick={() => void saveFile(doc.id)} />
          {splitButton}
          {closeButton}
        </div>
      </div>
      {remote && <RemoteLogin hostId={remote.hostId} hostLabel={hostLabel} />}
      {sudoHost && <Notice tone="info" testId="remote-notice" data-field="sudo-rights">{tr('Karty edytora otwierają pliki z uprawnieniami użytkownika SSH (bez sudo).')}</Notice>}
      {doc.error && <Notice tone="danger" testId="remote-notice"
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
        <TextDiffView disk={doc.externalText ?? ''} editor={doc.text} path={doc.source ? crumbTitle : doc.relativePath} remote={!!remote} finder={finder} />
      </Suspense>}
      {!tableView && !showDiff && doc.status === 'ready' && (preview
        ? <MarkdownPreview key={doc.id} text={doc.text} projectId={doc.projectId} path={doc.relativePath} finder={finder} />
        : <CodeEditor key={doc.id} id={doc.id} path={doc.relativePath} text={doc.text} wrap={doc.wrap} onChange={text => editFile(doc.id, text)} finder={finder} />)}
      {doc.status === 'image' && doc.view?.kind === 'image' && <ImageView src={doc.view.dataUrl} name={doc.name} size={doc.size} />}
      {doc.status === 'table' && doc.view?.kind === 'table' && <DataTable columns={doc.view.columns} types={doc.view.types} rows={doc.view.rows} finder={finder} note={`${doc.view.format.toUpperCase()} · ${doc.view.totalRows.toLocaleString(language)} ${{ en: 'rows', pl: 'wierszy', de: 'Zeilen', es: 'filas', fr: 'lignes', pt: 'linhas' }[language]} · ${doc.view.columns.length} ${{ en: 'columns', pl: 'kolumn', de: 'Spalten', es: 'columnas', fr: 'colonnes', pt: 'colunas' }[language]}${doc.view.rows.length < doc.view.totalRows ? ` · ${{ en: 'showing the first', pl: 'pokazano pierwsze', de: 'angezeigt: die ersten', es: 'mostrando las primeras', fr: 'affichage des premières', pt: 'a mostrar as primeiras' }[language]} ${doc.view.rows.length.toLocaleString(language)}` : ''}`} />}
      {doc.status === 'truncated' && !tableView && <LargeTextView key={doc.id} text={doc.text} notice={largeNotice} finder={finder} />}
      {doc.status === 'truncated' && <div className="file-editor-foot">{fileActions}</div>}
      {(doc.status === 'binary' || doc.status === 'tooLarge' || doc.status === 'error') && <EmptyState className="file-unshown" icon={doc.status === 'error' ? 'warning' : 'file'} title={doc.name} description={unshownText} actions={fileActions} />}
    </section>
  );
}
