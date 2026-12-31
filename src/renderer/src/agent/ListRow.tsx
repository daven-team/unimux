/** One row of the lists of agents: a picture, a name with the time, and what is going on in one line. In the main bundle: the Projects panel shows cells that wait in such rows too. */
import { useLayoutEffect, useRef, type HTMLAttributes, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { timeLabel, timeWords } from '../../../shared/chatList';
import type { MarkKind } from '../../../shared/stateMarks';
import { StatusMark } from '../components/StatusMark';
import { useI18n } from '../i18n';
import { Badge } from '../ui/Badge';
import { cx } from '../ui/cx';
import { IconButton } from '../ui/IconButton';
import { Item } from '../ui/Item';
import { useFacesMove } from './Face';
import './listRow.css';

export interface RowLine { text: string; tone?: 'attention' | 'danger' }

export interface ListRowProps extends Pick<HTMLAttributes<HTMLDivElement>, 'aria-level' | 'aria-expanded' | 'aria-keyshortcuts' | 'onContextMenu' | 'onDragStart' | 'onDragEnd'> {
  testId: string;
  draggable?: boolean;
  media: ReactNode;
  name: string;
  /** A field in the place of the name. */
  nameField?: ReactNode;
  /** A button before the name that folds what stands under the row; the arrow keys do the same. */
  fold?: ReactNode;
  /** Tells two of one name apart, and of which project it is. */
  mark?: string | null;
  /** More about it, on the name. */
  about?: string;
  line?: RowLine | null;
  /** When something was last said, or since when it waits. */
  at?: number;
  now: number;
  /** It needs the user: a screen reader says so with the name. */
  asks?: boolean;
  /** A number of unread answers, else the ring of work, else a dot for an answer to somebody else that the user has not seen. */
  unread?: number;
  isWorking?: boolean;
  /** The face in `media` is at work itself: where it moves, no arc turns beside it. */
  hasWorkingFace?: boolean;
  isUnseen?: boolean;
  /** Small signs before the mark at the right. */
  signs?: ReactNode;
  /** A button in the place of the second line. */
  action?: ReactNode;
  selected?: boolean;
  className?: string;
  onClick: (e: { currentTarget: HTMLElement }) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void;
  onNewChat?: () => void;
  /** What that button begins; without it a chat. */
  newLabel?: string;
  ref?: Ref<HTMLDivElement>;
}

/** Moves the focus on when the row that has it goes: to the row before it, else to the one after. */
export function useKeepFocus(): Ref<HTMLDivElement> & { current: HTMLDivElement | null } {
  const row = useRef<HTMLDivElement>(null);
  // A layout effect ends while the row is still in the page.
  useLayoutEffect(() => {
    const el = row.current;
    return () => {
      if (!el || el !== document.activeElement) return;
      const rows = [...el.closest('.ui-panel-list')?.querySelectorAll<HTMLElement>('.list-row') ?? []];
      const at = rows.indexOf(el);
      (rows[at - 1] ?? rows[at + 1])?.focus();
    };
  }, []);
  return row;
}

export function ListRow({ testId, media, name, nameField, fold, mark, about, line, at = 0, now, asks = false, unread = 0, isWorking = false, hasWorkingFace = false, isUnseen = false, signs, action, selected, className, onClick, onNewChat, newLabel, ...rest }: ListRowProps) {
  const { tr, language } = useI18n();
  const row = useKeepFocus();
  const isWorkInFace = useFacesMove() && isWorking && hasWorkingFace;
  const hasTime = at > 0;
  const label = [
    asks ? tr('{name} czeka na Ciebie', { name }) : name,
    ...(mark ? [mark] : []),
    ...(line ? [line.text] : []),
    ...(unread > 0 ? [tr('Nieprzeczytane: {count}', { count: unread })] : isUnseen ? [tr('Nowa odpowiedź')] : []),
    ...(hasTime ? [timeWords(at, now, language, tr)] : []),
  ].join(', ');
  return (
    <Item
      {...rest}
      density="two"
      ref={row}
      className={cx('list-row', onNewChat && 'has-plus', className)}
      testId={testId}
      aria-label={nameField ? undefined : label}
      media={media}
      title={(
        <span className="list-row__first">
          {fold && <span className="list-row__fold" aria-hidden="true">{fold}</span>}
          {nameField ?? <span data-testid="list-row-name" className="list-row__name" title={about}>{name}{mark && <span className="list-row__mark"> {mark}</span>}</span>}
          {hasTime && <span data-testid="list-row-time" className="list-row__time" title={new Date(at).toLocaleString(language)}>{timeLabel(at, now, language, tr)}</span>}
        </span>
      )}
      description={line || action || unread > 0 || isWorking || isUnseen ? (
        <span className="list-row__second">
          <span data-testid="list-row-line" className={cx('list-row__line', line?.tone && `is-${line.tone}`)} title={line?.text}>{action ?? line?.text}</span>
          {signs}
          <RowState unread={unread} isWorking={isWorking && !isWorkInFace} isUnseen={isUnseen && !isWorkInFace} />
        </span>
      ) : undefined}
      // The same as in the menu of the row, which the keyboard opens: a button of every row would be a stop of its own.
      actions={onNewChat && <span aria-hidden="true"><IconButton icon="compose" size="sm" label={newLabel ?? tr('Nowy czat')} tabIndex={-1} testId={`${testId}-plus`} onClick={onNewChat} /></span>}
      selected={selected}
      onClick={onClick}
    />
  );
}

/** The one mark at the right of a row; the label of the row says it to screen readers. */
export function RowState({ unread, isWorking, isUnseen }: { unread: number; isWorking: boolean; isUnseen: boolean }) {
  if (unread > 0) return <span className="list-row__count" aria-hidden="true"><Badge testId="list-row-unread" className="list-row__unread">{unread > 99 ? '99+' : unread}</Badge></span>;
  return isWorking ? <StatusMark kind="working" /> : isUnseen ? <UnseenDot /> : null;
}

/** An answer to somebody else that the user has not seen. `label`: where nothing beside it says so. */
export function UnseenDot({ label }: { label?: string }) {
  return <span data-testid="unseen-dot" className="unseen-dot" {...(label ? { role: 'img', 'aria-label': label, title: label } : { 'aria-hidden': true })} />;
}

/** The picture of what has no face (a cell, a run), with the mark of its state. */
export function RowTile({ children, mark }: { children: ReactNode; mark?: MarkKind }) {
  return <span className="list-row__tile">{children}{mark && <StatusMark kind={mark} className="list-row__state" />}</span>;
}
