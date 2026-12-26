/** What a drag of files carries, for every window that takes files. */
import { fileDragSource } from '../../shared/fileDrop';
import { parsePathPayload, PATH_MIME } from '../../shared/pathDrop';

/** What a drop carried, read while the event lasts (the DataTransfer is empty once the handler returns). */
export type FileDrop = { source: 'tree'; raw: string } | { source: 'os'; files: File[]; isPaste?: true };

/** True for a drag of files (Files tree or system file manager); usable during dragover. */
export const isFileDrag = (dataTransfer: DataTransfer): boolean => fileDragSource(dataTransfer.types) !== null;

export function readFileDrop(dataTransfer: DataTransfer): FileDrop | null {
  const source = fileDragSource(dataTransfer.types);
  if (source === 'tree') return { source, raw: dataTransfer.getData(PATH_MIME) };
  if (source === 'os' && dataTransfer.files.length) return { source, files: [...dataTransfer.files] };
  return null;
}

/** Validated items of a drag payload (the raw string comes from the DOM and is untrusted). */
export const readDroppedPaths = (raw: string) => parsePathPayload(raw, window.mc.platform);
