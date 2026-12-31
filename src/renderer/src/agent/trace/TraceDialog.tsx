/** What a turn did and how long each step took, on an axis of time. A step leads to its place in the chat. */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type Ref } from 'react';
import type { TraceStep, TurnTrace } from '../../../../shared/chatTrace';
import { formatUsd } from '../../../../shared/usageView';
import { errorText, useI18n } from '../../i18n';
import { Dialog } from '../../ui/Dialog';
import { EmptyState } from '../../ui/EmptyState';
import { Problem } from '../../ui/Problem';
import { SearchField } from '../../ui/SearchField';
import { SegmentedControl } from '../../ui/SegmentedControl';
import { Skeleton } from '../../ui/Skeleton';
import { Timeline, type TimelineRow } from '../../ui/Timeline';
import { failureOf, failureText, type ChatFailure } from '../chatErrors';
import { formatDuration, formatTokenTotal } from '../chatText';
import { revealItem } from '../message/reveal';
import { chatWire } from '../wire';
import { endOf, lookOf, rowsOfTrace, spokenRow, ticksOf, tookMs, type TraceView } from './traceRows';
import { closeTrace, type TraceOf } from './traceStore';
import './trace.css';

/** A turn that runs tells of many small steps in a row: they are read together. */
const READ_AGAIN_MS = 1000;
const TICKS = 5;

/** The trace, read again while its turn goes on, and when that was. */
function useTrace({ threadId, turnId }: TraceOf): { trace: TurnTrace | null; readAt: number; failure: ChatFailure | null; readAgain: () => void } {
  const [state, setState] = useState<{ trace: TurnTrace | null; readAt: number; failure: ChatFailure | null }>({ trace: null, readAt: 0, failure: null });
  const [asked, setAsked] = useState(0);
  const isOver = state.trace !== null && state.trace.endedAt !== null;
  useEffect(() => {
    let isLeft = false;
    window.mc.chat.trace(threadId, turnId).then(
      (result) => { if (!isLeft) setState((old) => (result.ok ? { trace: result.trace, readAt: Date.now(), failure: null } : { ...old, failure: result })); },
      (error: unknown) => { if (!isLeft) setState((old) => ({ ...old, failure: failureOf(error) })); },
    );
    return () => { isLeft = true; };
  }, [threadId, turnId, asked]);
  useEffect(() => {
    if (isOver) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = chatWire().onEvents((changed) => {
      if (changed !== threadId) return;
      timer ??= setTimeout(() => {
        timer = undefined;
        setAsked((n) => n + 1);
      }, READ_AGAIN_MS);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [threadId, isOver]);
  return { ...state, readAgain: () => setAsked((n) => n + 1) };
}

export default function TraceDialog(of: TraceOf) {
  const { tr } = useI18n();
  const { trace, readAt, failure, readAgain } = useTrace(of);
  const search = useRef<HTMLInputElement>(null);
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key.toLowerCase() !== 'f' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    search.current?.focus();
    search.current?.select();
  };
  const jump = (itemId: string): void => {
    closeTrace();
    // The dialog gives the focus back first.
    setTimeout(() => void revealItem(of.threadId, itemId));
  };
  return (
    <Dialog open onClose={closeTrace} title={tr('Przebieg')} size="xl" testId="chat-trace" onKeyDown={onKeyDown}>
      {trace ? <TraceTable trace={trace} readAt={readAt} searchRef={search} onJump={jump} />
        : failure ? <Problem action={{ label: tr('Spróbuj ponownie'), onClick: readAgain }} raw={failure.message ? errorText(failure.message) : null}>{tr(failureText(failure))}</Problem>
          : <Skeleton lines={6} />}
    </Dialog>
  );
}

interface TraceTableProps {
  trace: TurnTrace;
  /** When it was read, which is the end of a turn that runs. */
  readAt: number;
  searchRef?: Ref<HTMLInputElement>;
  onJump: (itemId: string) => void;
}

export function TraceTable({ trace, readAt, searchRef, onJump }: TraceTableProps) {
  const { tr, language } = useI18n();
  const [search, setSearch] = useState('');
  const [view, setView] = useState<TraceView>('all');
  const end = endOf(trace, readAt);
  const length = Math.max(1, end - trace.startedAt);
  const rows = useMemo(() => rowsOfTrace(trace, view, search, end, tr), [trace, view, search, end, tr]);
  const ticks = ticksOf(length, TICKS);
  const cost = formatUsd(trace.costUsd ?? null, language);
  const facts = [
    `${formatDuration(length)}${trace.endedAt === null ? `, ${tr('trwa')}` : ''}`,
    tr('Narzędzia: {count}', { count: trace.tools }),
    tr('Błędy: {count}', { count: trace.errors }),
    ...(trace.tokens && formatTokenTotal(trace.tokens, language) ? [tr('Tokeny: {count}', { count: formatTokenTotal(trace.tokens, language) })] : []),
    ...(cost ? [cost] : []),
  ];
  const lineOf = (step: TraceStep): TimelineRow => {
    const { icon, word } = lookOf(step);
    const hasLabel = step.label !== '' && step.kind !== 'model';
    const took = tookMs(step, end);
    return {
      id: step.id,
      icon,
      label: hasLabel ? step.label : tr(word),
      word: hasLabel && step.kind !== 'tool' ? tr(word) : undefined,
      from: (step.startedAt - trace.startedAt) / length,
      to: (step.startedAt - trace.startedAt + took) / length,
      tone: step.failed ? 'failed' : step.estimated ? 'estimate' : step.kind === 'waiting' ? 'waiting' : 'work',
      took: took > 0 || !step.failed ? formatDuration(took) : '',
      mark: step.id === trace.slowest ? tr('Najdłużej') : undefined,
      note: step.failed && <><span className="chat-trace__failed">{tr('błąd')}</span>{step.error && ` ${step.error}`}</>,
      spoken: spokenRow(step, trace, end, tr),
      isLink: step.itemId !== undefined,
    };
  };
  return (
    <div className="chat-trace__view">
      <p className="chat-trace__facts" data-testid="chat-trace-facts">{facts.join(' · ')}</p>
      <div className="chat-trace__tools">
        <SearchField ref={searchRef} value={search} onChange={setSearch} placeholder={tr('Szukaj kroku')} aria-label={tr('Szukaj kroku')} testId="chat-trace-search" className="chat-trace__search" />
        <SegmentedControl
          value={view} onChange={setView} ariaLabel={tr('Które kroki')} testId="chat-trace-view"
          options={[{ value: 'all', label: tr('Wszystkie') }, { value: 'slowest', label: tr('Najdłuższe') }, { value: 'failed', label: tr('Błędy'), badge: trace.errors || undefined }]}
        />
      </div>
      {rows.length === 0 ? <EmptyState testId="chat-trace-empty" title={tr(search ? 'Żaden krok nie pasuje' : view === 'failed' ? 'Nic się nie zepsuło' : 'Nie ma tu żadnych kroków')} /> : (
        <Timeline
          ariaLabel={tr('Kroki')} rows={rows.map(lineOf)} ticks={ticks.map(({ at, label }) => ({ at: at / length, label }))} className="chat-trace__steps" testId="chat-trace-rows"
          onOpen={(id) => onJump(rows.find((step) => step.id === id)!.itemId!)}
        />
      )}
    </div>
  );
}
