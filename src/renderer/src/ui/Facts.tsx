import { Fragment, type ReactNode } from 'react';
import { Clip } from './Clip';
import type { CommonProps } from './types';
import { cx } from './cx';
import './Facts.css';

export type Fact = {
  label: string;
  /** A fact without a value is left out. */
  value: ReactNode;
  testId?: string;
};

/** What is known about a thing, as pairs of a name and a value. A text value is one line with the whole of it in its tooltip. */
export function Facts({ items, longNames = false, testId, className }: CommonProps & { items: readonly Fact[]; /** Names of one long word (settings of a server) beside short values: they get more of the width. */ longNames?: boolean }) {
  const known = items.filter(({ value }) => value != null && value !== false && value !== '');
  if (!known.length) return null;
  return (
    <dl className={cx('ui-facts', longNames && 'ui-facts--long-names', className)} data-testid={testId}>
      {known.map(({ label, value, testId: id }) => (
        <Fragment key={label}>
          <dt>{label}</dt>
          <dd data-testid={id}>{typeof value === 'string' || typeof value === 'number' ? <Clip>{value}</Clip> : value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}
