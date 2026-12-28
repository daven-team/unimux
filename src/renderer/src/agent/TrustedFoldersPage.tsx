/** Settings, page "Zaufane foldery": the folders the user trusts, each with a way to take that back. */
import { visibleText } from '../dashboard/scriptText';
import { errorText, tr as say, useI18n } from '../i18n';
import { EntryList } from '../settings/EntryList';
import { toast } from '../store';
import { Skeleton } from '../ui';
import { Problem } from '../ui/Problem';
import { chatError } from './chatCall';
import { useTrustedFolders } from './useServiceList';

export function TrustedFoldersPage() {
  const { tr } = useI18n();
  const { list: folders, isFailed, read } = useTrustedFolders();

  async function remove(path: string): Promise<void> {
    const error = await chatError(() => window.mc.chat.distrustFolder(path));
    if (error !== null) toast(say('Nie udało się zapisać zaufanych folderów: {error}', { error: errorText(error) }), 'error');
    else read();
  }

  if (isFailed) return <Problem action={{ label: tr('Spróbuj ponownie'), onClick: read }}>{tr('Nie udało się wczytać tego widoku.')}</Problem>;
  if (folders === null) return <Skeleton lines={3} />;
  return (
    <EntryList entries={folders} testId="trusted-folder" empty={{ icon: 'folder', title: tr('Brak zaufanych folderów') }}
      removeLabel={(path) => tr('Przestań ufać folderowi {path}', { path })} onRemove={(path) => void remove(path)}>
      {(path) => <code>{visibleText(path)}</code>}
    </EntryList>
  );
}
