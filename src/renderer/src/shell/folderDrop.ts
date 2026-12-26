/** The places that ask for a folder take a dropped one, in both modes; files dropped there open as everywhere. */
import type { DragEvent } from 'react';
import { addProjectFolder } from '../actions';
import { isFileDrag, openFileDrop, readFileDrop } from '../fileDrop';
import { useStore } from '../store';

/** For the empty place itself, never for an area with other views in it: they have drops of their own. */
export function useFolderDrop(): { onDragOver?: (e: DragEvent) => void; onDrop?: (e: DragEvent) => void } {
  const hasProject = useStore((st) => st.s.activeProjectId !== null);
  if (hasProject) return {};
  return {
    onDragOver: (e) => {
      if (!isFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    },
    onDrop: (e) => {
      const drop = readFileDrop(e.dataTransfer);
      if (!drop) return;
      e.preventDefault();
      void openFileDrop(drop, false, addProjectFolder);
    },
  };
}
