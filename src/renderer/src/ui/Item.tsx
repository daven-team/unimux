import { useContext, useLayoutEffect, useRef, type ButtonHTMLAttributes, type HTMLAttributes, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref } from 'react';
import { Clip } from './Clip';
import { Icon } from './Icon';
import type { IconName } from './icons/registry';
import { ITEM_FOCUS_ATTR, PanelListContext } from './Panel';
import type { CommonProps } from './types';
import { cx } from './cx';
import './Item.css';

type NativeDivProps = Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'style' | 'children' | 'title' | 'role' | 'onClick' | 'onKeyDown'>;

export type ItemProps = CommonProps & NativeDivProps & {
  title: ReactNode;
  /** An icon, avatar or provider mark before the text. */
  media?: ReactNode;
  /** A second line under the title (a path, a summary). */
  description?: ReactNode;
  /** Short trailing text or a badge (a time, a count, a state). */
  meta?: ReactNode;
  /** What is chosen now, one word or a number, grey at the end. It gives way before the name, and its tooltip has the whole of it while it is cut. */
  value?: string | number;
  /**
   * Buttons at the row's end, shown on hover and focus-within; their clicks never reach `onClick`. Inside a listbox an
   * option cannot hold buttons, so there they are pointer shortcuts out of the tab order and hidden from screen readers:
   * offer the same commands in `onContextMenu` (Shift+F10 and the menu key open it on the focused row).
   */
  actions?: ReactNode;
  /** The actions are the state of the row or the one thing to do with it: they show without a pointer over it. */
  keepsActions?: boolean;
  /**
   * How high the row is at least: one `line` (--control-h-md, the default), `two` beside a face (--item-h-two), a `setting` with its
   * control at the end (--item-h-setting), `sub` under another row (--item-h-sub): its text stands under the name of that row, its media
   * in the column of the face, which is --item-lead wide (--list-face, unless the list says otherwise). `row` is a setting in a narrow
   * panel, one line with a `value` (--item-h-row, in a `RowCard`); `card` is a card of its own with two lines of description
   * (--item-h-card), for a grid of things to take. A virtual list, which places its rows itself, draws them with the class `ui-row`.
   */
  density?: 'line' | 'two' | 'setting' | 'sub' | 'row' | 'card';
  /**
   * For narrow panels: `meta` stands at the end of the title, so the description has the whole row, and the actions (`IconButton`s of
   * size `xs`) take its place while the row is under the pointer or reached with the keyboard. The row keeps its height.
   */
  swapsMeta?: boolean;
  selected?: boolean;
  /** Runs on a click anywhere on the row except the actions, and on Enter or Space on the focused row. */
  onClick?: (e: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) => void;
  /** Inside a listbox the id goes to the option itself, so a search field can name it in aria-activedescendant. */
  id?: string;
  onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void;
  /** Where the user is, without the fill: a row under this one has it. The name is a step stronger. */
  'aria-current'?: 'true';
  draggable?: boolean;
  ref?: Ref<HTMLDivElement>;
};

/** The icon of a thing that has no face, as large as one: the media of a `card`. */
export const ItemGlyph = ({ icon }: { icon: IconName }) => <span className="ui-item-glyph"><Icon name={icon} size={20} /></span>;

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]';

/**
 * One row of a panel list, the full-row hit area pattern: the whole row is the clickable element (slots .ui-item-media,
 * .ui-item-title, .ui-item-description, .ui-item-meta and the trailing .ui-item-actions). Inside a PanelList 'listbox' it
 * is an option with aria-selected, inside a 'tree' a treeitem with aria-selected, inside a 'list' a listitem with
 * aria-current when selected; outside any PanelList a plain row. An `id` goes on the element with the role (inside a
 * listbox the option, so aria-activedescendant can name it).
 */
export function Item({ title, media, description, meta, value, actions, keepsActions = false, swapsMeta = false, density = 'line', selected = false, onClick, onKeyDown, onContextMenu, draggable, 'aria-current': current, id, testId, className, ref, ...rest }: ItemProps) {
  const listRole = useContext(PanelListContext);
  const actionsRef = useRef<HTMLDivElement | null>(null);
  const listbox = listRole === 'listbox';
  const roving = listbox || listRole === 'tree';

  // An option cannot own buttons, so inside a listbox the actions sit beside it, hidden from screen readers and out of
  // the tab order (see `actions`).
  useLayoutEffect(() => {
    if (!listbox || !actionsRef.current) return;
    for (const el of actionsRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)) el.tabIndex = -1;
  });

  // A fill under the pointer says that something can be pressed: the row, or the buttons that come with it.
  const isPlain = !onClick && !rest.onMouseDown && (actions == null || keepsActions);

  const fromActions = (target: EventTarget) => target instanceof Node && !!actionsRef.current?.contains(target);
  const handleClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!onClick || fromActions(e.target)) return;
    onClick(e);
  };
  const handleKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    onKeyDown?.(e);
    if (e.defaultPrevented || e.target !== e.currentTarget || !onClick) return;
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    onClick(e);
  };

  // With swapsMeta an empty one keeps the title clear of the actions.
  const metaSlot = meta != null || (swapsMeta && actions != null) ? <span className="ui-item-meta">{meta}</span> : null;
  const body = (
    <>
      {media != null || density === 'sub' ? <span className="ui-item-media">{media}</span> : null}
      <span className="ui-item-text">
        {swapsMeta ? <span className="ui-item-head"><span className="ui-item-title">{title}</span>{metaSlot}</span> : <span className="ui-item-title">{title}</span>}
        {description != null ? <span className="ui-item-description">{description}</span> : null}
      </span>
      {value != null ? <Clip className="ui-item-value">{value}</Clip> : null}
      {swapsMeta ? null : metaSlot}
    </>
  );
  const focusProps = {
    [ITEM_FOCUS_ATTR]: '',
    onKeyDown: handleKeyDown,
    // A roving list (listbox, tree) owns the tab stop; elsewhere every clickable row is one.
    ...(roving ? {} : { tabIndex: onClick ? 0 : undefined }),
  };
  const rowRole = listRole === 'tree' ? 'treeitem' : listRole === 'list' ? 'listitem' : undefined;
  const actionSlot = actions != null
    ? <div ref={actionsRef} className="ui-item-actions" aria-hidden={listbox ? true : undefined}>{actions}</div>
    : null;

  if (listbox) {
    return (
      <div {...rest} ref={ref} className={cx('ui-row', 'ui-item', `ui-item--${density}`, keepsActions && 'ui-item--keeps-actions', swapsMeta && 'ui-item--swaps', selected && 'is-selected', onClick && 'is-clickable', isPlain && 'is-plain', className)} data-testid={testId} draggable={draggable} onClick={handleClick} onContextMenu={onContextMenu}>
        <div {...focusProps} id={id} role="option" aria-selected={selected} className="ui-item-row">{body}</div>
        {actionSlot}
      </div>
    );
  }
  return (
    <div
      {...rest}
      {...focusProps}
      id={id}
      ref={ref}
      role={rowRole}
      aria-selected={listRole === 'tree' ? selected : undefined}
      aria-current={listRole !== 'tree' && selected ? true : current}
      className={cx('ui-row', 'ui-item', `ui-item--${density}`, keepsActions && 'ui-item--keeps-actions', swapsMeta && 'ui-item--swaps', selected && 'is-selected', onClick && 'is-clickable', isPlain && 'is-plain', className)}
      data-testid={testId}
      draggable={draggable}
      onClick={handleClick}
      onContextMenu={onContextMenu}
    >
      <span className="ui-item-row">{body}</span>
      {actionSlot}
    </div>
  );
}

type NativeButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'style' | 'children' | 'title' | 'type'>;

export type ItemButtonProps = CommonProps & NativeButtonProps & Pick<ItemProps, 'title' | 'media' | 'description' | 'meta' | 'value' | 'density'> & {
  /** What a press brings: another page (the default), a menu or a window; `null` for a row that only does something. */
  iconRight?: IconName | null;
  ref?: Ref<HTMLButtonElement>;
};

/** A row that is one button: it opens a page, a menu, or with `aria-expanded` what stands under it. One with buttons of its own is an `Item`. */
export function ItemButton({ title, media, description, meta, value, density = 'setting', iconRight = 'chevron-right', testId, className, ref, ...rest }: ItemButtonProps) {
  return (
    <button {...rest} ref={ref} type="button" className={cx('ui-row', 'ui-item', 'ui-item--button', `ui-item--${density}`, 'is-clickable', className)} data-testid={testId}>
      <span className="ui-item-row">
        {media != null ? <span className="ui-item-media">{media}</span> : null}
        <span className="ui-item-text">
          <span className="ui-item-title">{title}</span>
          {description != null ? <span className="ui-item-description">{description}</span> : null}
        </span>
        {value != null ? <Clip className="ui-item-value">{value}</Clip> : null}
        {meta != null ? <span className="ui-item-meta">{meta}</span> : null}
        {iconRight ? <Icon name={iconRight} size={14} className={cx('ui-item-arrow', iconRight === 'chevron-right' && 'ui-item-arrow--turns')} /> : null}
      </span>
    </button>
  );
}
