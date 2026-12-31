// The way back to the newest line of a terminal the user scrolled up in, with how many lines came since.
import { useSyncExternalStore } from 'react';
import { useI18n } from '../i18n';
import { terminals } from '../terminals/TerminalManager';
import { Button } from '../ui/Button';

const MOST = 999;

export function CellToEnd({ cellId }: { cellId: string }) {
  const { tr } = useI18n();
  const lines = useSyncExternalStore(
    (changed) => terminals.onScrolledUp((id) => { if (id === cellId) changed(); }),
    () => terminals.linesBelow(cellId),
  );
  if (lines === null) return null;
  const count = lines > MOST ? `${MOST}+` : String(lines);
  const label = lines ? tr('Przewiń na koniec, nowe wiersze: {count}', { count }) : tr('Przewiń na koniec');
  return (
    <Button size="sm" icon="move-down" className="cell-to-end" testId={`cell-to-end-${cellId}`} title={label} aria-label={label}
      onClick={() => { terminals.scrollToEnd(cellId); terminals.focus(cellId); }}>{lines ? count : null}</Button>
  );
}
