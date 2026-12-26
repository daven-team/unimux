// The start card of an agent cell (shared/startScreen.ts). While the CLI starts it covers the shell with the long launch line:
// who starts and a quiet ring. A CLI that ends at its start turns it into the same card with what it said, its output folded.
// The card never takes the keyboard: a click on it focuses the terminal underneath, so typing reaches the CLI (it reads the
// keys once it is up) and the card stays until the agent is up.
import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from 'react';
import type { UsageProvider } from '../../../shared/usage';
import type { StartScreen } from '../../../shared/startScreen';
import { useI18n } from '../i18n';
import { toast } from '../store';
import { terminals } from '../terminals/TerminalManager';
import { Button } from '../ui/Button';
import { BusyRing } from '../ui/Spinner';
import { CellCard } from './CellCard';
import { ProviderIcon } from './ProviderIcons';
import './cellStart.css';

const CellFace = lazy(() => import('./CellFace'));
const MEDIA_PX = 32;
/** A start that takes longer may wait for something only the terminal shows. */
export const SLOW_START_MS = 8000;

/** The start card of a cell as the terminal manager has it (null: the terminal shows). */
export function useStartScreen(cellId: string): StartScreen | null {
  return useSyncExternalStore(
    (changed) => terminals.onStartScreen((id) => { if (id === cellId) changed(); }),
    () => terminals.startScreen(cellId),
  );
}

function useIsSlow(isStarting: boolean): boolean {
  const [isSlow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!isStarting) return;
    const timer = setTimeout(() => setSlow(true), SLOW_START_MS);
    return () => clearTimeout(timer);
  }, [isStarting]);
  return isSlow;
}

export interface CellStartCardProps {
  cellId: string;
  cli: UsageProvider;
  /** An own agent has its face here. */
  agentRef?: string;
  name: string;
  screen: StartScreen;
  onRestart(): void;
}

export function CellStartCard({ cellId, cli, agentRef, name, screen, onRestart }: CellStartCardProps) {
  const { tr } = useI18n();
  const [isOpen, setOpen] = useState(false);
  const failed = screen.phase === 'failed' ? screen : null;
  const isSlow = useIsSlow(failed === null);
  const title = failed ? tr('Nie udało się uruchomić {name}', { name }) : tr('Uruchamiam {name}…', { name });
  const ended = failed && (failed.code ? tr('CLI zakończył działanie (kod {code})', { code: failed.code }) : tr('CLI zakończył działanie'));
  const output = failed ? (failed.tail.length ? failed.tail : failed.errorLines) : [];
  // A click anywhere but a control or the copyable text gives the keyboard to the terminal under the card.
  const toTerminal = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, pre')) return;
    e.preventDefault();
    terminals.focus(cellId);
  };
  const copy = () => {
    window.mc.clipboardWrite([title, ended, ...output].join('\n'));
    toast(tr('Skopiowano'));
  };
  const icon = <ProviderIcon provider={cli} size={MEDIA_PX} />;
  const showTerminal = <Button size="sm" variant={failed ? 'secondary' : 'ghost'} onClick={() => { terminals.showTerminal(cellId); terminals.focus(cellId); }}>{tr('Pokaż terminal')}</Button>;
  return (
    <CellCard
      testId="cell-start" className={failed ? 'failed' : undefined} role={failed ? 'alert' : 'status'} aria-label={title} onMouseDown={toTerminal}
      media={agentRef ? <Suspense fallback={icon}><CellFace agentRef={agentRef} size={MEDIA_PX}>{icon}</CellFace></Suspense> : icon}
      title={<>{!failed && <BusyRing className="cell-start-ring" />}<span>{title}</span></>}
      text={failed && (failed.errorLines.join(' ') || ended)}
      actions={failed ? <><Button variant="primary" size="sm" onClick={onRestart}>{tr('Uruchom ponownie')}</Button>{showTerminal}</> : isSlow && showTerminal}
    >
      {output.length > 0 && (
        <div className="cell-start-output">
          <Button variant="ghost" size="sm" icon={isOpen ? 'chevron-down' : 'chevron-right'} testId="cell-start-toggle" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>{tr('Szczegóły')}</Button>
          {isOpen && <>
            <pre data-testid="cell-start-tail" className="cell-start-tail">{[ended, ...output].join('\n')}</pre>
            <Button variant="ghost" size="sm" onClick={copy}>{tr('Kopiuj błąd')}</Button>
          </>}
        </div>
      )}
    </CellCard>
  );
}
