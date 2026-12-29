import type { CSSProperties, HTMLAttributes, ReactNode, Ref, SyntheticEvent } from 'react';
import { indentFor } from '../../../shared/treeRows';
import { Clip } from './Clip';
import { Icon } from './Icon';
import type { CommonProps } from './types';
import { cx } from './cx';
import './Item.css';
import './TreeRow.css';

type NativeDivProps = Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'children' | 'title'>;

export type TreeRowProps = CommonProps & NativeDivProps & {
  name: ReactNode;
  /** 0 is the top level of a tree; left out in a flat list, which has no room for a chevron. */
  depth?: number;
  /** Whether what is inside shows; left out for a row with nothing inside (no chevron). */
  open?: boolean;
  /** A click on the chevron alone (two quick ones are no double click of the row); without it that is a click on the row. */
  onToggle?: () => void;
  toggleTestId?: string;
  icon?: ReactNode;
  /** Said quietly after the name (a type, a count, a folder). */
  remark?: ReactNode;
  /** A second line under the name; the row is --row-h-2 high then. */
  second?: ReactNode;
  /** The state at the right end (a dot, a letter, a number). */
  state?: ReactNode;
  /** Buttons that show under the pointer and with the focus; their clicks and keys stay with them. */
  actions?: ReactNode;
  selected?: boolean;
  /** The row the keys act on, in a tree that keeps the focus on itself (aria-activedescendant). */
  focused?: boolean;
  /** Ignored files, things that are switched off. */
  dimmed?: boolean;
  /** For a virtual list: the place of the row. */
  style?: CSSProperties;
  ref?: Ref<HTMLDivElement>;
};

/** 16 px a level, less from the sixth on, so a deep tree keeps room for its names. */
const LEVELS = { base: 4, step: 16, cap: 5, small: 6, compressed: 8 } as const;

const stop = (e: SyntheticEvent) => e.stopPropagation();

/**
 * One row of a tree or a flat list, as drawn: the tree around it keeps the keys, the focus and which rows exist, and passes
 * roles and handlers of its own through. ROW_H and ROW_H_2 (theme/tokens.ts) are its heights.
 */
export function TreeRow({ name, depth, open, onToggle, toggleTestId, icon, remark, second, state, actions, selected = false, focused = false, dimmed = false, style, testId, className, ref, ...rest }: TreeRowProps) {
  return (
    <div
      role="treeitem"
      aria-level={depth === undefined ? undefined : depth + 1}
      aria-expanded={open}
      aria-selected={selected}
      {...rest}
      ref={ref}
      className={cx('ui-row', 'ui-tree-row', second != null && 'ui-tree-row--two', selected && 'is-selected', focused && 'is-focus', dimmed && 'is-dimmed', className)}
      style={depth === undefined ? style : { ...style, paddingLeft: indentFor(depth, LEVELS) }}
      data-testid={testId}
    >
      {depth === undefined ? null : (
        <span className="ui-tree-row__chevron" aria-hidden="true" data-testid={open === undefined ? undefined : toggleTestId} onClick={open !== undefined && onToggle ? (e) => { e.stopPropagation(); onToggle(); } : undefined} onDoubleClick={open !== undefined && onToggle ? stop : undefined}>
          {open === undefined ? null : <Icon name="chevron-right" size={12} className={open ? 'is-open' : undefined} />}
        </span>
      )}
      {icon != null ? <span className="ui-tree-row__icon">{icon}</span> : null}
      <span className="ui-tree-row__text">
        <span className="ui-tree-row__line">
          <Clip className="ui-tree-row__name">{name}</Clip>
          {remark != null ? <Clip className="ui-tree-row__remark">{remark}</Clip> : null}
        </span>
        {second != null ? <Clip className="ui-tree-row__second">{second}</Clip> : null}
      </span>
      {actions != null ? <span className="ui-tree-row__actions" onClick={stop} onDoubleClick={stop} onKeyDown={stop}>{actions}</span> : null}
      {state != null ? <span className="ui-tree-row__state">{state}</span> : null}
    </div>
  );
}
