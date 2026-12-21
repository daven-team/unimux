// A Library item (a note or a prompt) as a tab of the strip (1.0.7, prompts since 1.3.0): the item's editor with room for
// the editor and the preview side by side. The tab holds no text of its own (the item does), so it never has unsaved changes.
import { useFileStore } from '../files';
import { useShownFileId } from '../splitView';
import { LibraryEditor, useLibraryItem } from '../library/LibraryEditor';

export function NoteTabView() {
  const shownId = useShownFileId();
  const itemId = useFileStore((s) => s.documents.find((d) => d.id === shownId)?.note?.noteId) ?? '';
  const item = useLibraryItem(itemId);
  // A deleted item closes its tab (notesUi.ts); until then nothing is shown.
  if (!item) return <div className="note-tab" />;
  return <div className="note-tab"><LibraryEditor key={itemId} item={item} variant="tab" /></div>;
}
