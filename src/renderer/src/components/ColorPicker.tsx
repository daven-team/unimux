import { useEffect, useRef, useState } from 'react';
import { PICKER_COLORS } from '../../../shared/state';
import { useI18n } from '../i18n';
import { Button, Input, Popover, useFocusTrap } from '../ui';
import { cx } from '../ui/cx';
import './colorPicker.css';

const HEX = /^#[0-9a-f]{6}$/i;

/**
 * A round swatch that opens a small palette with a hex field (instead of the system colour dialog). Without a value the swatch is
 * an empty circle and the palette starts with its first colour. `onClear` adds a "Usuń kolor" row.
 */
export function ColorPicker({ value: chosen, onChange, label, onClear }: {
  value: string | undefined; onChange(color: string): void; label?: string; onClear?: () => void;
}) {
  const value = chosen ?? PICKER_COLORS[0];
  const { tr } = useI18n();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const palette = useRef<HTMLDivElement>(null);
  useEffect(() => setDraft(value), [value]);
  // The palette takes the keyboard, on the colour in use, and gives it back to the swatch. The popover is hidden while it is
  // measured, so the focus can move in only in the next frame.
  useFocusTrap(palette, open);
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      const el = palette.current;
      (el?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? el?.querySelector<HTMLElement>('button'))?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);
  const close = () => setOpen(false);
  const type = (color: string) => { setDraft(color); if (HEX.test(color)) onChange(color.toLowerCase()); };
  return <>
    <button type="button" ref={setTrigger} className={cx('color-swatch', !chosen && 'is-empty')} style={chosen ? { background: chosen } : undefined} data-user-color={chosen ? '' : undefined} aria-label={label ?? tr('Wybierz kolor')} title={chosen ?? label} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((v) => !v)} />
    <Popover open={open} anchor={trigger} onClose={close} ariaLabel={tr('Wybierz kolor')} testId="color-picker">
      <div className="color-pop" ref={palette}>
        <div className="color-grid">
          {PICKER_COLORS.map((color) => (
            <button key={color} type="button" className="color-dot" style={{ background: color }} data-user-color="" aria-label={color} aria-pressed={color.toLowerCase() === chosen?.toLowerCase()} title={color} onClick={() => { onChange(color); close(); }} />
          ))}
        </div>
        <label className="color-custom">
          <span>{tr('Własny kolor')}</span>
          <Input size="sm" value={draft} maxLength={7} onChange={type} onBlur={() => setDraft(value)} />
        </label>
        {onClear && <Button variant="ghost" size="sm" onClick={() => { onClear(); close(); }}>{tr('Usuń kolor')}</Button>}
      </div>
    </Popover>
  </>;
}
