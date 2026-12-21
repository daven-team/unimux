import { ICONS, type IconDef, type IconName } from './icons/registry';
import type { CommonProps } from './types';
import { cx } from './cx';
import './Icon.css';

export type IconSize = 12 | 14 | 16 | 20;

export type IconProps = CommonProps & {
  name: IconName;
  /** Pixel size (16 by default). */
  size?: IconSize;
  /** An accessible name; without it the icon is decoration and hidden from assistive technology. */
  title?: string;
};

/** One icon of the registry, drawn in the current text colour with the one 1.5 px stroke of the design system. */
export function Icon({ name, size = 16, title, testId, className }: IconProps) {
  const def: IconDef = ICONS[name];
  const box = def.viewBox ?? 16;
  const a11y = title ? { role: 'img' } : { 'aria-hidden': true as const, focusable: 'false' as const };
  return (
    <svg
      className={cx('ui-icon', className)}
      width={size}
      height={size}
      viewBox={`0 0 ${box} ${box}`}
      fill={def.fill ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      data-testid={testId}
      data-icon={name}
      {...a11y}
    >
      {title ? <title>{title}</title> : null}
      {def.d.map((d, i) => <path key={i} d={d} vectorEffect="non-scaling-stroke" />)}
    </svg>
  );
}
