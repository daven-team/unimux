/** The face of an agent: its picture on its colour. A built-in agent has the mark of its provider. */
import type { CSSProperties } from 'react';
import { ProviderIcon } from '../components/ProviderIcons';
import { useI18n } from '../i18n';
import { cx } from '../ui/cx';
import { Icon, type IconSize } from '../ui/Icon';
import type { AgentSummary } from './agentDirectory';
import './agentAvatar.css';

const SIZES = {
  xs: { icon: 14, className: undefined },
  sm: { icon: 14, className: 'agent-avatar--sm' },
  lg: { icon: 20, className: 'agent-avatar--lg' },
} as const satisfies Record<string, { icon: IconSize; className?: string }>;

export interface AgentAvatarProps {
  agent: Pick<AgentSummary, 'provider' | 'color' | 'icon'>;
  /** `xs`: the picture alone, for a line of small text. */
  size?: keyof typeof SIZES;
}

/** Decoration: the name of the agent always stands next to it. */
export function AgentAvatar({ agent: { provider, color, icon }, size = 'sm' }: AgentAvatarProps) {
  const { icon: iconSize, className } = SIZES[size];
  return (
    <span className={cx('agent-avatar', className)} data-agent-icon={icon} data-user-color={icon && ''} style={icon && { '--agent-color': color } as CSSProperties} aria-hidden="true">
      {icon ? <Icon name={icon} size={iconSize} /> : <ProviderIcon provider={provider} size={iconSize} />}
    </span>
  );
}

/** What the agent does in a few words; '' when its file says nothing. */
export function useAgentJob({ builtin, job }: Pick<AgentSummary, 'builtin' | 'job'>): string {
  const { tr } = useI18n();
  return builtin ? tr('Do każdego zadania w projekcie') : job ?? '';
}
