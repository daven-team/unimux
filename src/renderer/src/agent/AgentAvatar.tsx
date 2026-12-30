/** The face of an agent wherever it shows. One that comes with its provider also has the mark of the provider, where there is room. */
import { cx } from '../ui/cx';
import type { FaceMood, Life } from '../../../shared/agentFaces';
import { ProviderIcon } from '../components/ProviderIcons';
import { StatusMark, type StatusKind } from '../components/StatusMark';
import { useI18n } from '../i18n';
import type { AgentSummary } from './agentDirectory';
import { Face } from './Face';
import { LiveFace } from './LiveFace';
import './agentAvatar.css';

/**
 * `xs`: a tab. `sm`: a menu, a head. `live`: the line of a chat that says what the agent does. `md`: a card. `list`: a row of a
 * list. `lg`: the head of the small chat. `start`: an empty chat. `xl`: an editor.
 */
export const AVATAR_PX = { xs: 18, sm: 20, live: 32, md: 32, list: 40, lg: 40, start: 72, xl: 96 } as const;
export type AvatarSize = keyof typeof AVATAR_PX;
/** A face in a list is as large as the density of the app says. */
const sizeOf = (size: AvatarSize): number | string => (size === 'list' ? 'var(--list-face)' : AVATAR_PX[size]);

export type AvatarAgent = Pick<AgentSummary, 'provider' | 'color' | 'face' | 'builtin'>;

export interface AgentAvatarProps {
  agent: AvatarAgent;
  size?: AvatarSize;
  /** From `moodOf`. A face that was given one stands for an agent that does something, so it moves; without one it is only a picture. */
  mood?: FaceMood;
  /** What it does right now, where somebody knows more than its mood: its part in a conversation (`lifeOf`), or that it thinks. */
  life?: Life | null;
  /** The mark of a state at the lower right, where no text beside it has one. */
  mark?: StatusKind;
  /** It moves without a mood too. As the one large face of a view (`start`, `xl`) it has fur that moves (LiveFace.tsx). */
  isLive?: boolean;
}

/** Decoration: the name of the agent always stands next to it. */
export function AgentAvatar({ agent: { provider, color, face, builtin }, size = 'sm', mood, life, mark, isLive = false }: AgentAvatarProps) {
  const px = AVATAR_PX[size];
  const does = life ?? mood ?? 'idle';
  return (
    <span className={cx('agent-avatar', `agent-avatar--${size}`)} data-agent-icon={face} data-mood={does} data-user-color="" aria-hidden="true">
      {isLive && px >= AVATAR_PX.start
        ? <LiveFace face={face} color={color} life={does} size={px} />
        : <Face face={face} color={color} life={does} size={sizeOf(size)} moves={isLive || (life ?? mood) !== undefined} />}
      {builtin && px >= AVATAR_PX.md && <span className="agent-avatar__provider"><ProviderIcon provider={provider} size={size === 'xl' ? 20 : size === 'start' ? 16 : 12} /></span>}
      {mark && <StatusMark kind={mark} className="agent-avatar__mark" />}
    </span>
  );
}

const GROUP_SIZE = { sm: 13, md: 21, list: 'calc(var(--list-face) * .65)', lg: 26 } as const;

type Member = AvatarAgent & { mood?: FaceMood };

/** The first two of a group, one a little over the other, in the place of one face. */
export function AgentAvatarPair({ agents, size = 'md' }: { agents: readonly Member[]; size?: keyof typeof GROUP_SIZE }) {
  if (agents.length < 2) return agents[0] ? <AgentAvatar agent={agents[0]} mood={agents[0].mood} size={size} /> : null;
  return (
    <span className={cx('agent-avatar', `agent-avatar--${size}`, 'agent-avatar--pair')} aria-hidden="true">
      {agents.slice(0, 2).map(({ face, color, mood }, i) => <Face key={i} face={face} color={color} life={mood} size={GROUP_SIZE[size]} moves={mood !== undefined} isCutOut={i > 0} />)}
    </span>
  );
}

const MAX_IN_ROW = 3;

/** The first three of several agents side by side; the text beside it says how many more there are. */
export function AgentAvatarRow({ agents, size = 'sm' }: { agents: readonly Member[]; size?: 'xs' | 'sm' | 'live' }) {
  return (
    <span className="agent-avatar-row" aria-hidden="true">
      {agents.slice(0, MAX_IN_ROW).map(({ face, color, mood }, i) => <Face key={i} face={face} color={color} life={mood} size={AVATAR_PX[size]} moves={mood !== undefined} isCutOut={i > 0} />)}
    </span>
  );
}

/** What the agent does in a few words; '' when its file says nothing. */
export function useAgentJob({ builtin, job }: Pick<AgentSummary, 'builtin' | 'job'>): string {
  const { tr } = useI18n();
  return builtin ? tr('Do każdego zadania w projekcie') : job ?? '';
}
