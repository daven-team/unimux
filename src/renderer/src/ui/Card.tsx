import { useId, type HTMLAttributes, type ReactNode, type Ref } from 'react';
import { useUiText } from './text';
import { IconButton } from './IconButton';
import { openMenuAt, useMenuOwner } from './ContextMenu';
import type { CommonProps, MenuItem } from './types';
import { cx } from './cx';
import './Card.css';

type NativeDivProps = Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'style' | 'children' | 'title'>;

export type CardProps = CommonProps & NativeDivProps & {
  /** The header text; the header shows when there is a title, actions or a menu. */
  title?: ReactNode;
  /** Controls at the right of the header (before the kebab button). */
  actions?: ReactNode;
  /** Items of the kebab menu ("Więcej akcji") at the right of the header. */
  menu?: MenuItem[];
  /** 'none' drops the body padding (a chart that runs to the edges); 'rows' is for settings and the items of a list, with a line between two. */
  padding?: 'none' | 'md' | 'rows';
  children?: ReactNode;
  ref?: Ref<HTMLDivElement>;
};

/** A group of content on the card surface, with an optional header (title, actions, kebab menu). */
export function Card({ title, actions, menu, padding = 'md', children, testId, className, ref, ...rest }: CardProps) {
  const tr = useUiText();
  const owner = `ui-card-${useId()}`;
  const menuOpen = useMenuOwner() === owner;
  const hasMenu = !!menu && menu.length > 0;
  const header = title != null || actions != null || hasMenu;
  return (
    <div {...rest} ref={ref} className={cx('ui-card', padding === 'none' && 'ui-card--flush', padding === 'rows' && 'ui-card--rows', className)} data-testid={testId}>
      {header ? (
        <div className="ui-card__header">
          <div className="ui-card__title">{title}</div>
          {actions != null || hasMenu ? (
            <div className="ui-card__actions">
              {actions}
              {hasMenu ? (
                <IconButton
                  icon="more-horizontal"
                  label={tr('Więcej akcji')}
                  size="sm"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  onClick={(e) => openMenuAt(e.currentTarget, menu, { owner })}
                />
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="ui-card__body">{children}</div>
    </div>
  );
}
