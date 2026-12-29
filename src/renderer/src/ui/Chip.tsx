import type { CSSProperties, HTMLAttributes, MouseEvent, ReactNode, Ref } from 'react';
import { providerVar } from '../theme/tokens';
import { useUiText } from './text';
import { Icon } from './Icon';
import { IconButton } from './IconButton';
import type { IconName } from './icons/registry';
import type { CommonProps, ProviderId, Tone } from './types';
import { cx } from './cx';
import './Chip.css';

type NativeSpanProps = Omit<HTMLAttributes<HTMLSpanElement>, 'className' | 'style' | 'children' | 'onClick'>;

export type ChipProps = CommonProps & NativeSpanProps & {
  /** The colour role; defaults to 'provider' when `provider` is set, else 'neutral'. */
  tone?: Tone;
  /** With tone 'provider': whose colour tints the text and the dot (unknown ids and endpoints take --provider-custom). */
  provider?: ProviderId;
  /** An icon before the text (in place of the provider dot). */
  icon?: IconName;
  /** Renders a small remove button after the text. */
  onRemove?: () => void;
  /** The name of the remove button ("Usuń" by default); chips in a row name what each one removes. */
  removeLabel?: string;
  /** The chip is a button (a state that can be changed); not together with `onRemove`. */
  onClick?: (e: MouseEvent<HTMLElement>) => void;
  disabled?: boolean;
  children?: ReactNode;
  ref?: Ref<HTMLSpanElement>;
};

/** The tone a chip or badge shows: an explicit tone, else 'provider' when a provider is given, else 'neutral'. */
export function chipTone(tone: Tone | undefined, provider: ProviderId | undefined): Tone {
  return tone ?? (provider ? 'provider' : 'neutral');
}

/** The inline style of a provider tone: its colour token in --ui-tone (the CSS tints text and dot with it). */
export function toneStyle(tone: Tone, provider: ProviderId | undefined): CSSProperties | undefined {
  return tone === 'provider' ? ({ '--ui-tone': providerVar(provider ?? 'custom') } as CSSProperties) : undefined;
}

/** A small label in a tone (a filter, a tag, a provider); with `onRemove` it gets a remove button, with `onClick` it is a button. */
export function Chip({ tone, provider, icon, onRemove, removeLabel, onClick, disabled, children, testId, className, ref, ...rest }: ChipProps) {
  const tr = useUiText();
  const shown = chipTone(tone, provider);
  const label = <span className="ui-chip__label">{children}</span>;
  if (onClick) {
    return (
      <button {...rest} ref={ref as Ref<HTMLButtonElement>} type="button" disabled={disabled} className={cx('ui-chip', `ui-chip--${shown}`, 'ui-chip--button', className)} style={toneStyle(shown, provider)} data-testid={testId} onClick={onClick}>
        {icon ? <Icon name={icon} size={12} /> : null}
        {label}
      </button>
    );
  }
  return (
    <span {...rest} ref={ref} className={cx('ui-chip', `ui-chip--${shown}`, onRemove && 'ui-chip--removable', className)} style={toneStyle(shown, provider)} data-testid={testId}>
      {icon ? <Icon name={icon} size={12} /> : shown === 'provider' ? <span className="ui-chip-dot" aria-hidden="true" /> : null}
      {label}
      {onRemove ? <IconButton className="ui-chip__remove" icon="close" label={removeLabel ?? tr('Usuń')} size="sm" onClick={(e) => { e.stopPropagation(); onRemove(); }} /> : null}
    </span>
  );
}
