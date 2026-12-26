import type { ReactNode, Ref } from 'react';
import './providers.css';

/** One row of the page of a provider: what it is, how it is now, and the one button when something is to be done. */
export function DetailRow({ title, note, action, children, testId, ref }: {
  title: ReactNode;
  /** A quiet line under the value. */
  note?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  testId: string;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div ref={ref} className="provider-line" data-testid={testId}>
      <span className="provider-line__title">{title}</span>
      <div className="provider-line__value">
        {children}
        {note ? <p className="providers-note" role="status">{note}</p> : null}
      </div>
      {action ? <div className="provider-line__action">{action}</div> : null}
    </div>
  );
}
