import type { ReactNode } from 'react';
import type { CommonProps } from './types';
import { cx } from './cx';
import './SectionLabel.css';

export type SectionLabelProps = CommonProps & {
  children: ReactNode;
  /** How many there are, said quietly after the name. */
  count?: number | string;
  /** A heading where the group is a part of the page; a plain line (default) in a list that names its groups itself. */
  as?: 'div' | 'h3' | 'h4';
  id?: string;
};

/** The name of a group in a list, a menu or a panel. A part of a page has the heading of the page instead. */
export function SectionLabel({ children, count, as: Tag = 'div', id, testId, className }: SectionLabelProps) {
  return (
    <Tag id={id} className={cx('ui-section-label', className)} data-testid={testId}>
      <span className="ui-section-label__name">{children}</span>
      {count !== undefined ? <span className="ui-section-label__count">{count}</span> : null}
    </Tag>
  );
}
