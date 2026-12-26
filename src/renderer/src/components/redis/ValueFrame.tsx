// What every value of a key has around it: its type and the "..." in the head of the right panel, and in the foot when it
// expires. Each type adds its own.
import { type ReactNode } from 'react';
import { RightHead } from '../../shell/RightHead';
import type { MenuItem } from '../../ui/types';
import type { ValueProps } from './RedisValuePanel';

export function ValueFrame({ p, menu = [], end, isFootless = false, children }: {
  p: ValueProps;
  /** What can be done with the value, over what can be done with the key. */
  menu?: readonly MenuItem[];
  end?: ReactNode;
  /** What is open inside brings its own buttons. */
  isFootless?: boolean;
  children: ReactNode;
}) {
  return (
    <>
      <RightHead remark={p.remark} more={[...menu, ...(menu.length ? [{ separator: true } as const] : []), ...p.keyMenu]} />
      {children}
      {!isFootless && <div className="redis-value-foot" data-keeps-clear="">{p.expiry}<span className="redis-grow" />{end}</div>}
    </>
  );
}
