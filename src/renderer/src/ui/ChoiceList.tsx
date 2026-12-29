import { useId, type KeyboardEvent, type MouseEvent } from 'react';
import type { IconName } from './icons/registry';
import { Icon } from './Icon';
import type { CommonProps } from './types';
import { cx } from './cx';
import './Item.css';
import './ChoiceList.css';

export interface ChoiceOption {
  id: string;
  label: string;
  /** What it means, under the label. */
  about?: string;
  /** What `about` will say may come later: its line is there from the start, and what comes is cut to it, so no row moves. */
  keepsRoom?: boolean;
  /** What a press does, at the end of a row the pointer or the focus is on. */
  icon?: IconName;
  /** The same for a screen reader. */
  hint?: string;
  testId?: string;
}

/** The row behind the options: an answer in the user's own words, which are written elsewhere. */
export interface OwnChoice {
  label: string;
  /** What was written; empty: nothing yet. */
  words: string;
  onWrite: () => void;
  testId?: string;
}

export type ChoiceListProps = CommonProps & {
  options: readonly ChoiceOption[];
  /** `one` and `many` pick answers that something else sends; in `act` a press does the thing at once. */
  mode: 'one' | 'many' | 'act';
  ariaLabel: string;
  /** The ids that are picked. */
  picked?: readonly string[];
  own?: OwnChoice;
  /** `isPointer`: with a click of the pointer, not with a key. */
  onPick: (id: string, isPointer: boolean) => void;
  /** `act`: Shift with a press, the right button or the menu key, for a second way to use the row. */
  onOther?: (id: string) => void;
  /** The rows come in one after another. */
  arrives?: boolean;
  disabled?: boolean;
};

/** So many rows have a digit as their key. */
const DIGITS = 9;

/** The number of a row; the tick stands in its place once it is picked. */
const Mark = ({ at, isPicked }: { at: number; isPicked: boolean }) => (
  <span className="ui-choice__mark" aria-hidden="true">{isPicked ? <Icon name="check" size={12} /> : at < DIGITS ? at + 1 : null}</span>
);

/** Rows to choose from, with numbers: the answers to a question of an agent, or the first steps it offers. It only tells what was pressed. */
export function ChoiceList({ options, mode, ariaLabel, picked = [], own, onPick, onOther, arrives = false, disabled = false, testId, className }: ChoiceListProps) {
  const name = useId();
  const acts = mode === 'act';

  /** The keys of a list whose rows act: a digit only here, where the focus is in the list and nobody writes. */
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>): void {
    // A key that is held down would press again and again.
    if (e.repeat && (e.key === 'Enter' || e.key === ' ')) return e.preventDefault();
    if (disabled || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('.ui-choice')];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 }[e.key];
    const option = /^[1-9]$/.test(e.key) ? options[Number(e.key) - 1] : undefined;
    if (next === undefined && !option) return;
    e.preventDefault();
    if (option && !e.repeat) onPick(option.id, false);
    else if (next !== undefined) rows[next]?.focus();
  }

  const rowClass = (option: ChoiceOption, isPicked: boolean): string => cx('ui-row ui-choice', isPicked && 'is-selected', option.keepsRoom && 'ui-choice--keeps-room');
  const words = ({ label, about, keepsRoom }: ChoiceOption, i: number) => (
    <span className="ui-choice__words">
      <span id={`${name}-${i}`} className="ui-choice__label">{label}</span>
      {about !== undefined && <span id={`${name}-${i}-about`} className="ui-choice__about" title={keepsRoom ? about : undefined}>{about}</span>}
    </span>
  );
  return (
    <div
      className={cx('ui-choices', arrives && 'ui-choices--arrives', className)} role={mode === 'one' ? 'radiogroup' : 'group'} aria-label={ariaLabel}
      data-testid={testId} onKeyDown={acts ? onKeyDown : undefined}
    >
      {options.map((option, i) => {
        const { id, about, icon, hint } = option;
        const isPicked = picked.includes(id);
        const describedBy = about === undefined ? undefined : `${name}-${i}-about`;
        if (acts) {
          return (
            <button
              key={i} type="button" className={rowClass(option, isPicked)} disabled={disabled} data-testid={option.testId}
              aria-labelledby={`${name}-${i}`} aria-describedby={[describedBy, hint && `${name}-${i}-hint`].filter(Boolean).join(' ') || undefined}
              // The second click of a double click would do it twice.
              onClick={(e: MouseEvent) => { if (e.detail <= 1) (e.shiftKey && onOther ? onOther(id) : onPick(id, e.detail > 0)); }}
              onContextMenu={onOther && ((e) => { e.preventDefault(); if (!disabled) onOther(id); })}
            >
              <Mark at={i} isPicked={isPicked} />
              {words(option, i)}
              {icon && <Icon name={icon} size={14} className="ui-choice__icon" />}
            </button>
          );
        }
        return (
          <label key={i} className={rowClass(option, isPicked)}>
            {/* It lies over the whole row and is not seen. A click of the pointer counts its presses, one of a key has none. */}
            <input
              type={mode === 'many' ? 'checkbox' : 'radio'} name={name} checked={isPicked} disabled={disabled} data-testid={option.testId}
              aria-labelledby={`${name}-${i}`} aria-describedby={describedBy} onClick={(e) => onPick(id, e.detail > 0)} onChange={() => undefined}
            />
            <Mark at={i} isPicked={isPicked} />
            {words(option, i)}
          </label>
        );
      })}
      {own && (
        <button
          type="button" className={cx('ui-row ui-choice', own.words && 'is-selected')} aria-pressed={mode === 'many' ? own.words !== '' : undefined}
          disabled={disabled} data-testid={own.testId} onClick={own.onWrite}
        >
          <Mark at={options.length} isPicked={own.words !== ''} />
          <span className="ui-choice__words">
            <span className="ui-choice__label">{own.label}</span>
            {own.words && <span className="ui-choice__about">{own.words}</span>}
          </span>
        </button>
      )}
      {acts && options.map(({ hint }, i) => hint && <span key={i} id={`${name}-${i}-hint`} hidden>{hint}</span>)}
    </div>
  );
}
