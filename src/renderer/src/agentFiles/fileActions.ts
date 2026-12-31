/** What the user does with a file or a folder of the page Files. The service knows each by its id; no path leaves the page. */
import type { AgentFile, FileFolder } from '../../../shared/agentFiles';
import type { ChatResult } from '../../../shared/chat';
import type { MessageKey } from '../../../shared/i18n';
import { formatBytes } from '../../../shared/sftpView';
import { chatFailure } from '../agent/chatCall';
import { failureText } from '../agent/chatErrors';
import { openThread } from '../agent/agentUi';
import { getThread, initThreadIndex } from '../agent/threadIndex';
import { chosenLanguage, tr } from '../i18n';
import { setAppMode } from '../shell/appModeActions';
import { leaveMainViews } from '../shell/railView';
import { getS, toast } from '../store';
import type { ConfirmOptions } from '../ui/ConfirmDialog';
import type { MenuItem } from '../ui/types';
import { folderRows, mediaIdOf } from './fileRows';
import { change, useFilesUi } from './filesUi';
import { askFolderName } from './folderName';

type Confirm = (options: ConfirmOptions) => Promise<boolean>;

async function done<T extends object>(call: () => Promise<ChatResult<T>>): Promise<T | null> {
  let answer: T | null = null;
  const failure = await chatFailure(async () => {
    const result = await call();
    if (result.ok) answer = result;
    return result;
  });
  if (failure) toast(tr(failureText(failure)), 'error');
  return answer;
}

const told = (problem: MessageKey | null): boolean => {
  if (problem) toast(tr(problem), 'error');
  return problem === null;
};

/** Whether nothing of it is left that a program could open. */
export const isLost = ({ isGone, from, path }: AgentFile): boolean => isGone === true && (from === 'project' || path === undefined);

export async function openAgentFile(file: AgentFile): Promise<void> {
  const answer = await done(() => window.mc.agentFiles.open(file.id));
  if (answer?.revealed) toast(tr('Ten plik może coś uruchomić, więc unimux tylko pokazał go w folderze.'));
  else if (answer?.isCopy) toast(tr('Otwarto kopię z czatu, bo oryginał się zmienił albo go nie ma.'));
}

export async function revealAgentFile(file: AgentFile): Promise<void> {
  const answer = await done(() => window.mc.agentFiles.reveal(file.id));
  if (answer?.isCopy) toast(tr('To kopia z czatu, bo oryginał się zmienił albo go nie ma.'));
}

async function saveAgentFile(file: AgentFile): Promise<void> {
  const answer = await done(() => window.mc.chat.media.saveAs(file.threadId, mediaIdOf(file)));
  if (answer?.saved) toast(tr('Zapisano'));
}

export async function showInChat({ threadId }: AgentFile): Promise<void> {
  try { await initThreadIndex(); } catch { return toast(tr('Nie udało się wczytać czatów'), 'error'); }
  const thread = getThread(threadId);
  if (!thread) return toast(tr('Tego czatu już nie ma.'), 'error');
  if (!getS().projects.some(({ id }) => id === thread.projectId)) return toast(tr('Projektu tego agenta nie ma już w unimuxie'), 'error');
  setAppMode('agent');
  leaveMainViews();
  openThread(threadId);
}

export async function moveFile(file: AgentFile, folderId: string | null): Promise<void> {
  told(await change(() => window.mc.agentFiles.move([file.id], folderId)));
}

/** Takes a file off the list. The copy of a chat goes from the disk, so that asks first; a file of a project stays where it is. */
export async function forgetFile(file: AgentFile, confirm: Confirm): Promise<void> {
  const { name, size, threadTitle: chat, path, isGone } = file;
  if (file.from === 'project') {
    if (told(await change(() => window.mc.agentFiles.forget([file.id])))) toast(tr('Usunięto z listy. Plik w projekcie został.'));
    return;
  }
  const message = isGone ? tr('Kopii już nie ma, więc zniknie tylko wpis na liście.') : [
    tr('Z dysku zniknie kopia ({size}), którą unimux trzyma dla czatu „{chat}”. Czat pokaże w tym miejscu, że plik usunięto.', { size: formatBytes(size, chosenLanguage()), chat }),
    path === undefined ? tr('To jedyna kopia, którą zna unimux. Tego nie da się cofnąć.') : tr('Oryginału unimux nie ruszy: {path}', { path }),
  ].join('\n\n');
  if (await confirm({ title: tr('Usunąć plik {name}?', { name }), message, confirmLabel: tr('Usuń'), tone: 'danger', cautious: true })) told(await change(() => window.mc.agentFiles.forget([file.id])));
}

/** Asks for a name and makes a folder, with `file` in it at once. */
export async function newFolder(parentId?: string, file?: AgentFile): Promise<void> {
  const folder = await askFolderName({ parentId });
  if (folder && file) await moveFile(file, folder.id);
}

export function folderMenu(folder: FileFolder, depth: number, confirm: Confirm): MenuItem[] {
  const remove = async () => {
    const isSure = await confirm({
      title: tr('Usunąć folder {name}?', { name: folder.name }),
      message: tr('Zniknie też to, co jest w nim podzielone na foldery. Same pliki zostaną na liście, poza folderem.'),
      confirmLabel: tr('Usuń'), tone: 'danger', cautious: true,
    });
    if (isSure) told(await change(() => window.mc.agentFiles.removeFolder(folder.id)));
  };
  return [
    ...(depth < 2 ? [{ id: 'inside', label: tr('Nowy folder w środku'), icon: 'folder-plus' as const, testId: 'files-folder-inside', onSelect: () => void newFolder(folder.id) }] : []),
    { id: 'rename', label: tr('Zmień nazwę'), icon: 'edit', testId: 'files-folder-rename', onSelect: () => void askFolderName({ folder }) },
    { separator: true },
    { id: 'remove', label: tr('Usuń folder'), icon: 'trash', danger: true, testId: 'files-folder-remove', onSelect: () => void remove() },
  ];
}

export function fileMenu(file: AgentFile, confirm: Confirm): MenuItem[] {
  const isOfProject = file.from === 'project';
  const folders = folderRows(useFilesUi.getState().folders?.folders ?? [], chosenLanguage());
  const path = file.path;
  return [
    { id: 'open', label: tr('Otwórz'), icon: 'external', disabled: isLost(file), testId: 'files-menu-open', onSelect: () => void openAgentFile(file) },
    { id: 'reveal', label: tr('Pokaż w menedżerze plików'), icon: 'folder', disabled: isLost(file), testId: 'files-menu-reveal', onSelect: () => void revealAgentFile(file) },
    ...(isOfProject ? [] : [{ id: 'save', label: tr('Zapisz jako…'), icon: 'save' as const, disabled: file.isGone, testId: 'files-menu-save', onSelect: () => void saveAgentFile(file) }]),
    ...(path === undefined ? [] : [{ id: 'path', label: tr('Kopiuj ścieżkę'), icon: 'copy' as const, testId: 'files-menu-path', onSelect: () => { window.mc.clipboardWrite(path); toast(tr('Skopiowano')); } }]),
    { separator: true },
    { id: 'chat', label: tr('Pokaż w czacie'), icon: 'arrow-right', testId: 'files-menu-chat', onSelect: () => void showInChat(file) },
    {
      id: 'move', label: tr('Przenieś do folderu'), icon: 'folder-plus', testId: 'files-menu-move',
      submenu: [
        ...folders.map(({ folder, depth }): MenuItem => ({ id: folder.id, label: `${'\u2003'.repeat(depth)}${folder.name}`, checked: file.folderId === folder.id, testId: `files-menu-to-${folder.id}`, onSelect: () => void moveFile(file, folder.id) })),
        ...(folders.length > 0 ? [{ separator: true as const }] : []),
        { id: 'new', label: tr('Nowy folder'), icon: 'folder-plus', testId: 'files-menu-new-folder', onSelect: () => void newFolder(undefined, file) },
        ...(file.folderId === undefined ? [] : [{ id: 'out', label: tr('Wyjmij z folderu'), testId: 'files-menu-out', onSelect: () => void moveFile(file, null) }]),
      ],
    },
    { separator: true },
    { id: 'remove', label: isOfProject ? tr('Usuń z listy') : tr('Usuń'), icon: isOfProject ? 'close' : 'trash', danger: !isOfProject, testId: 'files-menu-remove', onSelect: () => void forgetFile(file, confirm) },
  ];
}
