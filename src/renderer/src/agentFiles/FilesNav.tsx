/** Where to look: everything, the last days, the folders of the user and the agents. In a narrow page it is one choice in the head. */
import type { FolderList } from '../../../shared/agentFiles';
import { AgentAvatar } from '../agent/AgentAvatar';
import { useAgent } from '../agent/useAgent';
import { useI18n } from '../i18n';
import { useConfirm } from '../ui/ConfirmDialog';
import { cx } from '../ui/cx';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { Item } from '../ui/Item';
import { MoreButton } from '../ui/MoreButton';
import { Select } from '../ui/Select';
import type { IconName } from '../ui/types';
import { folderMenu, newFolder } from './fileActions';
import { folderRows, placeKey, placeOfKey, type FilesPlace, type FolderRow } from './fileRows';
import { showPlace, useFilesUi } from './filesUi';

const FIXED = [
  { kind: 'all', label: 'Wszystkie pliki', icon: 'file' },
  { kind: 'recent', label: 'Ostatnie', icon: 'history' },
] as const;

function PlaceRow({ place, icon, label, count }: { place: FilesPlace; icon: IconName; label: string; count?: number }) {
  const isChosen = useFilesUi((st) => placeKey(st.place) === placeKey(place));
  return <Item media={<Icon name={icon} size={16} />} title={label} meta={count} selected={isChosen} testId={`files-place-${placeKey(place)}`} onClick={() => showPlace(place)} />;
}

function FolderPlace({ row: { folder, depth }, count }: { row: FolderRow; count: number }) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const isChosen = useFilesUi((st) => st.place.kind === 'folder' && st.place.id === folder.id);
  return (
    <div className={cx(depth > 0 && 'agent-files__inside', depth > 1 && 'agent-files__inside--deep')}>
      <Item
        media={<Icon name="folder" size={16} />} title={folder.name} meta={count || undefined} selected={isChosen} swapsMeta testId={`files-place-folder:${folder.id}`}
        onClick={() => showPlace({ kind: 'folder', id: folder.id })}
        actions={<MoreButton size="sm" label={tr('Folder {name}, więcej', { name: folder.name })} items={folderMenu(folder, depth, confirm)} testId={`files-folder-more-${folder.id}`} />}
      />
    </div>
  );
}

function AgentPlace({ agentRef, name, count }: { agentRef: string; name: string; count: number }) {
  const agent = useAgent(agentRef);
  const isChosen = useFilesUi((st) => st.place.kind === 'agent' && st.place.id === agentRef);
  return <Item media={<AgentAvatar agent={agent} size="xs" />} title={name} meta={count || undefined} selected={isChosen} testId={`files-place-agent:${agentRef}`} onClick={() => showPlace({ kind: 'agent', id: agentRef })} />;
}

export interface FilesNavProps { list: FolderList; agents: readonly { ref: string; name: string }[] }

export function FilesNav({ list, agents }: FilesNavProps) {
  const { tr, language } = useI18n();
  const folders = folderRows(list.folders, language);
  return (
    <nav className="agent-files__nav" aria-label={tr('Miejsce')} data-testid="files-nav">
      {FIXED.map(({ kind, label, icon }) => <PlaceRow key={kind} place={{ kind }} icon={icon} label={tr(label)} count={kind === 'all' ? list.total : undefined} />)}
      <div className="agent-files__nav-head">
        <h2>{tr('Foldery')}</h2>
        <IconButton icon="plus" size="sm" label={tr('Nowy folder')} testId="files-new-folder" onClick={() => void newFolder()} />
      </div>
      {folders.map((row) => <FolderPlace key={row.folder.id} row={row} count={list.counts[row.folder.id] ?? 0} />)}
      {folders.length > 0 && <PlaceRow place={{ kind: 'loose' }} icon="folder" label={tr('Poza folderem')} count={list.loose} />}
      {agents.length > 0 && <div className="agent-files__nav-head"><h2>{tr('Agenci')}</h2></div>}
      {agents.map(({ ref, name }) => <AgentPlace key={ref} agentRef={ref} name={name} count={list.agents[ref] ?? 0} />)}
    </nav>
  );
}

export function PlaceSelect({ list, agents }: FilesNavProps) {
  const { tr, language } = useI18n();
  const place = useFilesUi((st) => placeKey(st.place));
  const folders = folderRows(list.folders, language);
  return (
    <Select className="agent-files__place" value={place} aria-label={tr('Miejsce')} testId="files-place" onChange={(e) => showPlace(placeOfKey(e.target.value))}>
      {FIXED.map(({ kind, label }) => <option key={kind} value={kind}>{tr(label)}</option>)}
      {folders.length > 0 && (
        <optgroup label={tr('Foldery')}>
          {folders.map(({ folder, path }) => <option key={folder.id} value={`folder:${folder.id}`}>{path}</option>)}
          <option value="loose">{tr('Poza folderem')}</option>
        </optgroup>
      )}
      {agents.length > 0 && <optgroup label={tr('Agenci')}>{agents.map(({ ref, name }) => <option key={ref} value={`agent:${ref}`}>{name}</option>)}</optgroup>}
    </Select>
  );
}
