/** What a cell says in its header beside the name: a word, the time of a long turn, or the way back for an agent that ended. */
import { useShallow } from 'zustand/react/shallow';
import { isCliId } from '../../../shared/cliStatus';
import { limitResetAt, limitTimeParts, windowsNow } from '../../../shared/limitReset';
import { sshPhaseLabel } from '../../../shared/ssh';
import { wordOf } from '../../../shared/stateMarks';
import { SHELL_NOTICE_MS } from '../../../shared/status';
import { cellDetail, cellSays, hasCellWord, sshSays, type CellSays } from '../../../shared/statusDetail';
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
    const { statuses, statusDetails, failures, waits, endedClis } = st.ui;
    return cellSays(statuses[cell.id] ?? 'idle', { detail: statusDetails[cell.id], failure: failures[cell.id], mark: waits[cell.id], hasEnded: endedClis[cell.id] });
  }));
  const phase = useSshStore((st) => (isSsh ? st.sessions[cell.id]?.phase : undefined));
  const asks = useSshStore((st) => isSsh && st.prompts[cell.id] !== undefined);
  const isCancelled = useSshConnectStore((st) => isSsh && st.attempts[cell.id]?.cancelled === true);
  return (isSsh ? sshSays(phase, asks, isCancelled) : null) ?? own;
}

/** The state of a cell in one word: in its header, in the tooltips and for a screen reader. A limit has the time it ends, when that is known. */
export function useCellWord(cell: Cell, says: CellSays, cli: CliKind): string | null {
  const { tr, language } = useI18n();
  const isLimit = says.state === 'limit' && isCliId(cli);
  const usage = useUsage(isLimit);
  let until: string | undefined;
  if (isLimit) {
    const now = Date.now();
    const at = limitResetAt(windowsNow(usage, cli), now, cell.model ?? null);
    const { day, time } = at === null ? {} : limitTimeParts(at, now, language);
    until = [day, time].filter(Boolean).join(', ') || undefined;
  }
  const word = wordOf(says.state, { tool: says.tool, time: until });
  return word && tr(word.key, word.params);
}

/** How long the last turn took; of a shell only a command that ran long (1.3.1). */
function useTook(cell: Cell): number | undefined {
  const isShell = useStore((st) => st.s.profiles.find((p) => p.id === cell.profileId)?.cli === 'shell');
  const took = useTurns((st) => (cell.ssh ? undefined : turnTook(st.marks[cell.id])));
  return took !== undefined && isShell && took < SHELL_NOTICE_MS ? undefined : took;
}

/** The lines behind the state for a tooltip: what it does or how it ended, and how long the last turn took;
 * for SSH why there is no connection. */
export function useCellDetail(cell: Cell): string[] {
  const { tr } = useI18n();
  const status = useStore((st) => st.ui.statuses[cell.id] ?? 'idle');
  const detail = useStore((st) => st.ui.statusDetails[cell.id]);
  const failure = useStore((st) => st.ui.failures[cell.id]);
  const took = useTook(cell);
  const session = useSshStore((st) => (cell.ssh ? st.sessions[cell.id] : undefined));
  const prompt = useSshStore((st) => (cell.ssh ? st.prompts[cell.id] : undefined));
  const about = (cell.ssh && sshPhaseLabel(session, prompt, sshContext(cell.ssh.hostId))) || cellDetail(status, detail, failure);
  const time = took === undefined ? null : turnDuration(took);
  return [
    ...(about ? [tr(about.key, about.params)] : []),
    ...(time ? [tr('Zajęło {time}', { time: tr(time.key, time.params) })] : []),
  ];
}

export interface CellStateProps {
  cell: Cell;
  says: CellSays;
  /** `useCellWord`. */
  word: string | null;
  cli: CliKind;
  /** Absent while a card in the cell offers it. */
  onRestart?(): void;
}

export function CellState({ cell, says, word, cli, onRestart }: CellStateProps) {
  const { tr } = useI18n();
  const status = useStore((st) => st.ui.statuses[cell.id] ?? 'idle');
  const detail = useStore((st) => st.ui.statusDetails[cell.id]);
  const took = useTook(cell);
  const lines = useCellDetail(cell);
  if (says.isEnded && !cell.ssh) {
    return onRestart ? (
      <Button variant="ghost" size="sm" icon="refresh" testId={`cell-restart-${cell.id}`} className="cell-restart" title={[tr('Uruchom ponownie'), ...lines].join('\n')}
        aria-label={tr('Uruchom ponownie')} onClick={onRestart}>{tr('Uruchom ponownie')}</Button>
    ) : null;
  }
  if (says.state === 'working') return cli === 'shell' || cell.ssh ? null : <TurnTime cellId={cell.id} />;
  if (!word || !hasCellWord(says)) return null;
  // A command of a shell says what came of it: "Gotowe · 2 min", "kod wyjścia 1 · 2 min".
  const time = cli === 'shell' && took !== undefined ? turnDuration(took) : null;
  const end = says.state === 'failed' && detail?.kind === 'exit-code' && detail.code ? tr('kod wyjścia {code}', { code: detail.code }) : word;
  const shown = time ? `${end} · ${tr(time.key, time.params)}` : word;
  return (
    <span data-testid={cell.ssh ? 'status-ssh' : says.state === 'failed' || says.state === 'limit' ? 'status-error' : `status-${status}`} data-state={says.state}
      className="cell-state" title={[...new Set([word, ...lines])].join('\n')}>{shown}</span>
  );
}
