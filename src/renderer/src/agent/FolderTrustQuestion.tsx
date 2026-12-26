/** What the user is asked before agents run in a folder: which folder, what it allows, and the files in it that make it matter. */
import type { UntrustedFolder } from '../../../shared/chat';
import { visibleText } from '../dashboard/scriptText';
import { useI18n } from '../i18n';
import './folderTrust.css';

export function FolderTrustQuestion({ folder }: { folder: UntrustedFolder }) {
  const { tr } = useI18n();
  return (
    <div className="folder-trust">
      <code className="folder-trust__path" data-testid="folder-trust-path">{visibleText(folder.path)}</code>
      <div>{tr('Agenci będą mogli uruchamiać programy zapisane w plikach tego folderu.')}</div>
      {folder.files.length > 0 && (
        <ul className="folder-trust__files" data-testid="folder-trust-files" aria-label={tr('Takie pliki w tym folderze:')}>
          {folder.files.map((file) => <li key={file}><code>{visibleText(file)}</code></li>)}
        </ul>
      )}
    </div>
  );
}
