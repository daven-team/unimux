/** What only a person can decide about a skill: which version of a copy counts, and what to repair by hand. */
import { useEffect, useState } from 'react';
import { providerDisplayName } from '../../../shared/providers';
import { skillRefSlug, type SkillEntry } from '../../../shared/skills';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { applyToSkill, skillProblemText } from './skillActions';
import { changedCopies, copiesOf, realProblems, type SkillCopy } from './skillsView';

/** The providers of some copies by name, in one text. */
export function useCopyReaders(): (copies: readonly SkillCopy[]) => string {
  const settings = useStore((st) => st.s.settings);
  return (copies) => copies.flatMap(({ providers }) => providers).map((id) => providerDisplayName(id, settings)).join(', ');
}

function ChangedCopy({ skill, copy }: { skill: SkillEntry; copy: SkillCopy }) {
  const { tr } = useI18n();
  const readers = useCopyReaders();
  const [isBusy, setBusy] = useState(false);
  const id = `${skillRefSlug(skill.skillRef)}-${copy.providers[0]}`;

  async function decide(choice: 'overwrite' | 'keep'): Promise<void> {
    setBusy(true);
    // The decision holds for the folder, so for every provider that reads it.
    await applyToSkill(() => window.mc.skills.resolveMirror(skill.skillRef, copy.providers[0], choice));
    setBusy(false);
  }

  return (
    <section className="skill-look__part" data-testid={`skill-copy-${id}`}>
      <p className="skill-look__text">{tr('Ktoś zmienił kopię dla {providers}.', { providers: readers([copy]) })}</p>
      <code className="skill-look__path">{copy.dir}</code>
      <div className="skill-look__actions">
        <Button disabled={isBusy} onClick={() => window.mc.revealPath(copy.dir)}>{tr('Pokaż w menedżerze plików')}</Button>
        <Button disabled={isBusy} onClick={() => void decide('keep')} testId={`skill-copy-keep-${id}`}>{tr('Zachowaj')}</Button>
        {/* The copy of a disabled skill has nothing to be written from: it goes away. */}
        <Button disabled={isBusy} onClick={() => void decide('overwrite')} testId={`skill-copy-overwrite-${id}`}>{tr(skill.enabled ? 'Nadpisz' : 'Usuń kopię')}</Button>
      </div>
    </section>
  );
}

export function SkillLook({ skill, title, onClose }: { skill: SkillEntry; title: string; onClose: () => void }) {
  const { tr } = useI18n();
  const problems = realProblems(skill);
  const copies = changedCopies(skill);
  const isSettled = problems.length === 0 && copies.length === 0;
  useEffect(() => { if (isSettled) onClose(); }, [isSettled]);
  if (isSettled) return null;
  return (
    <Dialog open size="md" title={title} testId="skill-look" initialFocus="dialog" onClose={onClose}>
      <div className="skill-look">
        {problems.length > 0 && (
          <section className="skill-look__part" data-testid="skill-look-problems">
            {problems.map((problem, i) => <p key={i} className="skill-look__text">{skillProblemText(problem)}</p>)}
            <code className="skill-look__path">{skill.path}</code>
            <div className="skill-look__actions"><Button onClick={() => window.mc.revealPath(skill.path)}>{tr('Pokaż w menedżerze plików')}</Button></div>
          </section>
        )}
        {copies.map((copy) => <ChangedCopy key={copy.dir} skill={skill} copy={copy} />)}
      </div>
    </Dialog>
  );
}

/** At the foot of the editor: who reads the skill, and the copies for the others. */
export function SkillReaders({ skill, onLook }: { skill: SkillEntry; onLook: () => void }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const readers = useCopyReaders();
  const [isBusy, setBusy] = useState(false);
  const slug = skillRefSlug(skill.skillRef);
  const copies = copiesOf(skill);
  const changed = changedCopies(skill);
  const kept = copies.filter(({ status }) => status === 'kept');
  const missing = skill.enabled ? copies.filter(({ status }) => status === 'missing') : [];
  const facts = skill.problems.filter(({ code }) => code === 'notReadByProvider');

  async function write(which: readonly SkillCopy[]): Promise<void> {
    setBusy(true);
    for (const copy of which) if (!await applyToSkill(() => window.mc.skills.resolveMirror(skill.skillRef, copy.providers[0], 'overwrite'))) break;
    setBusy(false);
  }

  return (
    <div className="skill-readers" data-testid="skill-editor-readers">
      {skill.readBy.length > 0 && <p>{tr('Czytają ją: {providers}', { providers: skill.readBy.map((id) => providerDisplayName(id, settings)).join(', ') })}</p>}
      {facts.map((problem, i) => <p key={i}>{skillProblemText(problem)}</p>)}
      {changed.length > 0 && <p>{tr('Ktoś zmienił kopię dla {providers}.', { providers: readers(changed) })} <Button variant="link" size="sm" onClick={onLook} testId={`skill-look-copy-${slug}`}>{tr('Zobacz')}</Button></p>}
      {kept.length > 0 && <p>{tr('Kopia dla {providers} zostaje w Twojej wersji i nie jest aktualizowana.', { providers: readers(kept) })} <Button variant="link" size="sm" disabled={isBusy} onClick={() => void write(kept)} testId={`skill-copy-replace-${slug}`}>{tr(skill.enabled ? 'Nadpisz' : 'Usuń kopię')}</Button></p>}
      {missing.length > 0 && <p>{tr('Nie ma aktualnej kopii dla {providers}.', { providers: readers(missing) })} <Button variant="link" size="sm" disabled={isBusy} onClick={() => void write(missing)} testId={`skill-copy-make-${slug}`}>{tr('Utwórz kopię')}</Button></p>}
    </div>
  );
}
