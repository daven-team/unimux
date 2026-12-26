/** What only a person can decide about a skill: which version of a copy counts, and what to repair by hand. */
import { useEffect, useRef, useState } from 'react';
import { providerDisplayName } from '../../../shared/providers';
import { skillRefSlug, type SkillEntry } from '../../../shared/skills';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { applyToSkill, skillProblemText } from './skillActions';
import { changedCopies, keptCopies, missingCopies, realProblems, type SkillCopy } from './skillsView';

/** The providers of some copies by name, in one text. */
export function useCopyReaders(): (copies: readonly SkillCopy[]) => string {
  const settings = useStore((st) => st.s.settings);
  return (copies) => copies.flatMap(({ providers }) => providers).map((id) => providerDisplayName(id, settings)).join(', ');
}

/** What there is to decide: about the copies somebody changed, or again about those that stayed so. */
export type CopyQuestion = 'changed' | 'kept';

function OwnCopy({ skill, copy }: { skill: SkillEntry; copy: SkillCopy }) {
  const { tr } = useI18n();
  const providers = useCopyReaders()([copy]);
  const [isBusy, setBusy] = useState(false);
  const id = `${skillRefSlug(skill.skillRef)}-${copy.providers[0]}`;
  const isKept = copy.status === 'kept';

  async function decide(choice: 'overwrite' | 'keep'): Promise<void> {
    setBusy(true);
    // The decision holds for the folder, so for every provider that reads it.
    await applyToSkill(() => window.mc.skills.resolveMirror(skill.skillRef, copy.providers[0], choice));
    setBusy(false);
  }

  return (
    <section className="skill-look__part" data-testid={`skill-copy-${id}`}>
      <p className="skill-look__text">{tr(isKept ? 'Kopia dla {providers} zostaje w zmienionej wersji.' : 'Ktoś zmienił kopię dla {providers}.', { providers })}</p>
      <code className="skill-look__path">{copy.dir}</code>
      <p className="skill-look__meaning">
        {/* The copy of a disabled skill has nothing to be written from: it goes away. */}
        {tr(skill.enabled
          ? 'Dopóki jest zmieniona, nie dostaje Twoich poprawek. Przywrócenie Twojej wersji usuwa zmiany w kopii na dobre.'
          : 'Umiejętność jest wyłączona, ale ta kopia dalej działa. Usunięcie kasuje ją na dobre.')}
      </p>
      <div className="skill-look__actions">
        <Button disabled={isBusy} onClick={() => window.mc.revealPath(copy.dir)}>{tr('Pokaż w menedżerze plików')}</Button>
        {!isKept && <Button disabled={isBusy} onClick={() => void decide('keep')} testId={`skill-copy-keep-${id}`}>{tr('Zostaw zmienioną')}</Button>}
        <Button variant="danger" disabled={isBusy} onClick={() => void decide('overwrite')} testId={`skill-copy-overwrite-${id}`}>{tr(skill.enabled ? 'Przywróć moją wersję' : 'Usuń kopię')}</Button>
      </div>
    </section>
  );
}

export function SkillLook({ skill, title, about, onClose }: { skill: SkillEntry; title: string; about: CopyQuestion; onClose: () => void }) {
  const { tr } = useI18n();
  const problems = about === 'changed' ? realProblems(skill) : [];
  const copies = about === 'changed' ? changedCopies(skill) : keptCopies(skill);
  const isSettled = problems.length === 0 && copies.length === 0;
  const parts = useRef<HTMLDivElement>(null);
  useEffect(() => { if (isSettled) onClose(); }, [isSettled]);
  // A settled copy leaves with its buttons, and the others are still to be read.
  useEffect(() => { if (document.activeElement === document.body) parts.current?.closest<HTMLElement>('[data-testid="skill-look"]')?.focus(); }, [copies.length]);
  if (isSettled) return null;
  return (
    <Dialog open size="md" title={title} testId="skill-look" initialFocus="dialog" onClose={onClose}>
      <div ref={parts} className="skill-look">
        {problems.length > 0 && (
          <section className="skill-look__part" data-testid="skill-look-problems">
            {problems.map((problem, i) => <p key={i} className="skill-look__text">{skillProblemText(problem)}</p>)}
            <code className="skill-look__path">{skill.path}</code>
            <div className="skill-look__actions"><Button onClick={() => window.mc.revealPath(skill.path)}>{tr('Pokaż w menedżerze plików')}</Button></div>
          </section>
        )}
        {copies.map((copy) => <OwnCopy key={copy.dir} skill={skill} copy={copy} />)}
      </div>
    </Dialog>
  );
}

/** At the foot of the editor: who reads the skill, and the copies for the others. */
export function SkillReaders({ skill, onLook }: { skill: SkillEntry; onLook: (about: CopyQuestion) => void }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const readers = useCopyReaders();
  const [isBusy, setBusy] = useState(false);
  const slug = skillRefSlug(skill.skillRef);
  const changed = changedCopies(skill);
  const kept = keptCopies(skill);
  const missing = missingCopies(skill);
  const facts = skill.problems.filter(({ code }) => code === 'notReadByProvider');

  /** Of what is not there nothing is lost, so one button does for all. */
  async function makeMissing(): Promise<void> {
    setBusy(true);
    for (const copy of missing) if (!await applyToSkill(() => window.mc.skills.resolveMirror(skill.skillRef, copy.providers[0], 'overwrite'))) break;
    setBusy(false);
  }

  return (
    <div className="skill-readers" data-testid="skill-editor-readers">
      {skill.readBy.length > 0 && <p>{tr('Dostępna dla: {providers}', { providers: skill.readBy.map((id) => providerDisplayName(id, settings)).join(', ') })}</p>}
      {facts.map((problem, i) => <p key={i}>{skillProblemText(problem)}</p>)}
      {changed.length > 0 && <p>{tr('Ktoś zmienił kopię dla {providers}.', { providers: readers(changed) })} <Button variant="link" size="sm" onClick={() => onLook('changed')} testId={`skill-look-copy-${slug}`}>{tr('Zobacz')}</Button></p>}
      {kept.length > 0 && <p>{tr('Kopia dla {providers} zostaje w zmienionej wersji.', { providers: readers(kept) })} <Button variant="link" size="sm" onClick={() => onLook('kept')} testId={`skill-look-kept-${slug}`}>{tr('Zobacz')}</Button></p>}
      {missing.length > 0 && <p>{tr('Nie ma aktualnej kopii dla {providers}.', { providers: readers(missing) })} <Button variant="link" size="sm" disabled={isBusy} onClick={() => void makeMissing()} testId={`skill-copy-make-${slug}`}>{tr('Utwórz kopię')}</Button></p>}
    </div>
  );
}
