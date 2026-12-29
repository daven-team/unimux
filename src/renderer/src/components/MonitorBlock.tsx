// One block of the Monitor panel: what runs (a cell, or the agent of a chat) with its CPU and memory, and its processes under it.
import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { create } from 'zustand';
import { chatThreadsOf, formatBytes, formatCpu, type MonitorCell, type MonitorRow } from '../../../shared/monitor';
import { useI18n } from '../i18n';
import { askChoice, toast } from '../store';
import { cx } from '../ui/cx';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { Item } from '../ui/Item';
import { Meter } from '../ui/Meter';
import '../ui/Card.css';

/** The open blocks, kept for the session (the panel unmounts when hidden, the set stays). Everything else is folded: the head
 * row says how much a block uses, its processes are for who looks closer. */
export const useOpened = create<{ ids: ReadonlySet<string> }>(() => ({ ids: new Set<string>() }));
function toggleOpened(id: string): void {
  const ids = new Set(useOpened.getState().ids);
  if (ids.has(id)) ids.delete(id); else ids.add(id);
  useOpened.setState({ ids });
}
/** What a block is remembered by. The process of an agent stays the same while the chats it serves come and go. */
export const blockId = (cell: MonitorCell): string => (chatThreadsOf(cell.cellId) ? `:agent-${cell.pid}` : cell.cellId);

/** From this CPU share on (100 is the whole machine) a number and a meter turn to the warning and the danger colour. */
const CPU_WARM = 5;
const CPU_HOT = 25;
export const cpuTone = (cpu: number) => (cpu >= CPU_HOT ? 'danger' : cpu >= CPU_WARM ? 'warning' : 'neutral');

export function Usage({ cpu, mem }: { cpu: number; mem: number }) {
  return (
    <>
      <span data-testid="monitor-cpu" className={cx('monitor-cpu', cpu >= CPU_HOT ? 'is-hot' : cpu >= CPU_WARM && 'is-warm')}>{formatCpu(cpu)}</span>
      <span data-testid="monitor-mem" className="monitor-mem">{formatBytes(mem)}</span>
    </>
  );
}

/** What the head row of a block (a cell, the app) shares: it folds with a click or Enter, and with the arrows like any tree. */
export function foldProps(id: string, folded: boolean) {
  return {
    'aria-level': 1,
    'aria-expanded': !folded,
    onClick: () => toggleOpened(id),
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (e.target !== e.currentTarget || e.key !== (folded ? 'ArrowRight' : 'ArrowLeft')) return;
      e.preventDefault();
      toggleOpened(id);
    },
  };
}

export function Chevron({ folded }: { folded: boolean }) {
  const { tr } = useI18n();
  return <span className={cx('monitor-chevron', folded && 'is-folded')} title={folded ? tr('Rozwiń') : tr('Zwiń')}><Icon name="chevron-down" size={12} /></span>;
}

export interface MonitorBlockProps {
  cell: MonitorCell;
  label: string;
  /** The grey line under the label. */
  about: string;
  actions: ReactNode;
  /** Whether this process may be ended from here. */
  canEnd: (row: MonitorRow) => boolean;
  /** What ending a process says: whose it is. */
  ownerText: string;
  /** What a process that could not be ended says. */
  failedText: string;
  /** A process was ended. */
  onChanged: () => void;
}

export function MonitorBlock({ cell, label, about, actions, canEnd, ownerText, failedText, onChanged }: MonitorBlockProps) {
  const { tr } = useI18n();
  const id = blockId(cell);
  const folded = useOpened((st) => !st.ids.has(id));
  const [ending, setEnding] = useState<number | null>(null);
  const end = async (row: MonitorRow) => {
    const choice = await askChoice(tr('Zakończyć proces {name} (PID {pid})?', { name: row.name, pid: row.pid }), ownerText, [{ label: tr('Zakończ proces'), value: 'kill', danger: true }]);
    if (choice !== 'kill') return;
    setEnding(row.pid);
    if (!(await window.mc.monitorKill(row.pid))) toast(failedText, 'error');
    setEnding(null);
    onChanged();
  };
  return (
    <div data-testid={`monitor-cell-${cell.cellId}`} className="ui-card monitor-cell" data-cell={cell.cellId}>
      <Item
        {...foldProps(id, folded)}
        testId={`monitor-head-${cell.cellId}`}
        className="monitor-head"
        media={<Chevron folded={folded} />}
        title={<span data-testid="monitor-label" className="monitor-cell-label" title={label}>{label}</span>}
        description={<>
          <span className="monitor-project" title={about}>{about}</span>
          <Meter size="sm" value={cell.cpu} tone={cpuTone(cell.cpu)} label="CPU" />
        </>}
        meta={<Usage cpu={cell.cpu} mem={cell.mem} />}
        actions={actions}
      />
      {!folded && cell.rows.map((row) => (
        <Item
          key={row.pid}
          testId={`monitor-row-${row.pid}`}
          className="monitor-row"
          aria-level={row.depth + 2}
          title={<span data-testid="monitor-proc" className="monitor-proc" title={`${row.name} · PID ${row.pid}`} style={{ paddingLeft: row.depth * 10 }}>{row.name}</span>}
          meta={<Usage cpu={row.cpu} mem={row.mem} />}
          actions={canEnd(row) ? <IconButton icon="close" size="sm" disabled={ending === row.pid} label={`${tr('Zakończ proces')} ${row.name}`} onClick={() => void end(row)} /> : undefined}
        />
      ))}
    </div>
  );
}
