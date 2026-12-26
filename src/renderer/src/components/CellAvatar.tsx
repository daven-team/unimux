/**
 * Who works in a cell, with the mark of its state: the face of an own agent, the bare mark of a CLI, a prompt for a shell or the
 * initials of an SSH host. The colour of the cell is the soft tile behind it, and its tooltip has all the header has no room for.
 */
import { lazy, Suspense } from 'react';
import { contextLevel } from '../../../shared/contextUsage';
import { isCliId } from '../../../shared/cliStatus';
import { userAtEndpoint, type SshHost } from '../../../shared/ssh';
import { cellMark, cellWord, type CellSays } from '../../../shared/statusDetail';
import { wordOf } from '../../../shared/stateMarks';
import type { Cell, CliKind } from '../../../shared/types';
import { formatUsd } from '../../../shared/usageView';
import { useContextStore } from '../contextStore';
import { useFeature } from '../features';
import { useI18n } from '../i18n';
import { useShortcutText } from '../shortcuts';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { useSessionCost } from '../usage/costStore';
import { useCellDetail } from './CellState';
import { ProviderIcon } from './ProviderIcons';
import { hostInitials } from './ssh/SshConnectCard';
import { StatusMark } from './StatusMark';

const CellFace = lazy(() => import('./CellFace'));
const FACE_PX = 20;

export interface CellAvatarProps {
  cell: Cell;
  says: CellSays;
  /** Its place in the grid, from 0. */
  index: number;
  cli: CliKind;
  /** What runs in it: the CLI, the shell or the own agent. */
  name: string;
  host?: SshHost;
  /** It lies on the colour of the user or of the host (`--cc`). */
  isColored: boolean;
  onOpen(anchor: HTMLElement): void;
}

export function CellAvatar({ cell, says, index, cli, name, host, isColored, onOpen }: CellAvatarProps) {
  const { tr, language } = useI18n();
  const detail = useCellDetail(cell);
  const usage = useContextStore((st) => (cell.session ? st.usage[cell.id] : undefined));
  const cost = useSessionCost(useFeature('usageLedger') ? cell.session?.id : undefined);
  const combo = useShortcutText()(`cell.goto.${index + 1}`);
  const isSsh = cell.ssh !== undefined;
  const mark = cellMark(says);
  // Its number over the avatar answers the key that is held: Ctrl or Cmd with that digit.
  const hasNumber = index < 9 && combo === `${window.mc.platform === 'darwin' ? 'Cmd' : 'Ctrl'}+${index + 1}`;
  const word = says.state === 'working' ? wordOf('working') : cellWord(says);
  const state = word ? tr(word.key, word.params) : undefined;
  const who = [
    name,
    cell.model ?? usage?.model,
    usage && tr('Kontekst {percent}%', { percent: usage.percent }),
    cost && formatUsd(cost.usd, language),
  ].filter(Boolean).join(', ');
  // Providers other than Claude and Codex report no turn end: their state is a guess.
  const isGuess = !isSsh && cli !== 'shell' && !isCliId(cli) && says.state !== 'rest';
  const title = [
    isSsh ? (host ? userAtEndpoint(host) : tr('Host usunięty')) : who,
    ...(usage && contextLevel(usage.percent) === 'high' ? [tr('Kontekst prawie pełny: agent wkrótce go skompaktuje.')] : []),
    ...new Set([...(state ? [state] : []), ...detail]),
    ...(isGuess ? [tr('Stan przybliżony: ten dostawca nie zgłasza końca pracy.')] : []),
    ...(combo ? [combo] : []),
  ].join('\n');

  const icon = cli === 'shell' ? <Icon name="terminal" size={14} /> : <ProviderIcon provider={cli} size={16} />;
  return (
    <Button
      variant="ghost" size="sm" className="cell-avatar-button" testId={isSsh ? 'ssh-host' : undefined} title={title}
      aria-label={[name, state].filter(Boolean).join(', ')} aria-haspopup="menu" onClick={(e) => onOpen(e.currentTarget)}
    >
      <span className="cell-avatar" data-user-color={isColored ? '' : undefined}>
        {isSsh ? <span className="cell-initials">{hostInitials(host?.label ?? '?')}</span>
          : cell.agentRef ? <Suspense fallback={icon}><CellFace agentRef={cell.agentRef} size={FACE_PX}>{icon}</CellFace></Suspense> : icon}
      </span>
      {mark && <StatusMark kind={mark} className="cell-mark" />}
      {hasNumber && <span className="cell-number" aria-hidden="true">{index + 1}</span>}
    </Button>
  );
}
