import type { HTMLAttributes, ReactNode, Ref } from 'react';
import { Icon } from './Icon';
import type { IconName } from './icons/registry';
import type { CommonProps } from './types';
import { cx } from './cx';
import './EmptyState.css';

type NativeDivProps = Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'style' | 'children' | 'title'>;

export type EmptyStateProps = CommonProps & NativeDivProps & {
  /** A large icon above the title. */
  icon?: IconName;
  /** Left out only when the description says it all in one sentence (PanelEmpty). */
  title?: string;
  description?: ReactNode;
  /** Buttons under the text (the first step: add, import, sign in). */
  actions?: ReactNode;
  ref?: Ref<HTMLDivElement>;
};

/** What an empty list, panel or page shows: an icon, a title, a line of explanation and the action that fills it. */
export function EmptyState({ icon, title, description, actions, testId, className, ref, ...rest }: EmptyStateProps) {
  return (
    <div {...rest} ref={ref} className={cx('ui-empty-state', className)} data-testid={testId}>
      {icon ? <span className="ui-empty-state__icon"><Icon name={icon} size={20} /></span> : null}
      {title !== undefined ? <div className="ui-empty-state__title">{title}</div> : null}
      {description != null ? <div className="ui-empty-state__description">{description}</div> : null}
      {actions != null ? <div className="ui-empty-state__actions">{actions}</div> : null}
    </div>
  );
}
