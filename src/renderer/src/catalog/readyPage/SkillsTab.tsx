/** The skills of the page: those of the user and of the active project, and the ready ones to add. */
import { useEffect, useRef, useState } from 'react';
import { settingsSearchMatches } from '../../../../shared/settingsSearch';
import { skillRefSlug, type SkillEntry } from '../../../../shared/skills';
import type { Project } from '../../../../shared/types';
import { useI18n } from '../../i18n';
import { STARTER_SKILLS } from '../../starterGallery/content/skills';
import { freeAgentName } from '../../starterGallery/drafts';
import { addSkill } from '../../starterGallery/galleryActions';
import { SkillPreview } from '../../starterGallery/SkillPreview';
import type { StarterSkill } from '../../starterGallery/types';
import { useReadySkills } from '../../starterGallery/useOwnItems';
import { Button } from '../../ui/Button';
import { Clip } from '../../ui/Clip';
import { useConfirm } from '../../ui/ConfirmDialog';
import { openMenu } from '../../ui/ContextMenu';
import { EmptyState } from '../../ui/EmptyState';
import { Item, ItemGlyph } from '../../ui/Item';
import { MoreButton } from '../../ui/MoreButton';
import type { MenuItem } from '../../ui/types';
import { applyToSkill, removeSkill, sayFailedCopies, saySkillError, setSkillEnabled, skillProblemText } from '../skillActions';
import { SkillLook, useCopyReaders, type CopyQuestion } from '../SkillCopies';
import { SkillEditor, type SkillEditorTarget } from '../SkillEditor';
import { skillLabel, skillTitle, starterOf } from '../skillTitle';
import { changedCopies, editableSkill, isReachable, projectVersionName, realProblems, shownSkills, type SkillWords } from '../skillsView';
import { Lines, ReadyShelves, Shelf } from './ReadyCard';
import { focusCard, focusOn, useAdded, useRemoval, type TabView } from './useAdded';
import '../skills.css';

const NEW = 'skill-new';
const cardId = (skillRef: string): string => `skill-row-${skillRefSlug(skillRef)}`;

interface CardProps extends SkillWords {
  skill: SkillEntry;
  /** The project the page shows, with the version of the skill that it has. */
  project: { id: string; version: SkillEntry | undefined } | null;
  onOpen: (target: SkillEditorTarget) => void;
  onLook: () => void;
  onRemoved: () => void;
}

function SkillCard({ skill, title, about, project, onOpen, onLook, onRemoved }: CardProps) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const readers = useCopyReaders();
  const { skillRef } = skill;
  const slug = skillRefSlug(skillRef);
  const canEdit = editableSkill(skill);
  const [problem] = realProblems(skill);
  const changed = changedCopies(skill);
  const trouble = problem ? skillProblemText(problem) : changed.length > 0 ? tr('Ktoś zmienił kopię dla {providers}.', { providers: readers(changed) }) : null;
  const edit = () => onOpen({ kind: 'edit', skillRef });
  const marks = [...(skill.scope === 'project' ? [tr('Ten projekt')] : []), ...(skill.enabled ? [] : [tr('wyłączona')])];

  /** The version has a name of its own, so it opens to show it. */
  async function makeForProject(id: string): Promise<void> {
    const made = await applyToSkill(() => window.mc.skills.overrideForProject(skillRef, id));
    if (!made) return;
    sayFailedCopies(made.entry);
    onOpen({ kind: 'edit', skillRef: made.entry.skillRef });
  }
  async function remove(): Promise<void> {
    if (await removeSkill(skill, skillLabel(skill), confirm)) onRemoved();
  }

  const isKnown = isReachable(skill);
  const isReadable = isKnown && skill.hash !== '';
  /** The project has its version, or gets one; a version whose file is broken says so in its own row. */
  function versionItem(): MenuItem[] {
    if (!project || !isReadable || skill.scope !== 'user') return [];
    const { id, version } = project;
    if (!version) return [{ id: 'override', label: tr('Zrób wersję dla projektu'), icon: 'copy', testId: 'skill-menu-override', onSelect: () => void makeForProject(id) }];
    return editableSkill(version) ? [{ id: 'version', label: tr('Otwórz wersję dla projektu'), icon: 'copy', testId: 'skill-menu-version', onSelect: () => onOpen({ kind: 'edit', skillRef: version.skillRef }) }] : [];
  }
  const menu: MenuItem[] = [
    ...(isReadable ? [{ id: 'duplicate', label: tr('Duplikuj'), icon: 'duplicate', testId: 'skill-menu-duplicate', onSelect: () => onOpen({ kind: 'copy', skillRef }) } satisfies MenuItem] : []),
    ...versionItem(),
    ...(isKnown ? [{ id: 'enabled', label: tr(skill.enabled ? 'Wyłącz' : 'Włącz'), icon: skill.enabled ? 'eye-off' : 'eye', testId: 'skill-menu-enabled', onSelect: () => void setSkillEnabled(skill, !skill.enabled) } satisfies MenuItem] : []),
    { id: 'reveal', label: tr('Pokaż w menedżerze plików'), icon: 'folder', testId: 'skill-menu-reveal', onSelect: () => window.mc.revealPath(skill.path) },
    ...(isReadable ? [
      { separator: true } satisfies MenuItem,
      { id: 'remove', label: tr('Usuń'), icon: 'trash', danger: true, testId: 'skill-menu-remove', onSelect: () => void remove() } satisfies MenuItem,
    ] : []),
  ];

  const line = trouble ?? [...marks, ...(about ? [about] : [])].join(' · ');
  return (
    <Item
      density="card"
      keepsActions
      testId={cardId(skillRef)}
      media={<ItemGlyph icon={starterOf(skill)?.icon ?? 'skills'} />}
      title={<Clip className={skill.enabled ? undefined : 'ready-own__off'}>{title}</Clip>}
      description={line ? <Lines className={trouble ? 'ready-own__trouble' : undefined}>{line}</Lines> : undefined}
      onClick={canEdit ? edit : undefined}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(e.clientX, e.clientY, menu);
      }}
      actions={(
        <>
          {trouble && <Button size="sm" aria-label={`${tr('Zobacz')}: ${title}`} onClick={changed.length === 0 && canEdit ? edit : onLook} testId={`skill-look-${slug}`}>{tr('Zobacz')}</Button>}
          <MoreButton items={menu} label={tr('Akcje umiejętności {name}', { name: title })} testId={`skill-menu-${slug}`} />
        </>
      )}
    />
  );
}

interface SkillsTabProps {
  /** The one in front, when it has a folder. */
  project: Project | undefined;
  skills: SkillEntry[] | null;
  failed: boolean;
  reload: () => void;
  query: string;
}

export function useSkillsTab({ project, skills, failed, reload, query }: SkillsTabProps): TabView {
  const { tr } = useI18n();
  const projectId = project?.id ?? null;
  const [editor, setEditor] = useState<{ target: SkillEditorTarget; projectId: string | null; id: number } | null>(null);
  const [looked, setLooked] = useState<{ skillRef: string; about: CopyQuestion } | null>(null);
  const [adding, setAdding] = useState<readonly string[]>([]);
  const [shown, setShown] = useState<StarterSkill | null>(null);
  const [said, setSaid] = useState('');
  const lastEditor = useRef(0);
  const lastLooked = useRef(looked);

  // What was looked at is settled, so the button that led there is gone: the editor it stood in takes the focus, else its card.
  useEffect(() => {
    if (looked === null && lastLooked.current !== null && document.activeElement === document.body) {
      const form = document.querySelector<HTMLElement>('[data-testid="skill-editor"]');
      if (form) form.focus();
      else if (!editor) focusCard(cardId(lastLooked.current.skillRef));
    }
    lastLooked.current = looked;
  }, [looked]);

  const wordsOf = (skill: SkillEntry): SkillWords => {
    const ready = starterOf(skill);
    return { title: skillTitle(skill), about: ready ? tr(ready.about) : skill.description };
  };
  // The project may change behind an open editor (an agent opens a grid): the skill still goes where it was begun.
  // What is typed in an open editor goes only when the user says so.
  const open = (target: SkillEditorTarget) => setEditor((now) => now ?? { target, projectId, id: ++lastEditor.current });

  const own = skills ?? [];
  const refsOf = (some: readonly SkillEntry[]) => some.map(({ skillRef }) => skillRef);
  const [added, note] = useAdded(skills && refsOf(own));
  // What was just added stands where it was pressed: twice on one page it would only push the cards away from under the pointer.
  const marked = Object.values(added);
  const found = shownSkills(own.filter(({ skillRef }) => !marked.includes(skillRef)), query, wordsOf);
  const noteRemoved = useRemoval(refsOf(own), refsOf(found), (ref) => (ref === undefined ? focusOn(NEW) : focusCard(cardId(ref))));
  const missing = useReadySkills(own);
  const ready = STARTER_SKILLS.filter((item) => (
    (item.id in added || adding.includes(item.id) || missing.includes(item)) && settingsSearchMatches(`${tr(item.title)} ${tr(item.about)}`, query)
  ));
  const lookedAt = looked && own.find(({ skillRef }) => skillRef === looked.skillRef);
  const projectOf = ({ name }: SkillEntry): CardProps['project'] => project
    ? { id: project.id, version: own.find((skill) => skill.scope === 'project' && skill.name === projectVersionName(name, project.path)) }
    : null;

  /** Each card saves on its own; the app writes them one by one. */
  async function add(item: StarterSkill): Promise<void> {
    if (adding.includes(item.id)) return;
    setAdding((now) => [...now, item.id]);
    const result = await addSkill(item, freeAgentName(item.id, own.filter(({ scope }) => scope === 'user').map(({ name }) => name)), null);
    setAdding((now) => now.filter((id) => id !== item.id));
    if (result.ok) noteAdded(item, result.entry);
    else saySkillError(result.code);
  }
  function noteAdded(item: StarterSkill, entry: SkillEntry): void {
    note(item.id, entry.skillRef);
    setSaid(tr('Dodano umiejętność: {name}', { name: tr(item.title) }));
    sayFailedCopies(entry);
  }

  return {
    primary: { label: tr('Nowa umiejętność'), icon: 'plus', onClick: () => open({ kind: 'new' }), testId: NEW },
    state: skills !== null ? null : failed ? { kind: 'error', onRetry: reload } : { kind: 'loading' },
    body: (
      <>
        {found.length > 0 && (
          <Shelf title={tr('Twoje umiejętności')} testId="skills-list">
            {found.map((skill, at) => (
              <SkillCard
                key={skill.skillRef}
                skill={skill}
                {...wordsOf(skill)}
                project={projectOf(skill)}
                onOpen={open}
                onLook={() => setLooked({ skillRef: skill.skillRef, about: 'changed' })}
                onRemoved={() => noteRemoved(skill.skillRef, at)}
              />
            ))}
          </Shelf>
        )}
        <ReadyShelves items={ready} added={added} adding={adding} onShow={setShown} onAdd={(item) => void add(item)} />
        {found.length === 0 && ready.length === 0 && <EmptyState title={tr('Brak wyników dla „{query}”', { query })} />}
      </>
    ),
    beside: (
      <>
        <span className="sr-only" role="status">{said}</span>
        {shown && (
          <SkillPreview
            item={shown}
            skills={own}
            projectId={projectId}
            added={own.find(({ skillRef }) => skillRef === added[shown.id])}
            onAdded={(entry) => noteAdded(shown, entry)}
            onClose={() => setShown(null)}
            onEdit={(skillRef) => open({ kind: 'edit', skillRef })}
          />
        )}
        {editor && (
          <SkillEditor
            key={editor.id}
            target={editor.target}
            projectId={editor.projectId}
            skills={own}
            titleOf={skillLabel}
            onLook={(skillRef, about) => setLooked({ skillRef, about })}
            onClose={() => setEditor((now) => (now?.id === editor.id ? null : now))}
          />
        )}
        {looked && lookedAt && <SkillLook skill={lookedAt} title={skillLabel(lookedAt)} about={looked.about} onClose={() => setLooked(null)} />}
      </>
    ),
  };
}
