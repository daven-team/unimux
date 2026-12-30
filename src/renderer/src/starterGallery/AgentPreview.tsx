/** One ready agent to read and to add. What it writes and where it leads is the page's (catalog/readyPage/AgentsTab.tsx). */
import type { AgentEntry } from '../../../shared/catalog';
import { AgentAvatar } from '../agent/AgentAvatar';
import { useI18n } from '../i18n';
import { Button, Callout } from '../ui';
import { starterSkill } from './content/skills';
import { PreviewFrame, type PreviewProps } from './PreviewFrame';
import { ForAgents, MarkdownText } from './SkillPreview';
import type { StarterAgent } from './types';

interface AgentPreviewProps extends PreviewProps<StarterAgent> {
  /** The agent that was made of it on this visit. */
  added: AgentEntry | undefined;
  isBusy: boolean;
  /** Why the last try made none. */
  failure: string | null;
  /** `writes`: and opens a chat with it. */
  onAdd: (writes: boolean) => void;
  onWrite: (entry: AgentEntry) => void;
  /** Takes it to the page of a new agent. */
  onChange: () => void;
}

export function AgentPreview({ item, projectId, added, isBusy, failure, onAdd, onWrite, onChange, onClose }: AgentPreviewProps) {
  const { tr } = useI18n();
  // A chat is always in a project.
  const canWrite = projectId !== null;
  const actions = added
    ? canWrite && <Button variant="primary" testId="gallery-write" onClick={() => onWrite(added)}>{tr('Nowy czat')}</Button>
    : (
      <>
        {canWrite && <Button disabled={isBusy} testId="gallery-change" onClick={onChange}>{tr('Zmień przed dodaniem')}</Button>}
        {canWrite && <Button disabled={isBusy} testId="gallery-add-write" onClick={() => onAdd(true)}>{tr('Dodaj i napisz')}</Button>}
        <Button variant="primary" loading={isBusy} testId="gallery-add" onClick={() => onAdd(false)}>{tr('Dodaj')}</Button>
      </>
    );
  return (
    <PreviewFrame
      item={item}
      onClose={onClose}
      isBusy={isBusy}
      media={<AgentAvatar agent={{ face: item.face, color: item.color, provider: 'claude', builtin: false }} size="start" />}
      added={added ? added.path ?? tr(item.title) : null}
      notice={!added && failure !== null && <Callout tone="danger" testId="gallery-failure">{failure}</Callout>}
      actions={actions}
      facts={[
        { label: 'Pierwsze zadania', value: <ul className="starter-preview__lines">{item.starters.map((text) => <li key={text}>{tr(text)}</li>)}</ul> },
        { label: 'Umiejętności', value: item.skills.length > 0 && <span>{item.skills.flatMap((name) => starterSkill(name) ?? []).map(({ title }) => tr(title)).join(', ')}</span> },
      ]}
      textTitle="Instrukcje"
      text={<><ForAgents description={item.description} /><MarkdownText text={item.instructions} /></>}
    />
  );
}
