import { useI18n } from '../i18n';
import { useEffect, useState } from 'react';
import type { ProjectFilePreview } from '../../../shared/types';
import { closeModal, useStore } from '../store';
import { fullProjectPath } from './ProjectExplorer';
import { IX } from './icons';
import { FileActionIcon, FileBreadcrumb, FileIcon } from './FileIcon';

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
    <div data-testid="dialog-file-preview" className="modal wide file-preview file-workspace-preview">
      <div className="modal-head">
        <FileIcon name={relativePath} />
        <h3 data-testid="dialog-file-preview-title" title={relativePath}>{relativePath.split('/').pop()}</h3>
        <button className="btn ghost icon" aria-label={tr("Zamknij podgląd pliku")} onClick={closeModal}><IX /></button>
      </div>
      <div data-testid="file-editor-toolbar" className="file-editor-toolbar">
        <FileBreadcrumb projectName={project.name} relativePath={relativePath} fullPath={path} />
        {preview && preview.kind !== 'error' && <span className="muted">{new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(preview.size / 1024)} KB</span>}
        {preview?.kind === 'text' && <button className={`btn ghost icon ${wrap ? 'active' : ''}`} title={tr('Zawijaj wiersze')} aria-label={tr('Zawijaj wiersze')} aria-pressed={wrap} onClick={() => setWrap((v) => !v)}><FileActionIcon kind="wrap" /></button>}
      </div>
      {!preview && <div data-testid="file-preview-message" className="file-preview-message muted">{tr("Wczytywanie pliku…")}</div>}
      {preview?.kind === 'text' && (
        <>
          {preview.truncated && <div className="preview-notice">{tr("Podgląd pierwszych 256 KB. Cały plik możesz otworzyć w edytorze.")}</div>}
          <pre data-testid="file-preview" className={`file-content ${wrap ? 'wrap' : ''}`}>{preview.text || <span className="muted">{tr("Pusty plik")}</span>}</pre>
        </>
      )}
      {preview?.kind === 'binary' && <div data-testid="file-preview-message" className="file-preview-message muted">{tr("Ten plik jest binarny lub ma nieobsługiwane kodowanie. Otwórz go w edytorze albo menedżerze plików.")}</div>}
      {preview?.kind === 'error' && <div data-testid="file-preview-message" className="file-preview-message error">{errorText(preview.message)}</div>}
      <div className="modal-foot">
        <button className="btn ghost" onClick={() => window.mc.clipboardWrite(path)}>{tr("Kopiuj ścieżkę")}</button>
        <span style={{ flex: 1 }} />
        <button className="btn" onClick={() => window.mc.revealPath(path)}>{tr("Pokaż w menedżerze plików")}</button>
        <button className="btn white" onClick={() => window.mc.openInEditor(path)}>{tr("Otwórz w edytorze")}</button>
      </div>
    </div>
  );
}
