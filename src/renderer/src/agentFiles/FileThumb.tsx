/** The small picture of a file: the picture itself where it is one, else the icon of its type. */
import { useEffect, useRef, useState } from 'react';
import type { AgentFile } from '../../../shared/agentFiles';
import type { ChatMedia } from '../../../shared/chatMedia';
import { usePicture } from '../agent/mediaThumb';
import { FileIcon } from '../components/FileIcon';
import { isPicture, mediaIdOf } from './fileRows';

/** A picture of a project has no address: it is read for its thumbnail, but not when it is this large. */
const READ_FOR_THUMB = 2 * 1024 * 1024;

export const mediaOf = (file: AgentFile): ChatMedia => ({
  id: mediaIdOf(file), name: file.name, mime: file.mime, size: file.size, width: file.width, height: file.height, kind: file.kind, sha256: '', origin: 'user',
});

function MediaThumb({ file }: { file: AgentFile }) {
  const { src, problem, onError } = usePicture({ thread: file.threadId }, mediaOf(file));
  if (problem) return <FileIcon name={file.name} />;
  return src ? <img src={src} alt="" draggable={false} decoding="async" onError={onError} /> : null;
}

/** The address of bytes that came with an answer, for as long as the caller shows them. */
export function useBytesUrl(data: Uint8Array | undefined, mime: string | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!data) return undefined;
    const made = URL.createObjectURL(new Blob([data as BlobPart], { type: mime }));
    setUrl(made);
    return () => { setUrl(null); URL.revokeObjectURL(made); };
  }, [data, mime]);
  return url;
}

/** The pictures of the projects are read one after another. */
let last: Promise<unknown> = Promise.resolve();

function ProjectThumb({ file }: { file: AgentFile }) {
  const [read, setRead] = useState<{ data?: Uint8Array; mime?: string; isNone?: true }>({});
  const isShown = useRef(true);
  useEffect(() => {
    isShown.current = true;
    const load = async () => {
      if (!isShown.current) return;
      const answer = await window.mc.agentFiles.preview(file.id).catch(() => null);
      if (!isShown.current) return;
      setRead(answer?.ok && answer.data ? { data: answer.data, mime: answer.preview.mime } : { isNone: true });
    };
    last = last.then(load);
    return () => { isShown.current = false; };
  }, [file.id, file.at, file.size]);
  const url = useBytesUrl(read.data, read.mime);
  if (read.isNone) return <FileIcon name={file.name} />;
  return url && <img src={url} alt="" draggable={false} />;
}

export function FileThumb({ file }: { file: AgentFile }) {
  if (!isPicture(file) || file.isGone) return <FileIcon name={file.name} />;
  if (file.from !== 'project') return <MediaThumb file={file} />;
  return file.size <= READ_FOR_THUMB ? <ProjectThumb file={file} /> : <FileIcon name={file.name} />;
}
