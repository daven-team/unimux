/** Putting a chat away asks nothing: for a moment one click brings it back. */
import { tr } from '../i18n';
import { toast } from '../ui/Toast';

export const UNDO_MS = 8000;

export const offerUndo = (undo: () => void): void => {
  toast({ tone: 'neutral', text: tr('Zarchiwizowano'), action: { label: tr('Cofnij'), onClick: undo }, durationMs: UNDO_MS });
};
