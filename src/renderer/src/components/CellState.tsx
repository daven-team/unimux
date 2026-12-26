/** What a cell says in its header beside the name: a word, the time of a long turn, or the way back for an agent that ended. */
import { useShallow } from 'zustand/react/shallow';
import { isCliId } from '../../../shared/cliStatus';
import { limitResetAt, limitTimeParts, windowsNow } from '../../../shared/limitReset';
import { sshPhaseLabel } from '../../../shared/ssh';
import { cellDetail, cellSays, cellWord, sshSays, type CellSays } from '../../../shared/statusDetail';
import { turnDuration, turnTook } from '../../../shared/turnTimer';
import type { Cell, CliKind } from '../../../shared/types';
import { useI18n } from '../i18n';
import { useSshConnectStore } from '../sshConnectStore';
import { sshContext } from '../ssh';
import { useSshStore } from '../sshStore';
import { useStore } from '../store';
import { useTurns } from '../turnTimer';
import { Button } from '../ui/Button';
import { useUsage } from '../usage';
import { TurnTime } from './TurnTime';

/** The state of a cell, of an SSH cell that of its connection until the shell is open. */
export function useCellSays(cell: Cell): CellSays {
  const isSsh = cell.ssh !== undefined;
  const own = useStore(useShallow((st) => {
    const { statuses, statusDetails, failures, waits } = st.ui;
    // The mark of a wait comes a moment after its status: until then nothing is said to be unread.
    const wait = waits[cell.id];
    return cellSays(statuses[cell.id] ?? 'idle', statusDetails[cell.id], failures[cell.id], wait === undefined || wait.seenAt !== undefined);
  }));
  const phase = useSshStore((st) => (isSsh ? st.sessions[cell.id]?.phase : undefined));
  const asks = useSshStore((st) => isSsh && st.prompts[cell.id] !== undefined);
  const isCancelled = useSshConnectStore((st) => isSsh && st.attempts[cell.id]?.cancelled === true);
  return (isSsh ? sshSays(phase, asks, isCancelled) : null) ?? own;
}

/** The lines behind the state for a tooltip: what it does or how it ended, and how long the last turn took;
 * for SSH why there is no connection. */
export function useCellDetail(cell: Cell): string[] {
  const { tr } = useI18n();
  const status = useStore((st) => st.ui.statuses[cell.id] ?? 'idle');
  const detail = useStore((st) => st.ui.statusDetails[cell.id]);
  const failure = useStore((st) => st.ui.failures[cell.id]);
  const isTimed = useStore((st) => !cell.ssh && st.s.profiles.find((p) => p.id === cell.profileId)?.cli !== 'shell');
  const took = useTurns((st) => (isTimed ? turnTook(st.marks[cell.id]) : undefined));
  const session = useSshStore((st) => (cell.ssh ? st.sessions[cell.id] : undefined));
  const prompt = useSshStore((st) => (cell.ssh ? st.prompts[cell.id] : undefined));
  const about = (cell.ssh && sshPhaseLabel(session, prompt, sshContext(cell.ssh.hostId))) || cellDetail(status, detail, failure);
  const time = took === undefined ? null : turnDuration(took);
  return [
    ...(about ? [tr(about.key, about.params)] : []),
    ...(time ? [tr('skończył po {time}', { time: tr(time.key, time.params) })] : []),
  ];
}

function LimitWord({ provider, model }: { provider: string; model?: string }) {
  const { tr, language } = useI18n();
  const now = Date.now();
  const at = limitResetAt(windowsNow(useUsage(), provider), now, model ?? null);
  const { time, day } = at === null ? {} : limitTimeParts(at, now, language);
  const word = cellWord({ state: 'limit', isEnded: false, isMarkOnly: false }, time && [day, time].filter(Boolean).join(', '))!;
  return tr(word.key, word.params);
}

export interface CellStateProps {
  cell: Cell;
  says: CellSays;
  cli: CliKind;
  /** Absent while a card in the cell offers it. */
  onRestart?(): void;
}

export function CellState({ cell, says, cli, onRestart }: CellStateProps) {
  const { tr } = useI18n();
  const status = useStore((st) => st.ui.statuses[cell.id] ?? 'idle');
  const lines = useCellDetail(cell);
  if (says.isEnded && !cell.ssh) {
    return onRestart ? (
      <Button variant="ghost" size="sm" icon="refresh" testId={`cell-restart-${cell.id}`} className="cell-restart" title={lines.join('\n') || undefined}
        aria-label={tr('Uruchom ponownie')} onClick={onRestart}>{tr('Uruchom ponownie')}</Button>
    ) : null;
  }
  if (says.state === 'working') return cli === 'shell' || cell.ssh ? null : <TurnTime cellId={cell.id} />;
  const word = cellWord(says);
  if (!word) return null;
  const text = tr(word.key, word.params);
  return (
    <span data-testid={cell.ssh ? 'status-ssh' : says.state === 'failed' || says.state === 'limit' ? 'status-error' : `status-${status}`} data-state={says.state}
      className="cell-state" title={[...new Set([text, ...lines])].join('\n')}>
      {says.state === 'limit' && isCliId(cli) ? <LimitWord provider={cli} model={cell.model} /> : text}
    </span>
  );
}
