/** What the main area shows without a grid: the way to a folder, the first choice, or what a project can start with. */
import { useEffect, useState, type ReactNode } from 'react';
import { profileAvailable } from '../../../shared/cliStatus';
import type { Profile, Project } from '../../../shared/types';
import { createProject, offerInstall, quickTab, restoreArchived } from '../actions';
import { cellAgents, startAgentInCell, type CellAgent } from '../catalog/agentCells';
import { useFeature } from '../features';
import { useI18n } from '../i18n';
import { chooseChat, chooseTerminal, useIsFirstStart } from '../shell/firstStart';
import { useFolderDrop } from '../shell/folderDrop';
import { setUi, useStore } from '../store';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { Icon } from '../ui/Icon';
import { ProjectIconView } from './ProjectIcon';
import { agentFace, cliProfiles, profileLabel, profileMark } from './starters';
import './startScreen.css';

const OWN_SHOWN = 4;
const MARK_PX = 28;

export function NoProject() {
  const { tr } = useI18n();
  const folderDrop = useFolderDrop();
  return (
    <div data-testid="start-screen" className="start-screen" {...folderDrop}>
      <EmptyState icon="folder" title={tr('Wybierz folder, w którym mają pracować agenci')}
        actions={<Button variant="primary" testId="start-open-folder" onClick={() => void createProject()}>{tr('Otwórz folder')}</Button>} />
    </div>
  );
}

function Screen({ project, children }: { project: Project; children: ReactNode }) {
  return (
    <div data-testid="start-screen" className="start-screen">
      <div className="start-screen-body">
        <ProjectIconView project={project} size="xl" />
        <h2>{project.name}</h2>
        {children}
      </div>
    </div>
  );
}

function FirstChoice({ project }: { project: Project }) {
  const { tr } = useI18n();
  return (
    <Screen project={project}>
      <div className="start-tiles">
        <Button testId="first-choice-chat" className="start-tile start-tile--large" onClick={() => chooseChat(project.id)}>
          <Icon name="chat" size={20} /><span className="start-tile__name">{tr('Porozmawiaj z agentem')}</span>
        </Button>
        <Button testId="first-choice-terminal" className="start-tile start-tile--large" onClick={chooseTerminal}>
          <Icon name="terminal" size={20} /><span className="start-tile__name">{tr('Pracuj w terminalu')}</span>
        </Button>
      </div>
    </Screen>
  );
}

function ProfileTile({ profile }: { profile: Profile }) {
  const { tr } = useI18n();
  const isInstalled = useStore((st) => profileAvailable(profile, st.ui.cliStatus));
  const start = () => {
    if (isInstalled) quickTab(profile.id);
    else if (profile.cli !== 'shell') offerInstall(profile.cli);
  };
  const { name, hint } = profileLabel(profile, tr);
  return (
    <Button testId={`start-tile-${profile.id}`} className="start-tile" title={hint ? `${name}\n${hint}` : name} onClick={start}>
      <span className="start-tile__mark">{profileMark(profile, MARK_PX)}</span>
      <span className="start-tile__name">{name}</span>
      {!isInstalled && <span className="start-tile__step">{tr('Zainstaluj')}</span>}
    </Button>
  );
}

/** The agents of the user that run in a cell; null until they were read. */
function useOwnAgents(projectId: string): readonly CellAgent[] | null {
  const isOn = useFeature('agentMode');
  const [read, setRead] = useState<{ projectId: string; agents: readonly CellAgent[] } | null>(null);
  useEffect(() => {
    if (!isOn) return;
    let isCurrent = true;
    const refresh = () => void cellAgents(projectId).then((agents) => { if (isCurrent) setRead({ projectId, agents }); });
    refresh();
    const off = window.mc.on('catalog:changed', refresh);
    return () => { isCurrent = false; off(); };
  }, [isOn, projectId]);
  if (!isOn) return [];
  return read?.projectId === projectId ? read.agents : null;
}

function ProjectStart({ project }: { project: Project }) {
  const { tr } = useI18n();
  const profiles = useStore((st) => st.s.profiles);
  const own = useOwnAgents(project.id);
  // Nothing moves when they arrive a moment later.
  if (own === null) return <div data-testid="start-screen" className="start-screen" />;
  const last = project.archive[0];
  return (
    <Screen project={project}>
      <div className="start-tiles">
        {cliProfiles().map((profile) => <ProfileTile key={profile.id} profile={profile} />)}
        {own.slice(0, OWN_SHOWN).map(({ agentRef, name, place }) => (
          <Button key={agentRef} testId="start-tile-agent" className="start-tile" title={place ? `${name}\n${place}` : name} onClick={() => void startAgentInCell(agentRef, project.id)}>
            <span className="start-tile__mark">{agentFace(agentRef, MARK_PX)}</span>
            <span className="start-tile__name">{name}</span>
            {place && <span className="start-tile__place">{place}</span>}
          </Button>
        ))}
        {profiles.filter((p) => p.cli === 'shell').map((profile) => <ProfileTile key={profile.id} profile={profile} />)}
      </div>
      <div className="start-screen-more">
        <Button variant="ghost" icon="grid" testId="start-new-grid" onClick={() => setUi({ modal: { kind: 'grid', projectId: project.id } })}>{`${tr('Nowa siatka')}…`}</Button>
        {last && <Button variant="ghost" icon="history" testId="start-back-to" onClick={() => restoreArchived(project.id, last.id)}>{tr('Wróć do: {name}', { name: last.name })}</Button>}
      </div>
    </Screen>
  );
}

/** A project without an open grid. */
export function ProjectPage({ project }: { project: Project }) {
  return useIsFirstStart() ? <FirstChoice project={project} /> : <ProjectStart project={project} />;
}
