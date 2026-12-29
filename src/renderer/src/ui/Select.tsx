import { Children, Fragment, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type SelectHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { useFieldControl } from './Field';
import { CONTROL_H } from '../theme/sizes.gen';
import { Icon } from './Icon';
import { useLayer, usePortalHost } from './layers';
import { cx } from './cx';
import './SectionLabel.css';
import './Suggest.css';
import './Select.css';

export type SelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, 'onChange'> & {
  onChange?: (event: { target: { value: string } }) => void;
  /** The trigger's data-testid (default `select-trigger`). */
  testId?: string;
  /** A line above the options that says what is chosen here; it names the list. */
  heading?: string;
  /** What the closed select says of the chosen option, where its group is not in sight. */
  chosenLabel?: string;
};
type Option = { value: string; label: ReactNode; disabled?: boolean; title?: string; lang?: string; group?: string };

/** Height of one option row (--control-h-md; a compact window has less), for the first placement guess before the list is measured. */
const OPTION_H = CONTROL_H;
/** The tallest the list gets before it scrolls. */
const LIST_MAX_H = 260;

/**
 * Shared, keyboard-accessible listbox with the same controlled value API as a select; an `optgroup` gets a small heading. Inside a Field it takes the Field's
 * id, hint and error. The trigger keeps the `styled-select` class as a hook for the 1.2.8 layout rules in styles.css until those
 * surfaces move to the design system.
 */
export function Select({ children, value, onChange, className, disabled, autoFocus, id: ownId, style, title, testId, heading, chosenLabel, ...props }: SelectProps) {
  const field = useFieldControl({ id: ownId, describedBy: props['aria-describedby'] });
  const id = field.id;
  const options: Option[] = [];
  const collect = (nodes: ReactNode, group?: string) => Children.forEach(nodes, (node) => {
    if (!isValidElement<{ value?: string | number; label?: string; children?: ReactNode; disabled?: boolean; title?: string; lang?: string }>(node)) return;
    if (node.type === 'option') options.push({ value: String(node.props.value ?? ''), label: node.props.children, disabled: node.props.disabled, title: node.props.title, lang: node.props.lang, group });
    else collect(node.props.children, node.type === 'optgroup' ? node.props.label : group);
  });
  collect(children);
  /** The options in runs of one group; those outside an `optgroup` have none. */
  const groups = options.reduce<{ label?: string; from: number; options: Option[] }[]>((all, option, index) => {
    if (index > 0 && option.group === options[index - 1].group) all[all.length - 1].options.push(option);
    else all.push({ label: option.group, from: index, options: [option] });
    return all;
  }, []);
  const selected = options.findIndex((option) => option.value === String(value));
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [position, setPosition] = useState({ left: 0, top: 0, width: 200, maxHeight: LIST_MAX_H });
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const search = useRef({ text: '', time: 0 });
  const listId = useId();
  const enabled = options.map((option, index) => option.disabled ? -1 : index).filter((index) => index >= 0);
  const close = () => { setOpen(false); trigger.current?.focus(); };
  const choose = (index: number) => { if (!options[index] || options[index].disabled) return; onChange?.({ target: { value: options[index].value } }); close(); };
  const show = () => { if (!enabled.length) return; setActive(selected >= 0 && !options[selected].disabled ? selected : enabled[0]); setOpen(true); };
  // The open list is an overlay layer: Esc closes it and only it (not a dialog or popover it was opened from).
  useLayer(open, close);
  // Inside a dialog the list renders into the dialog panel (above it, inside the aria-modal element), else into the body.
  const host = usePortalHost();
  useEffect(() => { if (autoFocus) trigger.current?.focus(); }, [autoFocus]);
  useLayoutEffect(() => {
    if (!open || !host) return;
    const bounds = trigger.current!.getBoundingClientRect();
    const longest = Math.max(0, ...Array.from(popup.current?.querySelectorAll<HTMLElement>('.ui-suggest__label') ?? []).map((label) => label.scrollWidth));
    const width = Math.min(Math.max(bounds.width, 200, longest + 60), window.innerWidth - 16);
    const height = Math.min(LIST_MAX_H, (options.length + (heading ? 1 : 0) + groups.filter((group) => group.label).length) * OPTION_H + 12);
    const below = window.innerHeight - bounds.bottom - 12;
    const above = below < height && bounds.top > below;
    const maxHeight = Math.min(LIST_MAX_H, above ? bounds.top - 12 : below);
    setPosition({ left: Math.max(8, Math.min(bounds.right - width, window.innerWidth - width - 8)), top: above ? Math.max(8, bounds.top - Math.min(height, maxHeight) - 4) : bounds.bottom + 4, width, maxHeight });
    popup.current?.focus({ preventScroll: true });
  }, [open, host]);
  useEffect(() => { if (open) popup.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' }); }, [open, active]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!trigger.current?.contains(event.target as Node) && !popup.current?.contains(event.target as Node)) setOpen(false); };
    const dismiss = () => setOpen(false);
    const scroll = (event: Event) => { if (!popup.current?.contains(event.target as Node)) dismiss(); };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', dismiss);
    window.addEventListener('blur', dismiss);
    document.addEventListener('scroll', scroll, true);
    return () => { window.removeEventListener('pointerdown', outside, true); window.removeEventListener('resize', dismiss); window.removeEventListener('blur', dismiss); document.removeEventListener('scroll', scroll, true); };
  }, [open]);
  return <>
    <button ref={trigger} id={id} data-testid={testId ?? 'select-trigger'} type="button" className={cx('ui-select', 'styled-select', className)} style={style} disabled={disabled} title={title ?? chosenLabel ?? (typeof options[selected]?.label === 'string' ? String(options[selected].label) : undefined)}
      aria-label={props['aria-label']} aria-labelledby={props['aria-labelledby']} aria-describedby={field['aria-describedby']} aria-invalid={field['aria-invalid']}
      aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined}
      onClick={() => open ? close() : show()}
      onKeyDown={(event) => { if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) { event.preventDefault(); show(); } }}>
      <span className="ui-select__value">{chosenLabel ?? options[selected]?.label ?? options[0]?.label}</span><Icon name="chevron-down" size={14} className="ui-select__chevron" />
    </button>
    {open && host && createPortal(<div ref={popup} id={listId} role="listbox" tabIndex={-1} data-testid="select-popup" className="ui-suggest is-floating" style={position}
      aria-label={heading ?? props['aria-label']} aria-labelledby={props['aria-labelledby'] ?? (heading ? undefined : id)} aria-activedescendant={`${listId}-${active}`}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Tab') {
          event.preventDefault(); setOpen(false);
          const focusable = Array.from(document.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]'))
            .filter((element) => !popup.current?.contains(element) && element.getClientRects().length > 0);
          const index = focusable.indexOf(trigger.current!);
          (focusable[index + (event.shiftKey ? -1 : 1)] ?? trigger.current)?.focus();
        }
        else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(active); }
        else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
          event.preventDefault();
          const index = enabled.indexOf(active);
          setActive(event.key === 'Home' ? enabled[0] : event.key === 'End' ? enabled[enabled.length - 1] : enabled[(index + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length]);
        } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
          const now = Date.now(); const text = (now - search.current.time > 700 ? '' : search.current.text) + event.key.toLowerCase();
          search.current = { text, time: now };
          const index = options.findIndex((option) => !option.disabled && String(option.label).toLowerCase().startsWith(text));
          if (index >= 0) setActive(index);
        }
      }}>
      {heading && <div className="ui-section-label" aria-hidden="true">{heading}</div>}
      {groups.map((group) => {
        const rows = group.options.map((option, i) => {
          const index = group.from + i;
          return <div key={option.value} id={`${listId}-${index}`} data-testid={`select-option-${option.value}`} role="option" data-index={index} aria-selected={index === selected} aria-disabled={option.disabled || undefined} data-state={index === active ? 'focused' : undefined}
            className={cx('ui-suggest__row', index === active && 'is-focused')} title={option.title} lang={option.lang}
            onPointerMove={() => { if (!option.disabled) setActive(index); }} onClick={() => choose(index)}>
            <span data-testid="select-label" className="ui-suggest__label">{option.label}</span><span className="ui-suggest__check" aria-hidden="true">{index === selected ? <Icon name="check" size={14} /> : null}</span>
          </div>;
        });
        if (!group.label) return <Fragment key={group.from}>{rows}</Fragment>;
        return <div key={group.from} role="group" aria-label={group.label}><div className="ui-section-label" aria-hidden="true">{group.label}</div>{rows}</div>;
      })}
    </div>, host)}
  </>;
}
