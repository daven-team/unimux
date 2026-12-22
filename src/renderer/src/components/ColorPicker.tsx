import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PICKER_COLORS } from '../../../shared/state';
import { useI18n } from '../i18n';
import { Button, Input, Popover, useFocusTrap } from '../ui';
import './colorPicker.css';

const HEX = /^#[0-9a-f]{6}$/i;

/**
 * A round swatch that opens a small palette with a hex field (instead of the system colour dialog). Optional: `swatch` content and
 * `swatchClassName` turn the trigger into something else (the icon tile of an SSH host), `onClear` adds a "Usuń kolor" row.
 */
export function ColorPicker({ value, onChange, label, swatch, swatchClassName, onClear }: {
  value: string; onChange(color: string): void; label?: string; swatch?: ReactNode; swatchClassName?: string; onClear?: () => void;
}) {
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
    <button type="button" ref={setTrigger} className={swatchClassName ? `color-swatch ${swatchClassName}` : 'color-swatch'} style={{ background: value }} data-user-color="" aria-label={label ?? tr('Wybierz kolor')} title={swatch ? label : value} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{swatch}</button>
    <Popover open={open} anchor={trigger} onClose={close} ariaLabel={tr('Wybierz kolor')} testId="color-picker">
      <div className="color-pop" ref={palette}>
        <div className="color-grid">
          {PICKER_COLORS.map((color) => (
            <button key={color} type="button" className="color-dot" style={{ background: color }} data-user-color="" aria-label={color} aria-pressed={color.toLowerCase() === value.toLowerCase()} title={color} onClick={() => { onChange(color); close(); }} />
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
