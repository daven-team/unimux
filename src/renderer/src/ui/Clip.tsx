import type { PointerEvent, ReactNode } from 'react';
import { cx } from './cx';
import './Clip.css';

/**
 * One line of text that ends with an ellipsis where the room ends; its tooltip has the whole of it, and only while it is cut.
 * `className` places it (its share of a flex row).
 */
export function Clip({ children, className }: { children: ReactNode; className?: string }) {
  const onPointerEnter = ({ currentTarget: el }: PointerEvent<HTMLSpanElement>) => {
    const isCut = el.scrollWidth > el.clientWidth;
    // The title of an earlier visit may be aside in the tooltip host (Tooltip.tsx): an empty one takes its place.
    if (isCut || el.hasAttribute('title') || el.hasAttribute('data-mc-title')) el.title = isCut ? el.textContent ?? '' : '';
  };
  return <span className={cx('ui-clip', className)} onPointerEnter={onPointerEnter}>{children}</span>;
}
