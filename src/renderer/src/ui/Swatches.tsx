import { useUiText } from './text';
import type { CommonProps } from './types';
import { cx } from './cx';
import './Swatches.css';

export type SwatchesProps = CommonProps & {
  colors: readonly string[];
  /** The colour in use; none of them is marked without it. */
  value?: string;
  onPick: (color: string) => void;
  ariaLabel: string;
};

/** The colours to choose from, as round dots; the one in use has a ring. */
export function Swatches({ colors, value, onPick, ariaLabel, testId, className }: SwatchesProps) {
  const tr = useUiText();
  return (
    <div role="group" aria-label={ariaLabel} className={cx('ui-swatches', className)} data-testid={testId}>
      {colors.map((color) => (
        <button key={color} type="button" className="ui-swatch" style={{ background: color }} data-user-color="" aria-label={tr('Kolor {color}', { color })} aria-pressed={color.toLowerCase() === value?.toLowerCase()} title={color} onClick={() => onPick(color)} />
      ))}
    </div>
  );
}
