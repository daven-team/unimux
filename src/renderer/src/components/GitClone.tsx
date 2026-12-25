// "Clone a repository" of the Git panel (Cursor's "Clone Repository"): a small dialog with the address and, for a new project,
// the folder it goes into. `here` clones into the folder of a project that has no repository yet (GitSetup); `new` clones into
// a new folder the user picks and adds it as a project ("..." menu of the panel). Main checks the address and runs git clone.
import { useEffect, useRef, useState } from 'react';
import { cloneFolderName, INVALID_CLONE_URL, isCloneUrl, isSafeFolderName } from '../../../shared/git';
import { gitErrorText } from '../../../shared/gitSummary';
import { useI18n } from '../i18n';
import { toast } from '../store';
import { addProjectFolder } from '../actions';
import { refreshGitProbe } from '../git/gitProbe';
import { Button, Callout, Dialog, Field, Input, Spinner } from '../ui';
import './gitPanel.css';

export type CloneTarget = { kind: 'here'; projectId: string; projectName: string } | { kind: 'new' };

export function GitCloneDialog({ target, onClose }: { target: CloneTarget; onClose(): void }) {
  const { tr, errorText } = useI18n();
  const [url, setUrl] = useState('');
  const [parent, setParent] = useState<string | null>(null);
  const [name, setName] = useState('');
  /** The user typed a folder name: it no longer follows the address. */
  const [nameEdited, setNameEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const urlInput = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const trimmed = url.trim();
  const validUrl = isCloneUrl(trimmed);
  const folder = nameEdited ? name : validUrl ? cloneFolderName(trimmed) : '';
  const sep = window.mc.platform === 'win32' ? '\\' : '/';
  const destination = parent && folder ? `${parent.replace(/[\\/]+$/, '')}${sep}${folder}` : null;
  const ready = !busy && validUrl && (target.kind === 'here' || (!!parent && isSafeFolderName(folder)));

  const pickParent = async () => {
    const picked = await window.mc.pickFolder();
    if (picked && alive.current) setParent(picked);
  };

  const clone = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const result = await window.mc.git.clone(target.kind === 'here' ? { url: trimmed, projectId: target.projectId } : { url: trimmed, parent: parent!, name: folder });
      if (!result.ok) { if (alive.current) setError(result.error); return; }
      toast(tr('Repozytorium zostało sklonowane.'));
      if (target.kind === 'here') void refreshGitProbe(target.projectId);
      else addProjectFolder(result.data.path);
      onClose();
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onEnter = (e: React.KeyboardEvent) => { if (e.key === 'Enter') void clone(); };
  const title = target.kind === 'here' ? tr('Sklonuj repozytorium tutaj') : tr('Klonuj repozytorium');

  return (
    <Dialog
      open onClose={onClose} title={title} testId="dialog-git-clone" initialFocus={urlInput}
      // A clone that runs keeps its dialog: it says how it ended.
      dismissable={!busy}
      footer={<>
        <Button testId="dialog-git-clone-cancel" disabled={busy} onClick={onClose}>{tr('Anuluj')}</Button>
        <Button variant="primary" testId="dialog-git-clone-ok" loading={busy} disabled={!ready} onClick={() => void clone()}>{tr('Klonuj')}</Button>
      </>}
    >
      <div className="git-clone">
        {target.kind === 'here' && <p className="git-clone-lead">{tr('Repozytorium trafi do folderu projektu „{name}”. Folder musi być pusty.', { name: target.projectName })}</p>}
        <Field label={tr('Adres repozytorium')} htmlFor="git-clone-url" error={trimmed && !validUrl ? tr(INVALID_CLONE_URL) : null}>
          <Input
            ref={urlInput} testId="git-clone-url" className="git-clone-mono" maxLength={2000} value={url} disabled={busy}
            placeholder="https://github.com/owner/repo.git" onChange={(value) => { setUrl(value); setError(null); }} onKeyDown={onEnter}
          />
        </Field>
        {target.kind === 'new' && <>
          <div className="git-clone-parent">
            <Field label={tr('Folder nadrzędny')}>
              <Input readOnly value={parent ?? ''} onChange={() => undefined} placeholder={tr('Nie wybrano folderu')} title={parent ?? undefined} disabled={busy} />
            </Field>
            <Button disabled={busy} onClick={() => void pickParent()}>{tr('Wybierz…')}</Button>
          </div>
          <Field label={tr('Nazwa folderu')} htmlFor="git-clone-name" hint={destination ? tr('Repozytorium trafi do: {path}', { path: destination }) : undefined}>
            <Input
              className="git-clone-mono" maxLength={100} value={folder} disabled={busy} invalid={!!folder && !isSafeFolderName(folder)}
              onChange={(value) => { setName(value); setNameEdited(true); setError(null); }} onKeyDown={onEnter}
            />
          </Field>
        </>}
        {busy && <div className="git-clone-progress" role="status"><Spinner />{tr('Klonowanie…')}</div>}
        {error && <Callout tone="danger"><span className="git-error-text">{gitErrorText(errorText(error))}</span></Callout>}
      </div>
    </Dialog>
  );
}
