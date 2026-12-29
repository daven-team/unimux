import { useId, useRef } from 'react';
import { menuOwner, openMenuAt, useMenuOwner } from './ContextMenu';
import { IconButton } from './IconButton';
import { useUiText } from './text';
import type { CommonProps, IconButtonSize, MenuItem } from './types';

export type MoreButtonProps = CommonProps & {
  /** Nothing is drawn without items. */
  items: readonly MenuItem[] | undefined;
  /** "Więcej" by default; name the thing where several stand on one screen. */
  label?: string;
  size?: IconButtonSize;
};

/** The "..." of a head, a page or a row: opens its menu (drawn by the window's ContextMenuHost), a second click closes it. */
export function MoreButton({ items, label, size = 'md', testId, className }: MoreButtonProps) {
  const tr = useUiText();
  const id = useId();
  const isOpen = useMenuOwner() === id;
  // The press outside a menu closes it before the click comes, which would open it again.
  const wasOpen = useRef(false);
  if (!items?.length) return null;
  return (
    <IconButton
      icon="more-horizontal"
      label={label ?? tr('Więcej')}
      size={size}
      className={className}
      testId={testId}
      aria-haspopup="menu"
      aria-expanded={isOpen}
      onPointerDown={() => { wasOpen.current = menuOwner() === id; }}
      onClick={(e) => {
        // A click made by a key has no press before it: a press that ended elsewhere must not swallow it.
        const isClosing = wasOpen.current && e.detail > 0;
        wasOpen.current = false;
        if (!isClosing) openMenuAt(e.currentTarget, items, { owner: id });
      }}
    />
  );
}
