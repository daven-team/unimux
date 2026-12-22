/** Settings > Agenci: the folders the user trusts, each with a way to take that back. */
import { useEffect, useState } from 'react';
import { SettingsRowSection } from '../components/SettingRow';
import { visibleText } from '../dashboard/scriptText';
import { errorText, tr as say, useI18n } from '../i18n';
import { toast } from '../store';
import { IconButton } from '../ui';
import { chatError } from './chatCall';
import { failureOf } from './chatErrors';
import './folderTrust.css';

export function TrustedFoldersRow() {
  const { tr } = useI18n();
  const [folders, setFolders] = useState<readonly string[] | null>(null);

  useEffect(() => {
    let isShown = true;
    window.mc.chat.trustedFolders().then(
      (list) => { if (isShown) setFolders(list); },
      (e) => toast(errorText(failureOf(e).message ?? ''), 'error'),
    );
    return () => { isShown = false; };
  }, []);

  async function remove(path: string): Promise<void> {
    const error = await chatError(() => window.mc.chat.distrustFolder(path));
    if (error !== null) return toast(say('Nie udało się zapisać zaufanych folderów: {error}', { error: errorText(error) }), 'error');
    setFolders((all) => all && all.filter((f) => f !== path));
  }

  return (
    <SettingsRowSection rowId="trustedFolders" className="setting-row">
      <div className="setting-copy">
        <label id="settings-trustedFolders">{tr('Zaufane foldery')}</label>
        <div className="setting-hint">{tr('Agenci w trybie Agent działają w tych folderach i w tym, co jest w środku, bez pytania o zaufanie. Foldery zaufane w Claude Code lub Codex też się liczą, ale nie ma ich na tej liście.')}</div>
        {folders && (folders.length === 0 ? <div className="setting-hint">{tr('Żaden folder nie został jeszcze zaufany.')}</div> : (
          <div className="trusted-folders" role="group" aria-labelledby="settings-trustedFolders">
            {folders.map((path) => (
              <div key={path} className="trusted-folders__row" data-testid="trusted-folder">
                <code>{visibleText(path)}</code>
                <IconButton icon="trash" size="sm" label={tr('Przestań ufać folderowi {path}', { path })} onClick={() => void remove(path)} />
              </div>
            ))}
          </div>
        ))}
      </div>
    </SettingsRowSection>
  );
}
