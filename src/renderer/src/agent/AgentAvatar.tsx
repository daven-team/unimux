/** The face of an agent wherever it shows. One that comes with its provider also has the mark of the provider, where there is room. */
import { cx } from '../ui/cx';
import type { FaceMood } from '../../../shared/agentFaces';
import { ProviderIcon } from '../components/ProviderIcons';
import { StatusMark, type StatusKind } from '../components/StatusMark';
import { useI18n } from '../i18n';
import type { AgentSummary } from './agentDirectory';
import { FacePicture } from './FacePicture';
import { LiveFace } from './LiveFace';
import './agentAvatar.css';

/**
 * `xs`: a tab. `sm`: a menu, a head. `live`: the line of a chat that says what the agent does. `md`: a card. `list`: a row of a
 * list. `lg`: the head of the small chat. `start`: an empty chat. `xl`: an editor.
 */
export const AVATAR_PX = { xs: 18, sm: 20, live: 32, md: 32, list: 40, lg: 40, start: 72, xl: 96 } as const;
export type AvatarSize = keyof typeof AVATAR_PX;

/** Where a face may be alive; everywhere else it is its picture. */
const LIVE: readonly AvatarSize[] = ['live', 'start', 'xl'];

export type AvatarAgent = Pick<AgentSummary, 'provider' | 'color' | 'face' | 'builtin'>;

export interface AgentAvatarProps {
  agent: AvatarAgent;
  size?: AvatarSize;
  /** From `moodOf`. */
  mood?: FaceMood;
  /** The mark of a state at the lower right, where no text beside it has one. */
  mark?: StatusKind;
  /** It is never alive: the face that may be is another one on the screen. */
  isStill?: boolean;
}

/** Decoration: the name of the agent always stands next to it. */
export function AgentAvatar({ agent: { provider, color, face, builtin }, size = 'sm', mood = 'idle', mark, isStill = false }: AgentAvatarProps) {
  const px = AVATAR_PX[size];
  const Face = LIVE.includes(size) && !isStill ? LiveFace : FacePicture;
  return (
    <span className={cx('agent-avatar', `agent-avatar--${size}`)} data-agent-icon={face} data-mood={mood} data-user-color="" aria-hidden="true">
      <Face face={face} color={color} mood={mood} size={px} />
      {builtin && px >= AVATAR_PX.md && <span className="agent-avatar__provider"><ProviderIcon provider={provider} size={size === 'xl' ? 20 : size === 'start' ? 16 : 12} /></span>}
      {mark && <StatusMark kind={mark} className="agent-avatar__mark" />}
    </span>
  );
}

const GROUP_PX = { sm: 13, md: 21, list: 26, lg: 26 } as const;

/** The first two of a group, one a little over the other, in the place of one face. */
export function AgentAvatarPair({ agents, size = 'md' }: { agents: readonly AvatarAgent[]; size?: keyof typeof GROUP_PX }) {
  if (agents.length < 2) return agents[0] ? <AgentAvatar agent={agents[0]} size={size} /> : null;
  return (
    <span className={cx('agent-avatar', `agent-avatar--${size}`, 'agent-avatar--pair')} aria-hidden="true">
      {agents.slice(0, 2).map(({ face, color }, i) => <FacePicture key={i} face={face} color={color} size={GROUP_PX[size]} isCutOut={i > 0} />)}
    </span>
  );
}

const MAX_IN_ROW = 3;

/** The first three of several agents side by side; the text beside it says how many more there are. */
export function AgentAvatarRow({ agents, size = 'sm' }: { agents: readonly (AvatarAgent & { mood?: FaceMood })[]; size?: 'xs' | 'sm' | 'live' }) {
  return (
    <span className="agent-avatar-row" aria-hidden="true">
      {agents.slice(0, MAX_IN_ROW).map(({ face, color, mood }, i) => <FacePicture key={i} face={face} color={color} mood={mood} size={AVATAR_PX[size]} isCutOut={i > 0} />)}
    </span>
  );
}

/** What the agent does in a few words; '' when its file says nothing. */
export function useAgentJob({ builtin, job }: Pick<AgentSummary, 'builtin' | 'job'>): string {
  const { tr } = useI18n();
  return builtin ? tr('Do każdego zadania w projekcie') : job ?? '';
}
