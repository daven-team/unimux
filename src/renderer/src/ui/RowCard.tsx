import { useId, type ReactNode } from 'react';
import { Card } from './Card';
import { SectionLabel, type SectionLabelProps } from './SectionLabel';
import type { CommonProps } from './types';
import { cx } from './cx';
import './RowCard.css';

export type RowCardProps = CommonProps & Pick<SectionLabelProps, 'count'> & {
  /** The name of the group, over the card. A card without one is the only thing on its page. */
  label?: string;
  /** The level of its heading (default h3). */
  as?: 'h3' | 'h4';
  /** `Item` and `ItemButton` of density `row`. */
  children?: ReactNode;
};

/** A group of settings in a narrow panel: a quiet name and a card of rows, each with its icon, its name, its value and an arrow when it opens a page. */
export function RowCard({ label, count, as = 'h3', children, testId, className }: RowCardProps) {
  const labelId = useId();
  return (
    <div role={label ? 'group' : undefined} aria-labelledby={label ? labelId : undefined} className={cx('ui-row-card', className)} data-testid={testId}>
      {label ? <SectionLabel as={as} id={labelId} count={count}>{label}</SectionLabel> : null}
      <Card padding="rows">{children}</Card>
    </div>
  );
}
