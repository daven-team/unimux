import type { HTMLAttributes, ReactNode, Ref } from 'react';
import { useUiText } from './text';
import { Icon } from './Icon';
import { IconButton } from './IconButton';
import type { IconName } from './icons/registry';
import type { CommonProps } from './types';
import { cx } from './cx';
import './Callout.css';

export type CalloutTone = 'info' | 'ok' | 'warning' | 'danger';

type NativeDivProps = Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'style' | 'children' | 'title' | 'role'>;

export type CalloutProps = CommonProps & NativeDivProps & {
  tone: CalloutTone;
  /** A short bold line above the text. */
  title?: string;
  /** Buttons under the text. */
  actions?: ReactNode;
  /** Renders a close button (labelled "Zamknij") at the right. */
  onDismiss?: () => void;
  children?: ReactNode;
  ref?: Ref<HTMLDivElement>;
};

const TONE_ICON: Record<CalloutTone, IconName> = { info: 'info', ok: 'ok', warning: 'warning', danger: 'danger' };

/** A note inside a page or dialog (a hint, a warning, an error) on the tone's soft fill; danger is announced as an alert. */
export function Callout({ tone, title, actions, onDismiss, children, testId, className, ref, ...rest }: CalloutProps) {
  const tr = useUiText();
  return (
    <div {...rest} ref={ref} className={cx('ui-callout', `ui-callout--${tone}`, className)} role={tone === 'danger' ? 'alert' : 'note'} data-testid={testId}>
      <span className="ui-callout__icon"><Icon name={TONE_ICON[tone]} size={16} /></span>
      <div className="ui-callout__content">
        {title ? <div className="ui-callout__title">{title}</div> : null}
        {children != null ? <div className="ui-callout__body">{children}</div> : null}
        {actions != null ? <div className="ui-callout__actions">{actions}</div> : null}
      </div>
      {onDismiss ? <IconButton className="ui-callout__dismiss" icon="close" label={tr('Zamknij')} size="sm" onClick={onDismiss} /> : null}
    </div>
  );
}
