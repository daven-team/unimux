/** The skills page (rail page `skills`): the skills of the user and of the active project, and below them the ready ones. */
import { useEffect, useRef, useState } from 'react';
import { skillRefSlug, type SkillEntry } from '../../../shared/skills';
import { useI18n } from '../i18n';
import { useSkillShelf } from '../starterGallery/SkillShelf';
import { useReadySkills } from '../starterGallery/useOwnItems';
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
import { applyToSkill, removeSkill, sayFailedCopies, setSkillEnabled, skillProblemText, useSkills } from './skillActions';
import { SkillLook, useCopyReaders, type CopyQuestion } from './SkillCopies';
import { SkillEditor, type SkillEditorTarget } from './SkillEditor';
import { skillLabel, skillTitle, starterOf } from './skillTitle';
import { changedCopies, editableSkill, isReachable, projectVersionName, realProblems, shownSkills, type SkillWords } from './skillsView';
import './SkillsPage.css';

/** From so many skills on it is quicker to search than to look. */
const SEARCH_FROM = 8;

/** Gives the focus to the row of a skill; to the button of one that cannot be opened. */
function focusRow(skillRef: string): void {
  const row = document.querySelector<HTMLElement>(`[data-testid="skill-row-${skillRefSlug(skillRef)}"]`);
  (row?.tabIndex === 0 ? row : row?.querySelector<HTMLElement>('button'))?.focus();
}

interface RowProps extends SkillWords {
  skill: SkillEntry;
  /** The project the page shows, with the version of the skill that it has. */
  project: { id: string; version: SkillEntry | undefined } | null;
  onOpen: (target: SkillEditorTarget) => void;
  onLook: () => void;
  onRemoved: () => void;
}

function SkillRow({ skill, title, about, project, onOpen, onLook, onRemoved }: RowProps) {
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
  const active = useStore((st) => st.s.projects.find((p) => p.id === st.s.activeProjectId && p.path !== ''));
  const projectId = active?.id ?? null;
  const { skills, failed, reload } = useSkills(projectId);
  const [typed, setTyped] = useState('');
  const [editor, setEditor] = useState<{ target: SkillEditorTarget; projectId: string | null; id: number } | null>(null);
  const [looked, setLooked] = useState<{ skillRef: string; about: CopyQuestion } | null>(null);
  const [removed, setRemoved] = useState<{ skillRef: string; at: number } | null>(null);
  const lastEditor = useRef(0);
  const lastLooked = useRef(looked);

  // What was looked at is settled, so the button that led there is gone: the editor it stood in takes the focus, else its row.
  useEffect(() => {
    if (looked === null && lastLooked.current !== null && document.activeElement === document.body) {
      const form = document.querySelector<HTMLElement>('[data-testid="skill-editor"]');
      if (form) form.focus();
      else if (!editor) focusRow(lastLooked.current.skillRef);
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
  const edit = (skillRef: string) => open({ kind: 'edit', skillRef });

  const own = skills ?? [];
  const canSearch = own.length >= SEARCH_FROM;
  const query = canSearch ? typed : '';
  const found = shownSkills(own, query, wordsOf);
  const { shelf, beside } = useSkillShelf({ items: useReadySkills(own), skills: own, query, projectId, onEdit: edit });
  const create = { label: tr('Nowa umiejętność'), icon: 'plus' as const, onClick: () => open({ kind: 'new' }), testId: 'skill-new' };
  const lookedAt = looked && own.find(({ skillRef }) => skillRef === looked.skillRef);
  const projectOf = ({ name }: SkillEntry): RowProps['project'] => active
    ? { id: active.id, version: own.find((skill) => skill.scope === 'project' && skill.name === projectVersionName(name, active.path)) }
    : null;

  // The row of a deleted skill is gone with its menu: the one in its place takes the focus.
  useEffect(() => {
    if (!removed || own.some(({ skillRef }) => skillRef === removed.skillRef)) return;
    setRemoved(null);
    if (document.activeElement !== document.body) return;
    const next = found[Math.min(removed.at, found.length - 1)];
    if (next) focusRow(next.skillRef);
    else document.querySelector<HTMLElement>('[data-testid="skill-new"]')?.focus();
  }, [removed, skills]);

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
            {found.map((skill, at) => (
              <SkillRow
                key={skill.skillRef}
                skill={skill}
                {...wordsOf(skill)}
                project={projectOf(skill)}
                onOpen={open}
                onLook={() => setLooked({ skillRef: skill.skillRef, about: 'changed' })}
                onRemoved={() => setRemoved({ skillRef: skill.skillRef, at })}
              />
            ))}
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
          titleOf={skillLabel}
          onLook={(skillRef, about) => setLooked({ skillRef, about })}
          onClose={() => setEditor((now) => (now?.id === editor.id ? null : now))}
        />
      )}
      {looked && lookedAt && <SkillLook skill={lookedAt} title={skillLabel(lookedAt)} about={looked.about} onClose={() => setLooked(null)} />}
    </>
  );
}

export default SkillsPage;
