import type { HTMLAttributes, ReactNode, Ref } from 'react';
import { chipTone, toneStyle } from './Chip';
import { Icon } from './Icon';
import type { IconName } from './icons/registry';
import type { CommonProps, ProviderId, Tone } from './types';
import { cx } from './cx';
import './Chip.css';

type NativeSpanProps = Omit<HTMLAttributes<HTMLSpanElement>, 'className' | 'style' | 'children'>;

export type BadgeProps = CommonProps & NativeSpanProps & {
  /** The colour role; defaults to 'provider' when `provider` is set, else 'neutral'. */
  tone?: Tone;
  /** With tone 'provider': whose colour tints the text and the dot. */
  provider?: ProviderId;
  /** A 6 px dot in the tone's colour before the text (a state: working, waiting, failed). */
  dot?: boolean;
  /** A number over an icon: round and filled with the tone, so it is seen at the size it has there. */
  solid?: boolean;
  /** An icon before the text, in place of the dot (a branch, a tag). */
  icon?: IconName;
  children?: ReactNode;
  ref?: Ref<HTMLSpanElement>;
};

/** A smaller, read-only chip for a state or a count; never removable. */
export function Badge({ tone, provider, dot = false, solid = false, icon, children, testId, className, ref, ...rest }: BadgeProps) {
  const shown = chipTone(tone, provider);
  return (
    <span {...rest} ref={ref} className={cx('ui-chip', `ui-chip--${shown}`, 'ui-badge', solid && 'ui-badge--solid', className)} style={toneStyle(shown, provider)} data-testid={testId}>
      {icon ? <Icon name={icon} size={12} /> : dot ? <span className="ui-chip-dot ui-badge-dot" aria-hidden="true" /> : null}
      <span className="ui-chip__label">{children}</span>
    </span>
  );
}
