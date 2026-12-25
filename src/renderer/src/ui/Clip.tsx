import type { PointerEvent, ReactNode } from 'react';
import { cx } from './cx';
import './Clip.css';

/** The browser lays text out in steps of 1/64 px; what is less than one is no cut. */
const SLACK = 1 / 64;

/** Whether a line of text has no room for the whole of it. Not by `scrollWidth`: it is rounded, and the ellipsis comes for a twentieth of a pixel already. */
export function isCut(el: Element): boolean {
  const text = document.createRange();
  text.selectNodeContents(el);
  return text.getBoundingClientRect().width > el.getBoundingClientRect().width + SLACK;
}

/**
 * One line of text that ends with an ellipsis where the room ends; its tooltip has the whole of it, and only while it is cut.
 * `className` places it (its share of a flex row).
 */
export function Clip({ children, className }: { children: ReactNode; className?: string }) {
  const onPointerEnter = ({ currentTarget: el }: PointerEvent<HTMLSpanElement>) => {
    const cut = isCut(el);
    // The title of an earlier visit may be aside in the tooltip host (Tooltip.tsx): an empty one takes its place.
    if (cut || el.hasAttribute('title') || el.hasAttribute('data-mc-title')) el.title = cut ? el.textContent ?? '' : '';
  };
  return <span className={cx('ui-clip', className)} onPointerEnter={onPointerEnter}>{children}</span>;
}
