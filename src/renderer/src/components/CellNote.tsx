import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import type { IconName } from '../ui/icons/registry';

/** What a cell says over its terminal, with one action. A low and narrow cell has the action as an icon, so the words get the room (terminalCell.css). */
export function CellNote({ failed = false, text, icon, action, onAction, testId }: { failed?: boolean; text: string; icon: IconName; action: string; onAction: () => void; testId: string }) {
  return (
    <div data-testid={testId} className={failed ? 'cell-error' : 'cell-hint'} role={failed ? undefined : 'status'}>
      <span data-testid="cell-note-text" className="cell-note-text">{text}</span>
      <span className="cell-note-action"><Button size="sm" onClick={onAction}>{action}</Button></span>
      <span className="cell-note-action is-small"><IconButton icon={icon} size="sm" label={action} onClick={onAction} /></span>
    </div>
  );
}
