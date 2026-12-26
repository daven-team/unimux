import { useId, type KeyboardEvent, type MouseEvent } from 'react';
import { Icon } from './Icon';
import type { CommonProps } from './types';
import { cx } from './cx';
import './ExampleRow.css';

/**
 * Whether an example is only the beginning of a message: it ends with a colon, or has a `{{placeholder}}` to fill in. It goes
 * into the field then and is never sent as it is.
 */
export function isUnfinishedExample(text: string): boolean {
  return /[:：]\s*$/.test(text) || text.includes('{{');
}

/** The message with the example: below what the user wrote, in place of another example. */
export function withStarter(text: string, starter: string, starters: readonly string[]): string {
  const written = text.trimEnd();
  // Only what this put there: the sentence of the user may end like an example.
  const before = starters.filter((other) => written === other || written.endsWith(`\n\n${other}`)).sort((a, b) => b.length - a.length)[0];
  const own = (before ? written.slice(0, -before.length) : written).trimEnd();
  return own ? `${own}\n\n${starter}` : starter;
}

export type ExampleRowProps = CommonProps & {
  /** The sentence, which is exactly what is sent. */
  text: string;
  /** A click, Enter or Space. */
  onSend: (text: string) => void;
  /** Shift with a click or Enter, the right button or the menu key, and every way on an unfinished example. */
  onFill: (text: string) => void;
  /**
   * What the arrow and the pencil say, for a screen reader: `send` that a press sends it at once (and that Shift+Enter puts it
   * into the field), `fill` that a press puts it there.
   */
  hints: { send: string; fill: string };
  /** Every way puts it into the field, where something is written already. */
  fillsOnly?: boolean;
  disabled?: boolean;
};

/** One example to click: the sentence and a small arrow that says a click sends it (a pencil on one that goes to the field). */
export function ExampleRow({ text, onSend, onFill, hints, fillsOnly = false, disabled = false, testId, className }: ExampleRowProps) {
  const hintId = useId();
  const fills = fillsOnly || isUnfinishedExample(text);
  const onClick = (e: MouseEvent) => {
    // The second click of a double click would send it twice.
    if (e.detail > 1) return;
    (fills || e.shiftKey ? onFill : onSend)(text);
  };
  return (
    <>
      <button
        type="button"
        className={cx('ui-example-row', className)}
        disabled={disabled}
        aria-describedby={hintId}
        data-testid={testId}
        data-example={fills ? 'fill' : 'send'}
        onClick={onClick}
        // A key that is held down clicks again and again.
        onKeyDown={(e: KeyboardEvent) => { if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault(); }}
        onContextMenu={(e) => { e.preventDefault(); if (!disabled) onFill(text); }}
      >
        <span className="ui-example-row__text">{text}</span>
        <Icon name={fills ? 'edit' : 'send'} size={14} className="ui-example-row__icon" />
      </button>
      <span id={hintId} hidden>{fills ? hints.fill : hints.send}</span>
    </>
  );
}

export type ExampleListProps = CommonProps & Pick<ExampleRowProps, 'onSend' | 'onFill' | 'hints' | 'fillsOnly' | 'disabled'> & {
  examples: readonly string[];
  ariaLabel: string;
  /** The test id of a row by its place. */
  rowTestId?: (index: number) => string;
};

/** The examples of an empty chat, page or field, one under the other. */
export function ExampleList({ examples, ariaLabel, rowTestId, testId, className, ...row }: ExampleListProps) {
  if (!examples.length) return null;
  return (
    <ul aria-label={ariaLabel} className={cx('ui-example-list', className)} data-testid={testId}>
      {examples.map((text, i) => <li key={i}><ExampleRow {...row} text={text} testId={rowTestId?.(i)} /></li>)}
    </ul>
  );
}
