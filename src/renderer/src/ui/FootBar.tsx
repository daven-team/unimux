import type { HTMLAttributes, ReactNode, Ref } from 'react';
import { Clip } from './Clip';
import type { CommonProps } from './types';
import { cx } from './cx';
import './FootBar.css';

type NativeDivProps = Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'style' | 'children' | 'title'>;

export type FootBarProps = CommonProps & NativeDivProps & {
  /** How much there is ("1-100 z około 2 400", "3 zmiany"). */
  count?: ReactNode;
  /** Pages, the selection, or the buttons that save. */
  children?: ReactNode;
  /** The bar that saves: higher and with a line over it, in the place of the foot while there is something to save. */
  tall?: boolean;
  ref?: Ref<HTMLDivElement>;
};

/** The last row of the work (--foot-h): the count on the left, what can be done with it on the right. */
export function FootBar({ count, children, tall = false, testId, className, ref, ...rest }: FootBarProps) {
  return (
    <div {...rest} ref={ref} data-keeps-clear="" className={cx('ui-foot-bar', tall && 'ui-foot-bar--tall', className)} data-testid={testId}>
      <Clip className="ui-foot-bar__count">{count}</Clip>
      {children != null && children !== false ? <div className="ui-foot-bar__end">{children}</div> : null}
    </div>
  );
}
