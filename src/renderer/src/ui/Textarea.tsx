import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type Ref, type TextareaHTMLAttributes } from 'react';
import { useFieldControl } from './Field';
import type { CommonProps } from './types';
import { cx } from './cx';
import { hasLongWord, LONG_WORD } from './longWords';
import './Input.css';

type NativeTextareaProps = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'className' | 'style' | 'value' | 'onChange' | 'children' | 'rows' | 'placeholder' | 'onKeyDown'>;

export type TextareaProps = CommonProps & NativeTextareaProps & {
  value: string;
  onChange: (value: string) => void;
  /** Visible lines (3 by default); with autoGrow the smallest height. */
  rows?: number;
  /** Grows with the text up to maxRows lines, then scrolls. */
  autoGrow?: boolean;
  /** The most lines autoGrow shows before it scrolls (8 by default). */
  maxRows?: number;
  placeholder?: string;
  /** The box around it has the look of the field (the composer of a chat): only the text is drawn. */
  bare?: boolean;
  /** Marks the field invalid; inside a Field with an error this is the default. */
  invalid?: boolean;
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  ref?: Ref<HTMLTextAreaElement>;
};

/** The height a textarea needs for its text, capped at `maxRows` lines; `overflow` says whether the text is longer than that. */
export function autoGrowHeight(scrollHeight: number, lineHeight: number, chrome: number, rows: number, maxRows: number): { height: number; overflow: boolean } {
  const min = lineHeight * rows + chrome;
  const max = lineHeight * Math.max(rows, maxRows) + chrome;
  const wanted = Math.max(min, scrollHeight + chrome);
  return { height: Math.min(wanted, max), overflow: wanted > max };
}

/** Lets the field scroll when its text is longer than the most lines, or a low window gives it less than it asks for. */
function setOverflow(el: HTMLTextAreaElement, { height, overflow }: { height: number; overflow: boolean }): void {
  el.style.overflowY = overflow || el.offsetHeight < Math.floor(height) ? 'auto' : 'hidden';
}

/** A multi-line text field; `autoGrow` grows it with the text up to `maxRows` lines. */
export function Textarea({ value, onChange, rows = 3, autoGrow = false, maxRows = 8, placeholder, bare = false, invalid, onKeyDown, id, testId, className, ref, ...rest }: TextareaProps) {
  const field = useFieldControl({ id, describedBy: rest['aria-describedby'], invalid });
  const own = useRef<HTMLTextAreaElement | null>(null);
  /** The height autoGrow asked for, and whether the text is longer than that. */
  const wanted = useRef({ height: 0, overflow: false });
  const fit = () => {
    const el = own.current;
    if (!autoGrow || !el) return;
    const style = getComputedStyle(el);
    const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.45 || 0;
    // scrollHeight holds the padding but not the border; the box height (border-box) holds both.
    const padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
    const border = (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0);
    el.style.height = 'auto';
    wanted.current = autoGrowHeight(el.scrollHeight - padding, lineHeight, padding + border, rows, maxRows);
    el.style.height = `${wanted.current.height}px`;
    setOverflow(el, wanted.current);
  };
  useLayoutEffect(fit, [value, autoGrow, rows, maxRows]); // eslint-disable-line react-hooks/exhaustive-deps
  const latestFit = useRef(fit);
  useEffect(() => { latestFit.current = fit; });
  // The room for the field changes without a change of its text too (a request above the composer, a lower window), and in
  // another width the same text takes other lines.
  useEffect(() => {
    const el = own.current;
    if (!autoGrow || !el || typeof ResizeObserver === 'undefined') return;
    let width = el.offsetWidth;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      setOverflow(el, wanted.current);
      if (el.offsetWidth === width) return;
      width = el.offsetWidth;
      cancelAnimationFrame(frame);
      // Not in the callback itself: a new height there is an error of the observer. A hidden field has no lines to count.
      if (width > 0) frame = requestAnimationFrame(() => latestFit.current());
    });
    // The scroll bar takes width from the inner box only, so it does not set the observer off again.
    observer.observe(el, { box: 'border-box' });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [autoGrow]);
  const setRef = (el: HTMLTextAreaElement | null) => {
    own.current = el;
    if (typeof ref === 'function') ref(el);
    else if (ref) (ref as { current: HTMLTextAreaElement | null }).current = el;
  };
  return (
    <textarea
      {...rest}
      {...field}
      ref={setRef}
      className={cx(bare ? 'ui-textarea--bare' : 'ui-input', 'ui-textarea', autoGrow && 'ui-textarea--auto', hasLongWord(value) && LONG_WORD, className)}
      value={value}
      rows={rows}
      placeholder={placeholder}
      data-testid={testId}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
    />
  );
}
