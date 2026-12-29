import { useEffect, useRef, type CSSProperties, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { Icon } from './Icon';
import { SectionLabel } from './SectionLabel';
import type { CommonProps } from './types';
import { cx } from './cx';
import './Suggest.css';

export type SuggestItem = {
  id: string;
  label: ReactNode;
  /** Said quietly at the end of the row (a path, a kind). */
  note?: ReactNode;
  icon?: ReactNode;
  /** The name of its group; items of one group stand together. */
  group?: string;
  disabled?: boolean;
  title?: string;
  testId?: string;
};

export type SuggestProps = CommonProps & {
  /** The field names it (aria-controls), and its row in use as `<id>-<index>` (aria-activedescendant). */
  id: string;
  ariaLabel: string;
  items: readonly SuggestItem[];
  /** The row the keys are on. */
  active: number;
  onPick: (index: number) => void;
  /** The pointer came over a row. */
  onActive?: (index: number) => void;
  /** The id of the item that is set now: it has a check. Without it the row in use is the selected one for a screen reader. */
  chosen?: string;
  /** Where it floats; without it it stands in its place. */
  style?: CSSProperties;
  /** A part of a popover, whose frame it stands in: it draws none of its own. */
  plain?: boolean;
  /** A long name goes on in the next line, and no note is cut: names that differ only at their end. */
  wraps?: boolean;
  /** Without a field it takes the focus and the keys itself. */
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  ref?: Ref<HTMLDivElement>;
};

/** The list under a field: the field keeps the focus and the keys, this draws the rows and takes the presses. */
export function Suggest({ id, ariaLabel, items, active, onPick, onActive, chosen, style, plain = false, wraps = false, onKeyDown, testId, className, ref }: SuggestProps) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.querySelector('.is-focused')?.scrollIntoView?.({ block: 'nearest' }); }, [active]);
  const setList = (el: HTMLDivElement | null) => {
    list.current = el;
    if (typeof ref === 'function') ref(el);
    else if (ref) ref.current = el;
  };
  if (items.length === 0) return null;
  const row = (item: SuggestItem, index: number) => (
    <div
      key={item.id}
      id={`${id}-${index}`}
      role="option"
      aria-selected={chosen === undefined ? index === active : item.id === chosen}
      aria-disabled={item.disabled || undefined}
      className={cx('ui-suggest__row', index === active && 'is-focused')}
      title={item.title}
      data-testid={item.testId}
      onPointerMove={() => { if (!item.disabled && index !== active) onActive?.(index); }}
      onClick={() => { if (!item.disabled) onPick(index); }}
    >
      {item.icon != null ? <span className="ui-suggest__icon">{item.icon}</span> : null}
      <span className="ui-suggest__label">{item.label}</span>
      {item.note != null ? <span className="ui-suggest__note">{item.note}</span> : null}
      {chosen !== undefined ? <span className="ui-suggest__check" aria-hidden="true">{item.id === chosen ? <Icon name="check" size={14} /> : null}</span> : null}
    </div>
  );
  const groups: { name?: string; rows: ReactNode[] }[] = [];
  items.forEach((item, i) => {
    if (i === 0 || item.group !== items[i - 1].group) groups.push({ name: item.group, rows: [] });
    groups[groups.length - 1].rows.push(row(item, i));
  });
  return (
    // A press must not take the focus from the field.
    <div
      ref={setList} id={id} role="listbox" aria-label={ariaLabel} className={cx('ui-suggest', plain && 'ui-suggest--plain', wraps && 'ui-suggest--wraps', style && 'is-floating', className)} style={style} data-testid={testId}
      {...(onKeyDown && { tabIndex: 0, 'aria-activedescendant': `${id}-${active}`, onKeyDown })} onMouseDown={(e) => e.preventDefault()}
    >
      {groups.map((group, i) => group.name === undefined ? group.rows : (
        <div key={`group-${i}`} role="group" aria-label={group.name}><div aria-hidden="true"><SectionLabel>{group.name}</SectionLabel></div>{group.rows}</div>
      ))}
    </div>
  );
}
