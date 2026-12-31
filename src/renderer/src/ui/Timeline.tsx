// Timeline: a list of steps, each with a bar where it ran on one axis of time. For a turn of an agent; a chart of values is `ui/charts`.
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Icon } from './Icon';
import type { CommonProps, IconName } from './types';
import { cx } from './cx';
import './Timeline.css';

export type TimelineTone = 'work' | 'estimate' | 'waiting' | 'failed';

export interface TimelineRow {
  id: string;
  icon: IconName;
  label: string;
  /** Beside the label in grey: what kind of step it is, when the label does not say it. */
  word?: string;
  /** Parts of the axis, 0 to 1. */
  from: number;
  to: number;
  tone: TimelineTone;
  /** How long it took, at the end of the row; `mark` before it says what is special about that. */
  took: string;
  mark?: string;
  /** A line under the row. */
  note?: ReactNode;
  /** The whole row in words, for screen readers. */
  spoken: string;
  /** A press on it leads somewhere. */
  isLink?: boolean;
}

export type TimelineProps = CommonProps & {
  ariaLabel: string;
  rows: readonly TimelineRow[];
  /** Where the axis has a time, 0 to 1, in equal steps. */
  ticks: readonly { at: number; label: string }[];
  /** A press on a row that is a link, or Enter on it. */
  onOpen: (id: string) => void;
};

const TONES: Record<TimelineTone, string> = {
  work: '', estimate: 'ui-timeline__bar--estimate', waiting: 'ui-timeline__bar--waiting', failed: 'ui-timeline__bar--failed',
};
const PAGE = 10;
const percent = (part: number): string => `${part * 100}%`;

/** One tab stop: the arrows, Page Up and Down, Home and End move the chosen row. */
export function Timeline({ ariaLabel, rows, ticks, onOpen, testId, className }: TimelineProps) {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const chosen = Math.max(0, rows.findIndex((row) => row.id === chosenId));
  const open = (row: TimelineRow | undefined): void => { if (row?.isLink) onOpen(row.id); };
  const onKeyDown = (e: KeyboardEvent): void => {
    const to = { ArrowDown: chosen + 1, ArrowUp: chosen - 1, PageDown: chosen + PAGE, PageUp: chosen - PAGE, Home: 0, End: rows.length - 1 }[e.key];
    if (to !== undefined) {
      const next = Math.min(rows.length - 1, Math.max(0, to));
      setChosenId(rows[next].id);
      list.current?.children[next]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && !e.repeat) open(rows[chosen]);
    else return;
    e.preventDefault();
  };
  return (
    <div className={cx('ui-timeline', className)}>
      <div className="ui-timeline__axis" aria-hidden="true">
        {ticks.map(({ at, label }) => <span key={at} style={{ left: percent(at) }}>{label}</span>)}
      </div>
      <div ref={list} role="listbox" tabIndex={0} aria-label={ariaLabel} aria-activedescendant={rows.length > 0 ? `${id}-${chosen}` : undefined} className="ui-timeline__rows" data-testid={testId} onKeyDown={onKeyDown}>
        {rows.map((row, at) => (
          <div
            key={row.id} id={`${id}-${at}`} role="option" aria-selected={at === chosen} aria-label={row.spoken}
            className={cx('ui-timeline__row', row.isLink && 'is-link')} onClick={() => { setChosenId(row.id); open(row); }}
          >
            <span className="ui-timeline__what">
              <Icon name={row.icon} size={14} />
              <span className="ui-timeline__label">{row.label}</span>
              {row.word && <span className="ui-timeline__word">{row.word}</span>}
            </span>
            <span className="ui-timeline__line">
              {ticks.map((tick) => <span key={tick.at} className="ui-timeline__tick" style={{ left: percent(tick.at) }} />)}
              <span className={cx('ui-timeline__bar', TONES[row.tone])} style={{ left: percent(row.from), width: percent(row.to - row.from) }} />
            </span>
            <span className="ui-timeline__took">{row.mark && <span className="ui-timeline__word">{row.mark}</span>}{row.took}</span>
            {row.note != null && <span className="ui-timeline__note">{row.note}</span>}
          </div>
        ))}
      </div>
    </div>
  );
}
