/** The page Files (1.3.1): every picture and file that the user gave the agents and got from them, over all chats and per agent. */
import { useEffect, useRef } from 'react';
import { useAgentNames } from '../catalog/useAgentNames';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { useConfirm } from '../ui/ConfirmDialog';
import { EmptyState } from '../ui/EmptyState';
import { PageFrame, type PageState } from '../ui/PageFrame';
import { SearchField } from '../ui/SearchField';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Select } from '../ui/Select';
import type { MenuItem } from '../ui/types';
import { folderMenu, newFolder } from './fileActions';
import { FileList } from './FileList';
import { FilePreview } from './FilePreview';
import { folderRows, placeKey } from './fileRows';
import { FilesNav, PlaceSelect } from './FilesNav';
import { ask, readFiles, setLayout, useFilesReader, useFilesUi } from './filesUi';
import { FolderNameHost } from './folderName';
import './agentFiles.css';

/** What the list has beside its files: how many there are, and what it leaves out by itself. */
function Remarks() {
  const { tr } = useI18n();
  const { text, total, hidden, all } = useFilesUi();
  const isHiding = hidden > 0 && !all;
  if (!text.trim() && !isHiding) return null;
  return (
    <div className="agent-files__remarks">
      {text.trim() && <p role="status">{tr('Znalezione pliki: {count}', { count: total })}</p>}
      {isHiding && <p>{tr('Ukryte: {count}. To kod i pliki, które agent tylko oglądał.', { count: hidden })} <Button variant="link" testId="files-show-all" onClick={() => ask({ all: true })}>{tr('Pokaż wszystko')}</Button></p>}
    </div>
  );
}

export default function AgentFilesPage() {
  const { tr, language } = useI18n();
  const confirm = useConfirm();
  useFilesReader();
  const { place, from, text, all, byName, layout, files, folders, failure } = useFilesUi();
  const refs = Object.keys(folders?.agents ?? {});
  // One that was asked for by name is there also while it has no files.
  if (folders && place.kind === 'agent' && !refs.includes(place.id)) refs.push(place.id);
  const nameOf = useAgentNames(refs);
  const agents = refs.map((ref) => ({ ref, name: nameOf(ref) })).sort((a, b) => a.name.localeCompare(b.name, language));

  // Another place or another question starts at the top.
  const page = useRef<HTMLElement>(null);
  const asked = JSON.stringify([placeKey(place), from, text, all, byName]);
  const before = useRef(asked);
  useEffect(() => {
    if (before.current === asked) return;
    before.current = asked;
    page.current?.parentElement?.scrollTo?.({ top: 0 });
  }, [asked]);

  const hasNothing = folders !== null && files !== null && files.length === 0 && folders.total === 0 && folders.folders.length === 0 && !all && !text && from === null && place.kind === 'all' && !useFilesUi.getState().hidden;
  const state: PageState | null = failure !== null && files === null ? { kind: 'error', onRetry: () => void readFiles(), raw: failure }
    : files === null || folders === null ? { kind: 'loading' }
      : hasNothing ? { kind: 'empty', title: tr('Nie ma tu jeszcze plików'), text: tr('Tu znajdziesz pliki, które wysyłasz agentom, i te, które od nich dostajesz.') }
        : null;
  const chosen = place.kind === 'folder' && folders ? folderRows(folders.folders, language).find(({ folder }) => folder.id === place.id) : undefined;
  const more: MenuItem[] = [
    { id: 'all', label: tr('Pokazuj też kod i to, co agent tylko oglądał'), checked: all, testId: 'files-all', onSelect: () => ask({ all: !all }) },
    { separator: true },
    { id: 'folder', label: tr('Nowy folder'), icon: 'folder-plus', testId: 'files-more-new-folder', onSelect: () => void newFolder() },
    // In a narrow page the folders have no menu of their own.
    ...(chosen ? [{ separator: true as const }, { header: chosen.folder.name }, ...folderMenu(chosen.folder, chosen.depth, confirm)] : []),
  ];
  return (
    <PageFrame ref={page} title={tr('Pliki agentów')} className="agent-files" testId="agent-files" state={state} more={state ? undefined : more} moreTestId="files-more">
      {files && folders && <>
        <div className="agent-files__columns">
          <FilesNav list={folders} agents={agents} />
          <div className="agent-files__main">
            <div className="agent-files__bar">
              <PlaceSelect list={folders} agents={agents} />
              <SearchField className="agent-files__search" value={text} placeholder={tr('Szukaj po nazwie pliku lub czatu')} aria-label={tr('Szukaj po nazwie pliku lub czatu')} testId="files-search" onChange={(value) => ask({ text: value })} />
              <Select value={from ?? ''} aria-label={tr('Skąd są pliki')} testId="files-from" onChange={(e) => ask({ from: (e.target.value || null) as typeof from })}>
                <option value="">{tr('Skądkolwiek')}</option>
                <option value="user">{tr('Od Ciebie')}</option>
                <option value="agent">{tr('Od agenta')}</option>
                <option value="project">{tr('W projekcie')}</option>
              </Select>
              <Select value={byName ? 'name' : 'time'} aria-label={tr('Kolejność')} testId="files-order" onChange={(e) => ask({ byName: e.target.value === 'name' })}>
                <option value="time">{tr('Najnowsze')}</option>
                <option value="name">{tr('Według nazwy')}</option>
              </Select>
              <SegmentedControl isIconOnly value={layout} ariaLabel={tr('Widok')} testId="files-layout" onChange={setLayout} options={[{ value: 'list', label: tr('Lista'), icon: 'log' }, { value: 'grid', label: tr('Siatka'), icon: 'grid' }]} />
            </div>
            <Remarks />
            {files.length > 0 ? <FileList files={files} agentName={nameOf} /> : <EmptyState title={text || from ? tr('Nic nie pasuje') : tr('Nie ma tu plików')} testId="files-none" />}
          </div>
        </div>
        <FilePreview agentName={nameOf} />
        <FolderNameHost />
      </>}
    </PageFrame>
  );
}
