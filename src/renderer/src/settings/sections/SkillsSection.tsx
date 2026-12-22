// Settings, section "Umiejętności" (1.3.0, plan 09): the skills in short, with who reads them, and the way to their page.
import { useSkills } from '../../catalog/skillActions';
import { SkillName, SkillReaders } from '../../catalog/SkillBadges';
import { copiesOf, groupSkills } from '../../catalog/skillsView';
import { openSkillsView } from '../../catalog/views';
import { SettingRow, SettingsCard, SettingsGroup, SettingsRowSection } from '../../components/SettingRow';
import { useI18n } from '../../i18n';
import { useStore } from '../../store';
import { Button, Skeleton } from '../../ui';
import { skillRefSlug } from '../../../../shared/skills';

export function SkillsSection() {
  const { tr } = useI18n();
  const projectId = useStore((st) => st.s.activeProjectId);
  const { skills, failed } = useSkills(projectId);
  const listed = groupSkills(skills ?? [], '').flatMap((group) => group.items);
  const changed = listed.flatMap(copiesOf).filter((copy) => copy.status === 'modifiedLocally').length;

  return <>
    <SettingsRowSection rowId="list" className="settings-group">
      <p className="settings-group-desc">{tr('Umiejętności użytkownika i otwartego projektu.')}</p>
      <SettingsCard>
        {skills === null
          ? (failed ? <p className="settings-note">{tr('Nie udało się wczytać tego widoku.')}</p> : <Skeleton lines={2} />)
          : listed.length === 0
            ? <p className="settings-note">{tr('Nie ma jeszcze umiejętności')}</p>
            : (
              <ul className="catalog-skill-lines">
                {listed.map((skill) => (
                  <li key={skill.skillRef} className="catalog-skill-line" data-testid={`settings-skill-${skillRefSlug(skill.skillRef)}`}>
                    <SkillName skill={skill} />
                    <SkillReaders skill={skill} />
                  </li>
                ))}
              </ul>
            )}
        <div><Button icon="skills" onClick={openSkillsView} testId="settings-skills-open">{tr('Otwórz umiejętności')}</Button></div>
      </SettingsCard>
    </SettingsRowSection>
    <SettingsGroup>
      <SettingRow rowId="mirrors" title={tr('Kopie dla innych CLI')} hint={tr('unimux kopiuje umiejętności z folderów Claude Code dla CLI, które tych folderów nie czytają. Kopii zmienionej poza unimux nie nadpisuje.')}>
        <span data-testid="settings-skills-changed">{changed > 0 ? tr('Zmienione lokalnie: {count}', { count: changed }) : tr('Brak zmienionych kopii')}</span>
      </SettingRow>
    </SettingsGroup>
  </>;
}
