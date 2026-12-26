/** The skills page (rail page `skills`): the skills of the user and of the active project, and below them the ready ones. */
import { useEffect, useRef, useState } from 'react';
import { skillRefSlug, type SkillEntry } from '../../../shared/skills';
import { useI18n } from '../i18n';
import { useSkillShelf } from '../starterGallery/SkillShelf';
import { readySkills, starterOf } from '../starterGallery/useOwnItems';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { Clip } from '../ui/Clip';
import { useConfirm } from '../ui/ConfirmDialog';
import { openMenu } from '../ui/ContextMenu';
import { EmptyState } from '../ui/EmptyState';
import { Item } from '../ui/Item';
import { MoreButton } from '../ui/MoreButton';
import { PageArt } from '../ui/PageArt';
import { PageFrame, type PageState } from '../ui/PageFrame';
import { PanelList } from '../ui/Panel';
import { SearchField } from '../ui/SearchField';
import type { MenuItem } from '../ui/types';
import { applyToSkill, removeSkill, skillProblemText, useSkills } from './skillActions';
import { SkillLook, useCopyReaders } from './SkillCopies';
import { SkillEditor, type SkillEditorTarget } from './SkillEditor';
import { changedCopies, editableSkill, isReachable, realProblems, shownSkills, type SkillWords } from './skillsView';
import './SkillsPage.css';

/** From so many skills on it is quicker to search than to look. */
const SEARCH_FROM = 8;

interface RowProps extends SkillWords {
  skill: SkillEntry;
  projectId: string | null;
  onOpen: (target: SkillEditorTarget) => void;
  onLook: () => void;
}

function SkillRow({ skill, title, about, projectId, onOpen, onLook }: RowProps) {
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
  async function makeForProject(project: string): Promise<void> {
    const made = await applyToSkill(() => window.mc.skills.overrideForProject(skillRef, project));
    if (made) onOpen({ kind: 'edit', skillRef: made.entry.skillRef });
  }

  const isKnown = isReachable(skill);
  const isReadable = isKnown && skill.hash !== '';
  const menu: MenuItem[] = [
    ...(isReadable ? [{ id: 'duplicate', label: tr('Duplikuj'), icon: 'duplicate', testId: 'skill-menu-duplicate', onSelect: () => onOpen({ kind: 'copy', skillRef }) } satisfies MenuItem] : []),
    ...(isReadable && skill.scope === 'user' && projectId ? [{ id: 'override', label: tr('Zrób wersję dla projektu'), icon: 'copy', testId: 'skill-menu-override', onSelect: () => void makeForProject(projectId) } satisfies MenuItem] : []),
    ...(isKnown ? [{ id: 'enabled', label: tr(skill.enabled ? 'Wyłącz' : 'Włącz'), icon: skill.enabled ? 'eye-off' : 'eye', testId: 'skill-menu-enabled', onSelect: () => void applyToSkill(() => window.mc.skills.setEnabled(skillRef, !skill.enabled)) } satisfies MenuItem] : []),
    { id: 'reveal', label: tr('Pokaż w menedżerze plików'), icon: 'folder', testId: 'skill-menu-reveal', onSelect: () => window.mc.revealPath(skill.path) },
    ...(isReadable ? [
      { separator: true } satisfies MenuItem,
      { id: 'remove', label: tr('Usuń'), icon: 'trash', danger: true, testId: 'skill-menu-remove', onSelect: () => void removeSkill(skill, title, confirm) } satisfies MenuItem,
    ] : []),
  ];

  return (
    <Item
      className={skill.enabled ? 'skill-row' : 'skill-row is-off'}
      testId={`skill-row-${slug}`}
      title={<Clip>{title}</Clip>}
      description={trouble ? <Clip className="skill-row__trouble">{trouble}</Clip> : about ? <Clip>{about}</Clip> : undefined}
      meta={marks.length > 0 ? marks.join(', ') : undefined}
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

export function SkillsPage() {
  const { tr } = useI18n();
  const projectId = useStore((st) => st.s.projects.find((p) => p.id === st.s.activeProjectId && p.path !== '')?.id) ?? null;
  const { skills, failed, reload } = useSkills(projectId);
  const [typed, setTyped] = useState('');
  const [editor, setEditor] = useState<{ target: SkillEditorTarget; projectId: string | null; id: number } | null>(null);
  const [looked, setLooked] = useState<string | null>(null);
  const lastEditor = useRef(0);
  const lastLooked = useRef<string | null>(null);

  // What was looked at is settled, so the button that led there is gone: its row takes the focus.
  useEffect(() => {
    if (looked === null && lastLooked.current !== null && document.activeElement === document.body) {
      const row = document.querySelector<HTMLElement>(`[data-testid="skill-row-${skillRefSlug(lastLooked.current)}"]`);
      (row?.tabIndex === 0 ? row : row?.querySelector<HTMLElement>('button'))?.focus();
    }
    lastLooked.current = looked;
  }, [looked]);

  // A ready skill keeps the words the user chose it by: its own are for the agent, and in English.
  const wordsOf = (skill: SkillEntry): SkillWords => {
    const ready = starterOf(skill);
    return ready ? { title: tr(ready.title), about: tr(ready.about) } : { title: skill.name, about: skill.description };
  };
  // The project may change behind an open editor (an agent opens a grid): the skill still goes where it was begun.
  const open = (target: SkillEditorTarget) => setEditor({ target, projectId, id: ++lastEditor.current });
  const edit = (skillRef: string) => open({ kind: 'edit', skillRef });

  const own = skills ?? [];
  const canSearch = own.length >= SEARCH_FROM;
  const query = canSearch ? typed : '';
  const found = shownSkills(own, query, wordsOf);
  const { shelf, beside } = useSkillShelf({ items: readySkills(own), skills: own, query, projectId, onEdit: edit });
  const create = { label: tr('Nowa umiejętność'), onClick: () => open({ kind: 'new' }), testId: 'skill-new' };
  const lookedAt = own.find(({ skillRef }) => skillRef === looked);

  let state: PageState | null = null;
  if (skills === null) state = failed ? { kind: 'error', onRetry: reload } : { kind: 'loading' };
  else if (own.length === 0) {
    state = {
      kind: 'empty',
      title: tr('Naucz agentów swoich sposobów'),
      text: tr('Umiejętność to instrukcja, po którą agent sam sięga, gdy jej potrzebuje.'),
      art: <PageArt name="skills" />,
      content: shelf,
      action: create,
    };
  }

  return (
    <>
      <PageFrame
        title={tr('Umiejętności')}
        width="list"
        testId="skills-page"
        controls={canSearch ? <SearchField value={typed} onChange={setTyped} placeholder={tr('Szukaj')} aria-label={tr('Szukaj umiejętności')} testId="skills-search" /> : undefined}
        primary={create}
        state={state}
      >
        {found.length > 0 && (
          <PanelList ariaLabel={tr('Umiejętności')} className="skill-list" testId="skills-list">
            {found.map((skill) => <SkillRow key={skill.skillRef} skill={skill} {...wordsOf(skill)} projectId={projectId} onOpen={open} onLook={() => setLooked(skill.skillRef)} />)}
          </PanelList>
        )}
        {found.length === 0 && !shelf && <EmptyState title={tr('Brak wyników dla „{query}”', { query })} />}
        {shelf}
      </PageFrame>
      {beside}
      {editor && (
        <SkillEditor
          key={editor.id}
          target={editor.target}
          projectId={editor.projectId}
          skills={own}
          titleOf={(skill) => wordsOf(skill).title}
          onLook={setLooked}
          onClose={() => setEditor((now) => (now?.id === editor.id ? null : now))}
        />
      )}
      {lookedAt && <SkillLook skill={lookedAt} title={wordsOf(lookedAt).title} onClose={() => setLooked(null)} />}
    </>
  );
}

export default SkillsPage;
