/** The page of the agents and skills (rail page `skills`): the user's own ones, and under them the ready ones by what they are for. */
import { useState } from 'react';
import { useI18n } from '../../i18n';
import { useStore } from '../../store';
import { PageFrame } from '../../ui/PageFrame';
import { SearchField } from '../../ui/SearchField';
import { SegmentedControl } from '../../ui/SegmentedControl';
import { useSkills } from '../skillActions';
import { chooseReadyTab, useReadyTab } from '../views';
import { useAgentsTab } from './AgentsTab';
import { useSkillsTab } from './SkillsTab';
import './readyPage.css';

export default function ReadyPage() {
  const { tr } = useI18n();
  const tab = useReadyTab();
  const [query, setQuery] = useState('');
  const activeProjectId = useStore((st) => st.s.activeProjectId);
  const project = useStore((st) => st.s.projects.find((p) => p.id === st.s.activeProjectId && p.path !== ''));
  const read = useSkills(project?.id ?? null);
  // Both are there all the time: what was added stays marked, and a skill that is being written stays open.
  const agents = useAgentsTab({ projectId: activeProjectId, skills: read.skills, query });
  const skills = useSkillsTab({ project, ...read, query });
  const { primary, state, body } = tab === 'agents' ? agents : skills;
  return (
    <>
      <PageFrame
        title={tr('Agenci i umiejętności')}
        testId="skills-page"
        controls={(
          <>
            <SegmentedControl
              tabs
              ariaLabel={tr('Agenci i umiejętności')}
              value={tab}
              options={[{ value: 'agents', label: tr('Agenci'), testId: 'ready-tab-agents' }, { value: 'skills', label: tr('Umiejętności'), testId: 'ready-tab-skills' }]}
              onChange={chooseReadyTab}
            />
            <SearchField className="ready-search" value={query} onChange={setQuery} placeholder={tr('Szukaj')} aria-label={tr('Szukaj agentów i umiejętności')} testId="skills-search" />
          </>
        )}
        primary={primary}
        state={state}
      >
        {body}
      </PageFrame>
      {agents.beside}
      {skills.beside}
    </>
  );
}
