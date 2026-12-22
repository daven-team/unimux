import { useI18n } from '../i18n';
import { useEffect, useState } from 'react';
import type { ProjectFilePreview } from '../../../shared/types';
import { closeModal, useStore } from '../store';
import { Button, Dialog, IconButton, Spinner } from '../ui';
import { fullProjectPath } from './ProjectExplorer';
import { FileBreadcrumb } from './FileIcon';
import './file-workspace.css';

export function FilePreview({ projectId, relativePath }: { projectId: string; relativePath: string }) {
  const { tr, language, errorText } = useI18n();
  const project = useStore((st) => st.s.projects.find((p) => p.id === projectId));
  const [preview, setPreview] = useState<ProjectFilePreview | null>(null);
  const [wrap, setWrap] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setPreview(null);
    window.mc.readProjectFile(projectId, relativePath)
      .then((value) => { if (!cancelled) setPreview(value); })
      .catch(() => { if (!cancelled) setPreview({ kind: 'error', message: 'Nie udało się wczytać pliku.' }); });
    return () => { cancelled = true; };
  }, [projectId, project?.path, relativePath]);
  if (!project) return null;
  const path = fullProjectPath(project.path, relativePath);
  return (
    <Dialog
      open
      onClose={closeModal}
      size="xl"
      title={relativePath.split('/').pop() ?? relativePath}
      testId="dialog-file-preview"
      className="file-workspace-preview"
      footer={<>
        <Button variant="ghost" className="file-preview-copy" onClick={() => window.mc.clipboardWrite(path)}>{tr("Kopiuj ścieżkę")}</Button>
        <Button onClick={() => window.mc.revealPath(path)}>{tr("Pokaż w menedżerze plików")}</Button>
        <Button variant="primary" onClick={() => window.mc.openInEditor(path)}>{tr("Otwórz w edytorze")}</Button>
      </>}
    >
      <div data-testid="file-editor-toolbar" className="file-editor-toolbar">
        <FileBreadcrumb projectName={project.name} relativePath={relativePath} fullPath={path} />
        {preview && preview.kind !== 'error' && <span>{new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(preview.size / 1024)} KB</span>}
        {preview?.kind === 'text' && <IconButton icon="wrap" label={tr('Zawijaj wiersze')} pressed={wrap} onClick={() => setWrap((v) => !v)} />}
      </div>
      {!preview && <div data-testid="file-preview-message" className="file-preview-message"><Spinner /><span>{tr("Wczytywanie pliku…")}</span></div>}
      {preview?.kind === 'text' && (
        <>
          {preview.truncated && <div className="preview-notice">{tr("Podgląd pierwszych 256 KB. Cały plik możesz otworzyć w edytorze.")}</div>}
          <pre data-testid="file-preview" className={`file-content ${wrap ? 'wrap' : ''}`} tabIndex={0}>{preview.text || <span className="file-content-empty">{tr("Pusty plik")}</span>}</pre>
        </>
      )}
      {preview?.kind === 'binary' && <div data-testid="file-preview-message" className="file-preview-message">{tr("Ten plik jest binarny lub ma nieobsługiwane kodowanie. Otwórz go w edytorze albo menedżerze plików.")}</div>}
      {preview?.kind === 'error' && <div data-testid="file-preview-message" className="file-preview-message is-error">{errorText(preview.message)}</div>}
    </Dialog>
  );
}
