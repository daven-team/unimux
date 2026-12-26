/** What a cell shows instead of its terminal: one centred column with a title and what to do, no box inside the cell. */
import type { HTMLAttributes, ReactNode } from 'react';
import { cx } from '../ui/cx';
import './cellCard.css';

export interface CellCardProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  testId: string;
  media?: ReactNode;
  title: ReactNode;
  text?: ReactNode;
  actions?: ReactNode;
}

export function CellCard({ testId, media, title, text, actions, className, children, ...rest }: CellCardProps) {
  return (
    <div {...rest} data-testid={testId} className={cx('cell-card', className)}>
      <div className="cell-card__column">
        {media && <div className="cell-card__media" aria-hidden="true">{media}</div>}
        <div className="cell-card__title">{title}</div>
        {text && <div className="cell-card__text">{text}</div>}
        {actions && <div className="cell-card__actions">{actions}</div>}
        {children}
      </div>
    </div>
  );
}
