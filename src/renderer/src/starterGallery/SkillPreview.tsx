/** One ready skill to read and to add: for every project or for this one, under a name of its own. */
import { useMemo, useState } from 'react';
import type { MessageKey } from '../../../shared/i18n';
import { providerDisplayName } from '../../../shared/providers';
import type { SkillEntry, SkillScope } from '../../../shared/skills';
import { NAME_PROBLEM } from '../catalog/agentForm';
import { SKILL_ERRORS } from '../catalog/skillActions';
import { isSkillName } from '../catalog/skillsView';
import { renderMarkdown } from '../components/markdown';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { Button, Callout, Field, Input, SegmentedControl } from '../ui';
import { readStarterFile } from './content/starterFile';
import { freeAgentName } from './drafts';
import { addSkill } from './galleryActions';
import { PreviewFrame, type PreviewProps } from './PreviewFrame';
import type { StarterSkill } from './types';
import { agentProviders, copyProviders, useOwnItems, type OwnItems } from './useOwnItems';

/** The text comes from this gallery; it is drawn the way the notes and files are. */
function MarkdownText({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  return <div className="markdown-preview starter-preview__text" dangerouslySetInnerHTML={{ __html: html }} />;
}

/** Above a text in English: whom it is for. The description is the part of it by which an agent knows when to use the item. */
function ForAgents({ description }: { description: string }) {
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

/** Saving one skill brings the copies of all of them up to date (`sync_mirrors` of unimux-catalog). */
function SkillCopies({ own }: { own: OwnItems }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const providers = copyProviders(agentProviders(own.agents)).map((id) => providerDisplayName(id, settings));
  if (providers.length === 0) return null;
  return (
    <span className="starter-preview__muted" data-testid="gallery-copies">
      {tr('unimux zapisze też kopie wszystkich Twoich umiejętności dla {providers}, także w folderach projektów, które mają własne umiejętności.', { providers: providers.join(', ') })}
    </span>
  );
}

/** Where a skill goes: next to those of the same place, if there is one that the CLIs read. */
function skillPath(own: OwnItems, scope: SkillScope, projectPath: string | null, name: string): string {
  const neighbour = own.skills.find((entry) => entry.scope === scope && entry.enabled)?.path;
  const fallback = projectPath === null ? '~/.claude/skills' : inFolder(projectPath, '.claude', 'skills');
  return inFolder(folderOf(neighbour, 2, fallback), name, 'SKILL.md');
}

interface SkillPreviewProps extends PreviewProps<StarterSkill> { onEdit: (skillRef: string) => void }

function LoadedPreview({ item, own, projectId, onClose, onEdit }: SkillPreviewProps & { own: OwnItems }) {
  const { tr } = useI18n();
  const projectPath = useStore((st) => st.s.projects.find((p) => p.id === projectId)?.path ?? '');
  const [scope, setScope] = useState<SkillScope>('user');
  const [typed, setTyped] = useState<string | null>(null);
  const [isBusy, setBusy] = useState(false);
  const [saved, setSaved] = useState<SkillEntry | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);

  const taken = own.skills.filter((entry) => entry.scope === scope).map((entry) => entry.name);
  const name = typed ?? freeAgentName(item.id, taken);
  const nameError = !isSkillName(name) ? NAME_PROBLEM : taken.includes(name) ? SKILL_ERRORS.exists : null;

  async function add(): Promise<void> {
    if (isBusy || nameError) return;
    setBusy(true);
    const result = await addSkill(item, name, scope === 'project' ? projectId : null);
    setBusy(false);
    if (result.ok) setSaved(result.entry);
    else setError(SKILL_ERRORS[result.code]);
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
        : <Button variant="primary" loading={isBusy} disabled={nameError !== null} testId="gallery-add" onClick={() => void add()}>{tr('Dodaj')}</Button>}
      facts={[
        { label: 'Uprawnienia', value: tr('To same instrukcje, bez skryptów. Agent ma dalej tylko swoje uprawnienia.') },
        ...(saved ? [] : [{ label: 'Miejsce' as const, value: <><span className="starter-preview__path">{skillPath(own, scope, scope === 'project' ? projectPath : null, name)}</span><SkillCopies own={own} /></> }]),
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
    >
      <Field label={tr('Nazwa')} error={nameError && tr(nameError)} hint={typed === null && name !== item.id ? tr('Nazwa {name} jest zajęta, więc ta jest inna.', { name: item.id }) : undefined}>
        <Input value={name} onChange={setTyped} disabled={isBusy} testId="gallery-name" />
      </Field>
    </PreviewFrame>
  );
}

/** What the user has is read when a skill is looked at: only then does it matter. */
export function SkillPreview(props: SkillPreviewProps) {
  const own = useOwnItems(props.projectId);
  return own && <LoadedPreview {...props} own={own} />;
}
