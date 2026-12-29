import { useId, useState, type ReactNode } from 'react';
import { ActionButton } from './ActionButton';
import { Button } from './Button';
import { CodeBox } from './CodeBox';
import { Icon } from './Icon';
import { IconButton } from './IconButton';
import { useUiText } from './text';
import type { Action, CommonProps } from './types';
import { cx } from './cx';
import './Problem.css';

export type ProblemProps = CommonProps & {
  /** One sentence for the user: what happened or what to do. */
  children: ReactNode;
  /** The one thing that helps. */
  action?: Action;
  /** A quieter second way out, beside the action. */
  second?: Action;
  /** The user may put the row away. */
  onDismiss?: () => void;
  /** The words of the program or the service as they came; they wait under "Szczegóły". */
  raw?: string | null;
  /** Copies the diagnostics; its button stands with the raw words. */
  onCopyDiagnostics?: () => void;
  /** Another mark than the red icon, for what is no failure (a grey clock for a limit). */
  mark?: ReactNode;
  /** Reads the sentence out when it appears (default), not the buttons and the raw words. Off where it is part of a history that is drawn again. */
  announce?: boolean;
};

/** How every failure looks: a small red icon on an ordinary surface, one sentence, one button. */
export function Problem({ children, action, second, onDismiss, raw, onCopyDiagnostics, mark, announce = true, testId, className }: ProblemProps) {
  const tr = useUiText();
  const id = useId();
  const [isOpen, setOpen] = useState(false);
  const words = raw?.trim();
  const hasDetails = !!words || !!onCopyDiagnostics;
  return (
    <div className={cx('ui-problem', className)} data-testid={testId}>
      <div className="ui-problem__row">
        <span className="ui-problem__mark">{mark ?? <Icon name="danger" size={16} className="ui-problem__icon" />}</span>
        <div className="ui-problem__text" role={announce ? 'alert' : undefined}>{children}</div>
        {hasDetails || action || second || onDismiss ? (
          <div className="ui-problem__buttons">
            {action ? <ActionButton action={action} size="sm" /> : null}
            {second ? <ActionButton action={second} variant="ghost" size="sm" /> : null}
            {hasDetails ? <Button variant="ghost" size="sm" aria-expanded={isOpen} aria-controls={isOpen ? id : undefined} onClick={() => setOpen(!isOpen)}>{tr('Szczegóły')}</Button> : null}
            {onDismiss ? <IconButton icon="close" label={tr('Zamknij')} size="sm" onClick={onDismiss} /> : null}
          </div>
        ) : null}
      </div>
      {isOpen && hasDetails ? (
        <div id={id} className="ui-problem__details">
          {words ? <CodeBox className="ui-problem__raw" label={tr('Szczegóły')}>{words}</CodeBox> : null}
          {onCopyDiagnostics ? <Button variant="ghost" size="sm" icon="copy" onClick={onCopyDiagnostics}>{tr('Kopiuj diagnostykę')}</Button> : null}
        </div>
      ) : null}
    </div>
  );
}
