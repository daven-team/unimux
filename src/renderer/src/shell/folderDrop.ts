/** Without a project the whole work area takes a folder, in both modes. */
import type { DragEvent } from 'react';
import { addDroppedFolders } from '../components/ProjectsPanel';
import { useI18n } from '../i18n';
import { useStore } from '../store';

export function useFolderDrop(): { onDragOver?: (e: DragEvent) => void; onDrop?: (e: DragEvent) => void } {
  const { tr } = useI18n();
  const hasProject = useStore((st) => st.s.activeProjectId !== null);
  if (hasProject) return {};
  return {
    onDragOver: (e) => {
      if (!e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    },
    onDrop: (e) => {
      if (!e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      void addDroppedFolders([...e.dataTransfer.files], null, tr);
    },
  };
}
