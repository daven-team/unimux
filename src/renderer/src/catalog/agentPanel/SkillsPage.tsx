/** The skills an agent has, and a list to add one from. Those of an agent of a project are read. */
import { useEffect, useRef, useState } from 'react';
import type { SkillEntry } from '../../../../shared/skills';
import { useI18n } from '../../i18n';
import { Chip } from '../../ui/Chip';
import { Problem } from '../../ui/Problem';
import { changeAgent } from '../agentFile';
import { NameChoice } from '../NameList';
import { skillChoice } from '../skillChoice';
import type { FilePageProps } from './fileParts';
import { PanelPage } from './PanelPage';

export function SkillsPage({ agentRef, form, entry, notice, projectId, isReadOnly, onBack }: Omit<FilePageProps, 'file'> & { projectId: string; isReadOnly: boolean }) {
  const { tr } = useI18n();
  /** `null` until they were read. */
  const [skills, setSkills] = useState<readonly SkillEntry[] | null>(null);
  const [isFailed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  const part = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let last = 0;
    const read = () => {
      const mine = ++last;
      window.mc.skills.list(projectId).then(
        (list) => { if (mine === last) { setSkills(list); setFailed(false); } },
        () => { if (mine === last) setFailed(true); },
      );
    };
    read();
    const off = window.mc.on('skills:changed', read);
    return () => { last = -1; off(); };
  }, [projectId, tries]);
  const { options, notes, nameOf } = skillChoice(form, entry, skills ?? []);
  /** What had the focus is gone, and nothing here can take it. */
  const focusBack = () => part.current?.closest('[data-testid="agent-panel-page"]')?.querySelector<HTMLElement>('button')?.focus();

  /** Only what the user did: the page may be older than the file while an earlier change is on its way. */
  function choose(names: readonly string[]): void {
    const added = names.filter((name) => !form.skills.includes(name));
    const removed = form.skills.filter((name) => !names.includes(name));
    void changeAgent(agentRef, (now) => ({ ...now, skills: [...now.skills.filter((name) => !removed.includes(name) && !added.includes(name)), ...added] }));
  }

  function retry(): void {
    setFailed(false);
    setTries(tries + 1);
    focusBack();
  }

  const isNone = form.skills.length === 0 && (isReadOnly || skills !== null && options.length === 0);
  return (
    <PanelPage title={tr('Umiejętności')} notice={notice} onBack={onBack}>
      <div ref={part} className="agent-panel__names" role="group" aria-label={tr('Umiejętności')}>
        {isReadOnly
          ? form.skills.length > 0 && <div className="agent-panel__chips">{form.skills.map((name) => <Chip key={name}>{nameOf(name)}</Chip>)}</div>
          : <NameChoice names={form.skills} options={options} nameOf={nameOf} ariaLabel={tr('Umiejętności')} testId="agent-panel-skill" onChange={choose} onEmptied={focusBack} />}
        {isFailed && <Problem testId="agent-panel-skills-error" action={{ label: tr('Spróbuj ponownie'), onClick: retry }}>{tr('Nie udało się odczytać ani zapisać plików umiejętności.')}</Problem>}
        {isNone && <p className="agent-panel__note is-edge">{tr('Nie ma jeszcze umiejętności')}</p>}
        {/* Until the list was read, none of them would seem to be here. */}
        {skills && notes.map((note) => <p key={note} className="agent-panel__note is-edge">{note}</p>)}
      </div>
    </PanelPage>
  );
}
