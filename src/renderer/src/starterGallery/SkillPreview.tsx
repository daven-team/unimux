/** One ready skill to read and to add: for every project or for this one. */
import { useMemo, useState } from 'react';
import type { MessageKey } from '../../../shared/i18n';
import type { SkillEntry, SkillScope } from '../../../shared/skills';
import { SKILL_ERRORS } from '../catalog/skillActions';
import { renderMarkdown } from '../components/markdown';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { Button, Callout, SegmentedControl } from '../ui';
import { readStarterFile } from './content/starterFile';
import { freeAgentName } from './drafts';
import { addSkill } from './galleryActions';
import { PreviewFrame, type PreviewProps } from './PreviewFrame';
import type { StarterSkill } from './types';

/** The text comes from this gallery; it is drawn the way the notes and files are. */
export function MarkdownText({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  return <div className="markdown-preview starter-preview__text" dangerouslySetInnerHTML={{ __html: html }} />;
}

/** Above a text in English: whom it is for. The description is the part of it by which an agent knows when to use the item. */
export function ForAgents({ description }: { description: string }) {
  const { tr } = useI18n();
  return (
    <>
      <p className="starter-preview__muted">{tr('Po angielsku, bo czyta to agent. Tobie odpowiada w Twoim języku.')}</p>
      <p className="starter-preview__description" lang="en">{description}</p>
    </>
  );
}

/** The folder of the files next to this one, or how the app calls it while there is none. */
const folderOf = (path: string | null | undefined, parts: number, fallback: string): string => {
  const folder = path?.split(/[\\/]/).slice(0, -parts).join(path.includes('\\') ? '\\' : '/');
  return folder || fallback;
};
const inFolder = (folder: string, ...parts: string[]): string => [folder, ...parts].join(folder.includes('\\') ? '\\' : '/');

/** Where a skill goes: next to those of the same place, if there is one that the CLIs read. */
function skillPath(skills: readonly SkillEntry[], scope: SkillScope, projectPath: string | null, name: string): string {
  const neighbour = skills.find((entry) => entry.scope === scope && entry.enabled)?.path;
  const fallback = projectPath === null ? '~/.claude/skills' : inFolder(projectPath, '.claude', 'skills');
  return inFolder(folderOf(neighbour, 2, fallback), name, 'SKILL.md');
}

interface SkillPreviewProps extends PreviewProps<StarterSkill> {
  /** The skills there are. */
  skills: readonly SkillEntry[];
  /** The one that was made of it on this visit. */
  added: SkillEntry | undefined;
  onAdded: (entry: SkillEntry) => void;
  onEdit: (skillRef: string) => void;
}

export function SkillPreview({ item, skills, projectId, added, onAdded, onClose, onEdit }: SkillPreviewProps) {
  const { tr } = useI18n();
  const projectPath = useStore((st) => st.s.projects.find((p) => p.id === projectId)?.path ?? '');
  const [scope, setScope] = useState<SkillScope>('user');
  const [isBusy, setBusy] = useState(false);
  const [saved, setSaved] = useState<SkillEntry | null>(added ?? null);
  const [error, setError] = useState<MessageKey | null>(null);

  const name = freeAgentName(item.id, skills.filter((entry) => entry.scope === scope).map((entry) => entry.name));

  async function add(): Promise<void> {
    if (isBusy) return;
    setBusy(true);
    const result = await addSkill(item, name, scope === 'project' ? projectId : null);
    setBusy(false);
    if (result.ok) {
      setSaved(result.entry);
      onAdded(result.entry);
    } else setError(SKILL_ERRORS[result.code]);
  }

  return (
    <PreviewFrame
      item={item}
      onClose={onClose}
      isBusy={isBusy}
      added={saved ? saved.path : null}
      notice={!saved && error && <Callout tone="danger" testId="gallery-failure">{tr(error)}</Callout>}
      actions={saved
        ? <Button variant="primary" testId="gallery-edit" onClick={() => { onClose(); onEdit(saved.skillRef); }}>{tr('Edytuj')}</Button>
        : <Button variant="primary" loading={isBusy} testId="gallery-add" onClick={() => void add()}>{tr('Dodaj')}</Button>}
      facts={[
        { label: 'Uprawnienia', value: tr('To same instrukcje, bez skryptów. Agent ma dalej tylko swoje uprawnienia.') },
        ...(saved ? [] : [{ label: 'Miejsce' as const, value: <span className="starter-preview__path">{skillPath(skills, scope, scope === 'project' ? projectPath : null, name)}</span> }]),
      ]}
      textTitle="Instrukcje"
      text={<><ForAgents description={item.description} /><MarkdownText text={readStarterFile(item.text).body} /></>}
      choice={projectPath !== '' && !saved && (
        <SegmentedControl
          ariaLabel={tr('Miejsce')}
          value={scope}
          disabled={isBusy}
          wrap
          testId="gallery-scope"
          options={[{ value: 'user', label: tr('Wszystkie projekty'), testId: 'gallery-scope-user' }, { value: 'project', label: tr('Ten projekt'), testId: 'gallery-scope-project' }]}
          onChange={setScope}
        />
      )}
    />
  );
}
