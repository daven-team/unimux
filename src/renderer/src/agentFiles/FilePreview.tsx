/** One file in front of the page: what it is, what is in it, and what became of it. Nothing in it runs and nothing is loaded for it. */
import { useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { AgentFile, FilePreview as Preview } from '../../../shared/agentFiles';
import type { MessageKey } from '../../../shared/i18n';
import { formatBytes } from '../../../shared/sftpView';
import { failureOf, failureText } from '../agent/chatErrors';
import { usePicture } from '../agent/mediaThumb';
import { FileIcon } from '../components/FileIcon';
import { externalMarkdownUrl, isMarkdownPath, renderMarkdown } from '../components/markdown';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { useConfirm } from '../ui/ConfirmDialog';
import { Dialog } from '../ui/Dialog';
import { IconButton } from '../ui/IconButton';
import { MoreButton } from '../ui/MoreButton';
import { fileMenu, isLost, openAgentFile, revealAgentFile, showInChat } from './fileActions';
import { isMarkup } from './fileRows';
import { mediaOf, useBytesUrl } from './FileThumb';
import { useFilesUi } from './filesUi';

type Read = { of: string; preview: Preview; data?: Uint8Array } | { of: string; problem: MessageKey };

/** What `file` holds; `null` while it is read. What was read of it stays while it is read again. */
function usePreview(file: AgentFile): Exclude<Read, null> | null {
  const [read, setRead] = useState<Read | null>(null);
  useEffect(() => {
    let isShown = true;
    window.mc.agentFiles.preview(file.id).then(
      (answer) => { if (isShown) setRead(answer.ok ? { of: file.id, preview: answer.preview, data: answer.data } : { of: file.id, problem: failureText(answer) }); },
      (e: unknown) => { if (isShown) setRead({ of: file.id, problem: failureText(failureOf(e)) }); },
    );
    return () => { isShown = false; };
  }, [file.id, file.at, file.size, file.isGone]);
  return read?.of === file.id ? read : null;
}

function MediaPicture({ file }: { file: AgentFile }) {
  const { tr } = useI18n();
  const { src, problem, onError } = usePicture({ thread: file.threadId }, mediaOf(file));
  if (problem) return <p className="agent-files__note">{tr(problem)}</p>;
  return src && <img className="agent-files__picture" src={src} alt={file.name} onError={onError} />;
}

function ProjectPicture({ file, data, mime }: { file: AgentFile; data?: Uint8Array; mime?: string }) {
  const url = useBytesUrl(data, mime);
  return url && <img className="agent-files__picture" src={url} alt={file.name} />;
}

/** Markdown reads as a page, without its pictures; a link leaves the app only when it leads to the web. */
function MarkdownText({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  const follow = (e: MouseEvent) => {
    const link = (e.target as Element).closest('a');
    if (!link) return;
    e.preventDefault();
    const url = externalMarkdownUrl(link.getAttribute('href') ?? '');
    if (url) window.mc.openExternal(url);
  };
  return <div className="markdown-preview agent-files__markdown" onClick={follow} onAuxClick={follow} dangerouslySetInnerHTML={{ __html: html }} />;
}

function stateOf(file: AgentFile, { kind, original }: Preview): MessageKey[] {
  if (kind === 'gone') {
    if (file.from === 'project') return ['Nie ma go już w tym miejscu. Ktoś go przeniósł, zmienił mu nazwę albo usunął.'];
    const isThere = original === 'same' || original === 'changed';
    return [file.wasSwept ? 'unimux usunął kopię, aby zwolnić miejsce.' : 'Kopii z czatu już nie ma.', ...(isThere ? ['Oryginał nadal jest na dysku.' as const] : [])];
  }
  if (original === 'changed') return ['To wersja z czatu. Plik na dysku zmienił się od tamtej pory.'];
  return original === 'gone' ? ['To kopia z czatu. Pliku nie ma już tam, skąd pochodził.'] : [];
}

function Content({ file, read }: { file: AgentFile; read: Read | null }): ReactNode {
  const { tr } = useI18n();
  if (!read) return <div className="agent-files__blank" aria-busy="true" />;
  const icon = <span className="agent-files__large-icon" aria-hidden="true"><FileIcon name={file.name} /></span>;
  if ('problem' in read) return <div className="agent-files__blank">{icon}<p className="agent-files__note">{tr(read.problem)}</p></div>;
  const { preview, data } = read;
  if (preview.kind === 'image') return <div className="agent-files__blank">{file.from === 'project' ? <ProjectPicture file={file} data={data} mime={preview.mime} /> : <MediaPicture file={file} />}</div>;
  if (preview.kind === 'text' && preview.text) {
    return isMarkdownPath(file.name) ? <MarkdownText text={preview.text} /> : <pre className="agent-files__text">{preview.text}</pre>;
  }
  const says: MessageKey | null = preview.kind === 'gone' ? null : preview.kind === 'text' ? 'Ten plik jest pusty.' : 'Tego pliku nie da się tu pokazać. Możesz go otworzyć w jego programie.';
  return <div className="agent-files__blank">{icon}{says && <p className="agent-files__note">{tr(says)}</p>}</div>;
}

function PreviewDialog({ file, files, agent }: { file: AgentFile; files: readonly AgentFile[]; agent: string }) {
  const { tr, language } = useI18n();
  const confirm = useConfirm();
  const read = usePreview(file);
  const at = files.indexOf(file);
  const go = (step: -1 | 1) => { const next = files[at + step]; if (next) useFilesUi.setState({ shownId: next.id }); };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || (e.target as Element).closest('.ui-menu')) return;
    if (e.key === 'ArrowLeft') go(-1);
    else if (e.key === 'ArrowRight') go(1);
    else return;
    e.preventDefault();
  };
  const preview = read && 'preview' in read ? read.preview : null;
  const states = preview ? stateOf(file, preview) : [];
  if (preview?.kind === 'text' && isMarkup(file.name)) states.push('Widać sam kod, więc nic się stąd nie uruchomi.');
  if (preview?.isCut) states.push('Widać tylko początek. Całość zobaczysz po otwarciu pliku.');
  const facts = [
    preview && preview.kind !== 'gone' && formatBytes(preview.size, language),
    file.width && file.height && preview?.kind === 'image' && `${file.width} × ${file.height}`,
    new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(file.at),
    [agent, file.threadTitle].filter(Boolean).join(' · '),
  ].filter(Boolean);
  // An original that is still there opens in the place of a copy that is gone.
  const isNowhere = isLost(file) || (preview?.kind === 'gone' && preview.original !== 'same' && preview.original !== 'changed');
  return (
    <Dialog
      open size="xl" title={file.name} className="agent-files__dialog" initialFocus="dialog" testId="files-preview" onKeyDown={onKeyDown}
      onClose={() => useFilesUi.setState({ shownId: null })}
      footer={<>
        <span className="agent-files__steps">
          <IconButton icon="chevron-left" label={tr('Poprzedni plik')} disabled={at <= 0} testId="files-preview-back" onClick={() => go(-1)} />
          <IconButton icon="chevron-right" label={tr('Następny plik')} disabled={at >= files.length - 1} testId="files-preview-next" onClick={() => go(1)} />
        </span>
        <MoreButton items={fileMenu(file, confirm)} testId="files-preview-more" />
        <Button variant="ghost" testId="files-preview-chat" onClick={() => void showInChat(file)}>{tr('Pokaż w czacie')}</Button>
        <Button disabled={isNowhere} testId="files-preview-reveal" onClick={() => void revealAgentFile(file)}>{tr('Pokaż w menedżerze plików')}</Button>
        <Button variant="primary" disabled={isNowhere} testId="files-preview-open" onClick={() => void openAgentFile(file)}>{tr('Otwórz')}</Button>
      </>}
    >
      <p className="agent-files__about">{facts.map((fact, i) => <span key={i}>{fact}</span>)}</p>
      {file.path !== undefined && <p className="agent-files__path">{file.path}</p>}
      {states.length > 0 && <p className="agent-files__state" role="status" data-testid="files-preview-state">{states.map((key) => tr(key)).join(' ')}</p>}
      {/* A long text is scrolled with the keys too. */}
      <section key={file.id} className="agent-files__content" tabIndex={0} aria-label={tr('Podgląd')} data-testid="files-preview-content"><Content file={file} read={read} /></section>
    </Dialog>
  );
}

/** The preview of the file that was chosen; one that is gone from the list closes it. */
export function FilePreview({ agentName }: { agentName: (agentRef: string) => string }) {
  const shownId = useFilesUi((st) => st.shownId);
  const files = useFilesUi((st) => st.files);
  const file = files?.find(({ id }) => id === shownId);
  useEffect(() => { if (shownId !== null && files && !file) useFilesUi.setState({ shownId: null }); }, [shownId, files, file]);
  return file && <PreviewDialog file={file} files={files!} agent={agentName(file.agentRef)} />;
}
