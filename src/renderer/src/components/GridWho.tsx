/** Who works in a cell of a new grid: the button with a face and a name, and the menu behind it. */
import { lazy, Suspense, type ReactNode } from 'react';
import { profileAvailable } from '../../../shared/cliStatus';
import type { SshHost } from '../../../shared/ssh';
import { getProfile } from '../../../shared/state';
import type { PresetCell, Profile } from '../../../shared/types';
import { cellAgents, type CellAgent } from '../catalog/agentCells';
import { profileName } from '../cliUi';
import { featureOn } from '../features';
import { tr } from '../i18n';
import { getS, getUi, useStore } from '../store';
import { Button, Icon, openMenuAt } from '../ui';
import type { MenuItem } from '../ui/types';
import { ProviderIcon } from './ProviderIcons';

const CellFace = lazy(() => import('./CellFace'));
const FACE_PX = 20;

/** A cell of the new grid. An own agent is known by its reference; its provider is in `profileId` too. */
export type GridCell = PresetCell & { agentRef?: string; agentName?: string };

/** Whether an agent works in the cell: a shell and a server take no task. */
export const isAgentCell = (cell: GridCell): boolean => !cell.sshHostId && (!!cell.agentRef || getProfile(getS(), cell.profileId).cli !== 'shell');

/** What a choice of who changes in a cell. The profile of an own agent is in its file, which is read then. */
export type WhoChoice = { kind: 'profile'; profileId: string } | { kind: 'host'; hostId: string } | { kind: 'agent'; agentRef: string; name: string };

const profileMark = (profile: Pick<Profile, 'cli'>): ReactNode =>
  (profile.cli === 'shell' ? <Icon name="terminal" size={14} /> : <ProviderIcon provider={profile.cli} size={16} />);

function WhoMark({ cell }: { cell: GridCell }) {
  const profile = useStore((st) => getProfile(st.s, cell.profileId));
  if (cell.sshHostId) return <Icon name="server" size={14} />;
  const mark = profileMark(profile);
  return cell.agentRef ? <Suspense fallback={mark}><CellFace agentRef={cell.agentRef} size={FACE_PX}>{mark}</CellFace></Suspense> : <>{mark}</>;
}

/** The name of who works in the cell. */
export function whoName(cell: GridCell, hosts: readonly Pick<SshHost, 'id' | 'label'>[], profiles: readonly Profile[]): string {
  if (cell.sshHostId) return hosts.find((host) => host.id === cell.sshHostId)?.label ?? tr('SSH');
  return cell.agentName ?? profileName(profiles.find((p) => p.id === cell.profileId) ?? getProfile(getS(), cell.profileId), tr);
}

/** Whether both cells start the same. */
export const isSameWho = (a: GridCell, b: GridCell): boolean => a.sshHostId === b.sshHostId && a.agentRef === b.agentRef && (!!a.sshHostId || a.profileId === b.profileId);

/** The present one has the check in the place of its picture. */
function whoItems(current: GridCell | null, projectId: string, agents: readonly CellAgent[], onChoose: (choice: WhoChoice) => void): MenuItem[] {
  const { profiles, sshHosts } = getS();
  const { cliStatus } = getUi();
  const own = agents.map(({ agentRef, name, place }): MenuItem => ({
    id: agentRef, label: name, shortcut: place, checked: current?.agentRef === agentRef || undefined, testId: 'grid-who-agent',
    media: <Suspense fallback={<Icon name="agent" size={14} />}><CellFace agentRef={agentRef} size={FACE_PX}><Icon name="agent" size={14} /></CellFace></Suspense>,
    onSelect: () => onChoose({ kind: 'agent', agentRef, name }),
  }));
  const rows = (isShell: boolean): MenuItem[] => profiles.filter((p) => (p.cli === 'shell') === isShell).map((p) => ({
    id: `profile-${p.id}`, label: profileName(p, tr), media: profileMark(p), testId: 'grid-who-profile',
    shortcut: profileAvailable(p, cliStatus) ? undefined : tr('niezainstalowany'),
    checked: (!!current && !current.agentRef && !current.sshHostId && current.profileId === p.id) || undefined,
    onSelect: () => onChoose({ kind: 'profile', profileId: p.id }),
  }));
  const hosts = sshHosts.map((host): MenuItem => ({
    id: `ssh-${host.id}`, label: host.label, icon: 'server', checked: current?.sshHostId === host.id || undefined, testId: 'grid-who-host',
    onSelect: () => onChoose({ kind: 'host', hostId: host.id }),
  }));
  const parts = [own, rows(false), rows(true)].filter((part) => part.length > 0);
  return [
    ...parts.flatMap((part, i) => (i === 0 ? part : [{ separator: true as const }, ...part])),
    ...(hosts.length > 0 ? [{ separator: true as const }, { header: tr('Hosty SSH') }, ...hosts] : []),
  ];
}

/** Opens the menu under the element. The own agents are there where Agent mode, which makes them, is on. */
export async function chooseWho(anchor: HTMLElement, current: GridCell | null, projectId: string, onChoose: (choice: WhoChoice) => void): Promise<void> {
  const agents = featureOn('agentMode') ? await cellAgents(projectId) : [];
  if (anchor.isConnected) openMenuAt(anchor, whoItems(current, projectId, agents, onChoose), { label: tr('Kto') });
}

/** The face and the name of who works in the cell (or the `name` of the cell); without a cell they differ. */
export function WhoLabel({ cell, hosts, name }: { cell: GridCell | null; hosts: readonly SshHost[]; name?: string }) {
  const profiles = useStore((st) => st.s.profiles);
  return (
    <span className="grid-who">
      <span className="grid-who-mark">{cell ? <WhoMark cell={cell} /> : <Icon name="users" size={14} />}</span>
      <span className="grid-who-name">{name || (cell ? whoName(cell, hosts, profiles) : tr('Różni'))}</span>
    </span>
  );
}

export interface WhoButtonProps {
  /** `null`: the cells differ. */
  cell: GridCell | null;
  projectId: string;
  hosts: readonly SshHost[];
  /** What is chosen, for screen readers; the name of who follows. */
  label: string;
  testId: string;
  size?: 'md' | 'lg';
  onChoose(choice: WhoChoice): void;
}

export function WhoButton({ cell, projectId, hosts, label, testId, size = 'md', onChoose }: WhoButtonProps) {
  const profiles = useStore((st) => st.s.profiles);
  return (
    <Button size={size} className="grid-who-button" iconRight="chevron-down" aria-haspopup="menu" aria-label={`${label}: ${cell ? whoName(cell, hosts, profiles) : tr('Różni')}`}
      testId={testId} onClick={(e) => void chooseWho(e.currentTarget, cell, projectId, onChoose)}>
      <WhoLabel cell={cell} hosts={hosts} />
    </Button>
  );
}
