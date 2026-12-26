/** The face of an agent wherever it shows. One that comes with its provider also has the mark of the provider, where there is room. */
import { cx } from '../ui/cx';
import type { FaceMood } from '../../../shared/agentFaces';
import { ProviderIcon } from '../components/ProviderIcons';
import { StatusMark, type StatusKind } from '../components/StatusMark';
import { useI18n } from '../i18n';
import type { AgentSummary } from './agentDirectory';
import { AgentFace } from './FaceSvg';
import './agentAvatar.css';

/** `live`: the line of a chat that says what the agent does. `start`: an empty chat. */
export const AVATAR_PX = { xs: 16, sm: 20, live: 28, md: 32, lg: 40, start: 64, xl: 88 } as const;
export type AvatarSize = keyof typeof AVATAR_PX;

export type AvatarAgent = Pick<AgentSummary, 'provider' | 'color' | 'face' | 'builtin'>;

export interface AgentAvatarProps {
  agent: AvatarAgent;
  size?: AvatarSize;
  /** From `moodOf`. */
  mood?: FaceMood;
  /** The mark of a state at the lower right, where no text beside it has one. */
  mark?: StatusKind;
  /** It never moves: the face that may is another one on the screen. */
  isStill?: boolean;
}

/** Decoration: the name of the agent always stands next to it. */
export function AgentAvatar({ agent: { provider, color, face, builtin }, size = 'sm', mood = 'idle', mark, isStill = false }: AgentAvatarProps) {
  const px = AVATAR_PX[size];
  return (
    <span className={cx('agent-avatar', `agent-avatar--${size}`)} data-agent-icon={face} data-mood={mood} data-user-color="" aria-hidden="true">
      <AgentFace face={face} color={color} mood={mood} size={px} canMove={!isStill && (size === 'live' || px >= AVATAR_PX.lg)} />
      {builtin && px >= AVATAR_PX.md && <span className="agent-avatar__provider"><ProviderIcon provider={provider} size={size === 'xl' ? 20 : size === 'start' ? 16 : 12} /></span>}
      {mark && <StatusMark kind={mark} className="agent-avatar__mark" />}
    </span>
  );
}

const GROUP_PX = { sm: 12, md: 19, lg: 24 } as const;

/** The first two of a group, one a little over the other, in the place of one face. */
export function AgentAvatarPair({ agents, size = 'md' }: { agents: readonly AvatarAgent[]; size?: keyof typeof GROUP_PX }) {
  if (agents.length < 2) return agents[0] ? <AgentAvatar agent={agents[0]} size={size} /> : null;
  return (
    <span className={cx('agent-avatar', `agent-avatar--${size}`, 'agent-avatar--pair')} aria-hidden="true">
      {agents.slice(0, 2).map(({ face, color }, i) => <AgentFace key={i} face={face} color={color} size={GROUP_PX[size]} isCutOut={i > 0} />)}
    </span>
  );
}

const MAX_IN_ROW = 3;

/** The first three of several agents side by side; the text beside it says how many more there are. */
export function AgentAvatarRow({ agents, size = 'sm' }: { agents: readonly (AvatarAgent & { mood?: FaceMood })[]; size?: 'xs' | 'sm' | 'live' }) {
  return (
    <span className="agent-avatar-row" aria-hidden="true">
      {agents.slice(0, MAX_IN_ROW).map(({ face, color, mood }, i) => <AgentFace key={i} face={face} color={color} mood={mood} size={AVATAR_PX[size]} isCutOut={i > 0} />)}
    </span>
  );
}

/** What the agent does in a few words; '' when its file says nothing. */
export function useAgentJob({ builtin, job }: Pick<AgentSummary, 'builtin' | 'job'>): string {
  const { tr } = useI18n();
  return builtin ? tr('Do każdego zadania w projekcie') : job ?? '';
}
