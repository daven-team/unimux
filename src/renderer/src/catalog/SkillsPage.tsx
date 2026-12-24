/** The skills page (rail page `skills`): the skills of the user and of the active project, who reads them, and what to do with one. */
import { useMemo, useRef, useState } from 'react';
import type { CatalogResult } from '../../../shared/catalog';
import type { MessageKey } from '../../../shared/i18n';
import { providerDisplayName } from '../../../shared/providers';
import { skillRefSlug, type SkillEntry, type SkillScope } from '../../../shared/skills';
import { useI18n } from '../i18n';
import { openGallery } from '../starterGallery/openGallery';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { Callout } from '../ui/Callout';
import { useConfirm } from '../ui/ConfirmDialog';
import { openMenu, openMenuAt } from '../ui/ContextMenu';
import { Dialog } from '../ui/Dialog';
import { EmptyState } from '../ui/EmptyState';
import { Field } from '../ui/Field';
import { IconButton } from '../ui/IconButton';
import { Input } from '../ui/Input';
import { SearchField } from '../ui/SearchField';
import { Skeleton } from '../ui/Skeleton';
import type { MenuItem } from '../ui/types';
import { request } from './agentActions';
import { copyName, NAME_PROBLEM } from './agentForm';
import { removeSkill, saySkillError, SKILL_ERRORS, skillProblemText, useSkills } from './skillActions';
import { SkillName, SkillReaders } from './SkillBadges';
import { SkillEditor, type SkillEditorTarget } from './SkillEditor';
import { copiesOf, editableSkill, groupSkills, isReachable, isSkillName, type SkillCopy } from './skillsView';
import './SkillsPage.css';

const SCOPE_TITLES: Record<SkillScope, MessageKey> = { project: 'Projekt', user: 'Użytkownik' };

/** Runs a change; one that worked shows through `skills:changed`. */
async function apply<T>(call: () => Promise<CatalogResult<T>>): Promise<({ ok: true } & T) | null> {
  const result = await request(call);
  if (result.ok) return result;
  saySkillError(result.code);
  return null;
}

/** A copy that differs from the skill, and the decision about it. */
function CopyNote({ skill, copy }: { skill: SkillEntry; copy: SkillCopy }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const [isBusy, setBusy] = useState(false);
  const providers = copy.providers.map((id) => providerDisplayName(id, settings)).join(', ');
  const isModified = copy.status === 'modifiedLocally';
  const text: MessageKey = isModified ? 'Kopię dla {providers} zmieniono poza unimux, więc nie jest już aktualizowana.'
    : copy.status === 'kept' ? 'Kopia dla {providers} zostaje w Twojej wersji i nie jest aktualizowana.'
      : 'Nie ma aktualnej kopii dla {providers}.';
  // The copy of a disabled skill has nothing to be written from: it goes away.
  const write: MessageKey = !skill.enabled ? 'Usuń kopię' : copy.status === 'missing' ? 'Utwórz kopię' : 'Nadpisz';
  const id = `${skillRefSlug(skill.skillRef)}-${copy.providers[0]}`;

  async function resolve(choice: 'overwrite' | 'keep'): Promise<void> {
    setBusy(true);
    // The decision holds for the folder, so for every provider that reads it.
    await apply(() => window.mc.skills.resolveMirror(skill.skillRef, copy.providers[0], choice));
    setBusy(false);
  }

  return (
    <Callout
      tone={isModified ? 'warning' : 'info'}
      testId={`skill-copy-${id}`}
      actions={(
        <>
          <Button size="sm" disabled={isBusy} onClick={() => void resolve('overwrite')} testId={`skill-copy-overwrite-${id}`}>{tr(write)}</Button>
          {isModified && <Button size="sm" disabled={isBusy} onClick={() => void resolve('keep')} testId={`skill-copy-keep-${id}`}>{tr('Zachowaj')}</Button>}
        </>
      )}
    >
      {tr(text, { providers })}
      <code className="catalog-skill__path">{copy.dir}</code>
    </Callout>
  );
}

/** Providers that have no copy yet, in one line: nothing is wrong, the copies can be made. */
function MissingCopies({ skill, copies }: { skill: SkillEntry; copies: readonly SkillCopy[] }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const [isBusy, setBusy] = useState(false);
  if (copies.length === 0) return null;
  const providers = copies.flatMap((copy) => copy.providers).map((id) => providerDisplayName(id, settings)).join(', ');

  async function makeAll(): Promise<void> {
    setBusy(true);
    for (const copy of copies) if (!await apply(() => window.mc.skills.resolveMirror(skill.skillRef, copy.providers[0], 'overwrite'))) break;
    setBusy(false);
  }

  return (
    <div className="catalog-skill__missing" title={copies.map((copy) => copy.dir).join('\n')}>
      {tr('Nie ma aktualnej kopii dla {providers}.', { providers })}
      <Button size="sm" disabled={isBusy} onClick={() => void makeAll()} testId={`skill-copy-make-${skillRefSlug(skill.skillRef)}`}>{tr('Utwórz kopię')}</Button>
    </div>
  );
}

interface RowProps {
  skill: SkillEntry;
  projectId: string | null;
  onOpen: (target: SkillEditorTarget) => void;
  onExtend: (skill: SkillEntry) => void;
}

function SkillRow({ skill, projectId, onOpen, onExtend }: RowProps) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const { skillRef, name } = skill;
  const slug = skillRefSlug(skillRef);
  const canEdit = editableSkill(skill);
  const copies = copiesOf(skill);
  const isMissing = (copy: SkillCopy) => skill.enabled && copy.status === 'missing';

  function menu(): MenuItem[] {
    const isKnown = isReachable(skill);
    const isReadable = isKnown && skill.hash !== '';
    return [
      ...(canEdit ? [{ id: 'edit', label: tr('Edytuj'), icon: 'edit', testId: 'skill-menu-edit', onSelect: () => onOpen({ kind: 'edit', skillRef }) } satisfies MenuItem] : []),
      ...(isReadable ? [{ id: 'duplicate', label: tr('Duplikuj'), icon: 'duplicate', testId: 'skill-menu-duplicate', onSelect: () => onOpen({ kind: 'copy', skillRef }) } satisfies MenuItem] : []),
      ...(isReadable && skill.scope === 'user' && projectId ? [{ id: 'override', label: tr('Nadpisz dla projektu'), icon: 'copy', testId: 'skill-menu-override', onSelect: () => void overrideSkill(projectId) } satisfies MenuItem] : []),
      ...(isKnown ? [
        { id: 'extend', label: tr('Rozszerz'), icon: 'plus', testId: 'skill-menu-extend', onSelect: () => onExtend(skill) } satisfies MenuItem,
        { id: 'enabled', label: tr(skill.enabled ? 'Wyłącz' : 'Włącz'), icon: skill.enabled ? 'eye-off' : 'eye', testId: 'skill-menu-enabled', onSelect: () => void apply(() => window.mc.skills.setEnabled(skillRef, !skill.enabled)) } satisfies MenuItem,
      ] : []),
      { id: 'reveal', label: tr('Pokaż w menedżerze plików'), icon: 'folder', testId: 'skill-menu-reveal', onSelect: () => window.mc.revealPath(skill.path) },
      ...(isReadable ? [
        { separator: true } satisfies MenuItem,
        { id: 'remove', label: tr('Usuń'), icon: 'trash', danger: true, testId: 'skill-menu-remove', onSelect: () => void removeSkill(skill, confirm) } satisfies MenuItem,
      ] : []),
    ];
  }

  /** The copy has a name of its own, so it opens to show it. */
  async function overrideSkill(project: string): Promise<void> {
    const made = await apply(() => window.mc.skills.overrideForProject(skillRef, project));
    if (made) onOpen({ kind: 'edit', skillRef: made.entry.skillRef });
  }

  return (
    <li
      className="catalog-skill"
      data-testid={`skill-row-${slug}`}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(e.clientX, e.clientY, menu());
      }}
    >
      <div className="catalog-skill__main">
        <div className="catalog-skill__text">
          <SkillName skill={skill} />
          {skill.description && <p className="catalog-skill__description">{skill.description}</p>}
          <SkillReaders skill={skill} />
          <MissingCopies skill={skill} copies={copies.filter(isMissing)} />
        </div>
        <div className="catalog-skill__actions">
          {canEdit && <IconButton icon="edit" label={`${tr('Edytuj')}: ${name}`} onClick={() => onOpen({ kind: 'edit', skillRef })} testId={`skill-edit-${slug}`} />}
          <IconButton icon="more-horizontal" label={tr('Akcje umiejętności {name}', { name })} aria-haspopup="menu" onClick={(e) => openMenuAt(e.currentTarget, menu())} testId={`skill-menu-${slug}`} />
        </div>
      </div>
      {skill.problems.length > 0 && (
        <Callout tone="warning" testId={`skill-problems-${slug}`}>
          <ul className="catalog-skill__problems">{skill.problems.map((problem, i) => <li key={i}>{skillProblemText(problem)}</li>)}</ul>
        </Callout>
      )}
      {copies.filter((copy) => !isMissing(copy)).map((copy) => <CopyNote key={copy.dir} skill={skill} copy={copy} />)}
    </li>
  );
}

function ExtendDialog({ skill, skills, onClose, onMade }: { skill: SkillEntry; skills: readonly SkillEntry[]; onClose: () => void; onMade: (skill: SkillEntry) => void }) {
  const { tr } = useI18n();
  const [name, setName] = useState(() => copyName(skill.name, skills.filter((s) => s.scope === skill.scope).map((s) => s.name)));
  const [error, setError] = useState<MessageKey | null>(null);
  const [isBusy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  async function create(): Promise<void> {
    if (isBusy) return;
    if (!isSkillName(name)) {
      setError(NAME_PROBLEM);
      field.current?.focus();
      return;
    }
    setBusy(true);
    const result = await request(() => window.mc.skills.extend(skill.skillRef, name));
    setBusy(false);
    if (result.ok) onMade(result.entry);
    else setError(SKILL_ERRORS[result.code]);
  }

  return (
    <Dialog
      open
      size="sm"
      onClose={onClose}
      dismissable={!isBusy}
      title={tr('Rozszerz: {name}', { name: skill.name })}
      testId="skill-extend"
      initialFocus={field}
      footer={(
        <>
          <Button disabled={isBusy} onClick={onClose}>{tr('Anuluj')}</Button>
          <Button variant="primary" loading={isBusy} onClick={() => void create()} testId="skill-extend-create">{tr('Utwórz')}</Button>
        </>
      )}
    >
      <Field label={tr('Nazwa')} hint={tr('Nowa umiejętność każe agentowi najpierw użyć „{name}”, a potem dodaje własne instrukcje.', { name: skill.name })} error={error && tr(error)}>
        <Input
          ref={field}
          value={name}
          onChange={(text) => { setName(text); setError(null); }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void create(); }}
          testId="skill-extend-name"
        />
      </Field>
    </Dialog>
  );
}

export function SkillsPage() {
  const { tr } = useI18n();
  const project = useStore((st) => st.s.projects.find((p) => p.id === st.s.activeProjectId && p.path !== '')) ?? null;
  const projectId = project?.id ?? null;
  const { skills, failed, reload } = useSkills(projectId);
  const [query, setQuery] = useState('');
  const [editor, setEditor] = useState<{ target: SkillEditorTarget; projectId: string | null; id: number } | null>(null);
  const [extended, setExtended] = useState<SkillEntry | null>(null);
  const lastEditor = useRef(0);
  const groups = useMemo(() => groupSkills(skills ?? [], query), [skills, query]);
  // The project may change behind an open editor (an agent opens a grid): the skill still goes where it was begun.
  const open = (target: SkillEditorTarget) => setEditor({ target, projectId, id: ++lastEditor.current });
  const newButton = <Button variant="primary" icon="plus" onClick={() => open({ kind: 'new' })} testId="skill-new">{tr('Nowa umiejętność')}</Button>;

  return (
    <div className="catalog-skills" data-testid="skills-page">
      <header className="catalog-skills__head">
        <h1 className="catalog-skills__title">{tr('Umiejętności')}</h1>
        <SearchField className="catalog-skills__search" value={query} onChange={setQuery} placeholder={tr('Szukaj umiejętności')} aria-label={tr('Szukaj umiejętności')} testId="skills-search" />
        <Button icon="layout" onClick={() => openGallery('skills')} testId="skills-gallery">{tr('Galeria')}</Button>
        {newButton}
      </header>
      {skills === null && !failed && <Skeleton lines={4} />}
      {skills === null && failed && (
        <EmptyState icon="warning" title={tr('Nie udało się wczytać tego widoku.')} actions={<Button onClick={reload} testId="skills-retry">{tr('Spróbuj ponownie')}</Button>} />
      )}
      {skills?.length === 0 && (
        <EmptyState icon="skills" title={tr('Nie ma jeszcze umiejętności')} description={tr('Umiejętność to folder z plikiem SKILL.md: instrukcje, które agent wczytuje, gdy ich potrzebuje.')} actions={<Button onClick={() => openGallery('skills')} testId="skills-empty-gallery">{tr('Zobacz gotowe w galerii')}</Button>} testId="skills-empty" />
      )}
      {skills !== null && skills.length > 0 && groups.length === 0 && <EmptyState icon="search" title={tr('Brak wyników dla „{query}”', { query })} />}
      {groups.map(({ scope, items }) => (
        <section key={scope} className="catalog-skills__group" data-testid={`skills-group-${scope}`} aria-labelledby={`catalog-skills-${scope}`}>
          <h2 id={`catalog-skills-${scope}`} className="catalog-skills__group-title">
            {tr(SCOPE_TITLES[scope])}
            {scope === 'project' && project && <span className="catalog-skills__group-name">{project.name}</span>}
          </h2>
          <ul className="catalog-skills__list">
            {items.map((skill) => <SkillRow key={skill.skillRef} skill={skill} projectId={projectId} onOpen={open} onExtend={setExtended} />)}
          </ul>
        </section>
      ))}
      {editor && (
        <SkillEditor key={editor.id} target={editor.target} projectId={editor.projectId} skills={skills ?? []} onClose={() => setEditor((now) => (now?.id === editor.id ? null : now))} />
      )}
      {extended && (
        <ExtendDialog
          skill={extended}
          skills={skills ?? []}
          onClose={() => setExtended(null)}
          onMade={(made) => {
            setExtended(null);
            open({ kind: 'edit', skillRef: made.skillRef });
          }}
        />
      )}
    </div>
  );
}

export default SkillsPage;
