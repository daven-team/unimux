/** Settings, page "Zaufane foldery": the folders the user trusts, each with a way to take that back. */
import { useEffect, useState } from 'react';
import { SettingsGroup } from '../components/SettingRow';
import { visibleText } from '../dashboard/scriptText';
import { errorText, tr as say, useI18n } from '../i18n';
import { toast } from '../store';
import { EmptyState, IconButton, Skeleton } from '../ui';
import { chatError } from './chatCall';
import { failureOf } from './chatErrors';
import './folderTrust.css';

export function TrustedFoldersPage() {
  const { tr } = useI18n();
  const [folders, setFolders] = useState<readonly string[] | null>(null);

  useEffect(() => {
    let isShown = true;
    window.mc.chat.trustedFolders().then(
      (list) => { if (isShown) setFolders(list); },
      (e) => {
        toast(errorText(failureOf(e).message ?? ''), 'error');
        if (isShown) setFolders([]);
      },
    );
    return () => { isShown = false; };
  }, []);

  async function remove(path: string): Promise<void> {
    const error = await chatError(() => window.mc.chat.distrustFolder(path));
    if (error !== null) return toast(say('Nie udało się zapisać zaufanych folderów: {error}', { error: errorText(error) }), 'error');
    setFolders((all) => all && all.filter((f) => f !== path));
  }

  if (folders === null) return <Skeleton lines={3} />;
  if (folders.length === 0) return <EmptyState icon="folder" title={tr('Brak zaufanych folderów')} />;
  return (
    <SettingsGroup>
      {folders.map((path) => (
        <div key={path} className="setting-entry" data-testid="trusted-folder">
          <code>{visibleText(path)}</code>
          <IconButton icon="trash" size="sm" label={tr('Przestań ufać folderowi {path}', { path })} onClick={() => void remove(path)} />
        </div>
      ))}
    </SettingsGroup>
  );
}
