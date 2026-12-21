import type { CSSProperties } from 'react';
import { useUiText } from './text';
import type { CommonProps } from './types';
import { cx } from './cx';
import './Skeleton.css';

export type SkeletonProps = CommonProps & {
  /** Width of the placeholder (a number is pixels); it fills the width it gets by default. Of several lines the last is shorter. */
  width?: number | string;
  /** Height of a single block in pixels (one line of text by default). */
  height?: number;
  /** Draws this many text lines instead of one block. */
  lines?: number;
  radius?: 'sm' | 'lg';
};

const px = (v: number | string | undefined) => (typeof v === 'number' ? `${v}px` : v);

/** A placeholder in the shape of content that is still loading; screen readers hear "Wczytywanie…" once. */
export function Skeleton({ width, height, lines, radius = 'sm', testId, className }: SkeletonProps) {
  const tr = useUiText();
  const count = lines !== undefined ? Math.max(1, Math.floor(lines)) : 0;
  const size: CSSProperties | undefined = width !== undefined ? { width: px(width) } : undefined;
  const block: CSSProperties | undefined = height !== undefined ? { height: px(height) } : undefined;
  return (
    <div className={cx('ui-skeleton', count > 0 && 'ui-skeleton--lines', `ui-skeleton--${radius}`, className)} style={size} aria-busy="true" data-testid={testId}>
      <span className="ui-skeleton__label">{tr('Wczytywanie…')}</span>
      {count > 0
        ? Array.from({ length: count }, (_, i) => <span key={i} className="ui-skeleton__bar" aria-hidden="true" />)
        : <span className="ui-skeleton__bar ui-skeleton__block" aria-hidden="true" style={block} />}
    </div>
  );
}
