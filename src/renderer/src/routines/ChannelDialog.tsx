/** Makes a conductor channel or changes one: its name, the lead, the members and how much they do at once. */
import { useEffect, useState, type JSX } from 'react';
import { agentRefSlug } from '../../../shared/catalog';
import { agentName, CHANNEL_LIMITS, memberWorktreesOn, type ConductorChannel } from '../../../shared/conductor';
import { PROVIDER_REGISTRY } from '../../../shared/providers.gen';
import { useAgentDirectory } from '../agent/agentDirectory';
import { KEPT_IN } from '../catalog/agentActions';
import { useGitProbe } from '../git/gitProbe';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { Button, Callout, Checkbox, Dialog, Field, Input, NumberField, Select } from '../ui';
import { saveChannel } from './conductorStore';
import './routines.css';

const [MIN_PARALLEL, MAX_PARALLEL, PARALLEL] = CHANNEL_LIMITS.maxParallel;
const [MIN_ASSIGNMENTS, MAX_ASSIGNMENTS, ASSIGNMENTS] = CHANNEL_LIMITS.maxAutoAssignmentsPerRequest;
const [, MAX_MEMBERS] = CHANNEL_LIMITS.members;

type Choice = [ref: string, label: string];

/** The providers without MCP servers, so without the team tools: their agents work on a task but cannot hand one out. */
const CANNOT_LEAD = PROVIDER_REGISTRY.filter((p) => p.agentTransport === 'pi-rpc').map((p): string => p.id);

/** The agents to choose from, for the members and for the lead; those of `channel` also when the list has them no more. */
function useChoices(channel: ConductorChannel | undefined): { choices: Choice[]; leads: Choice[] } {
  const { tr } = useI18n();
  const agents = useAgentDirectory().filter((a) => !a.broken);
  const label = ({ name, scope }: (typeof agents)[number]) =>
    (scope && agents.filter((a) => a.name === name).length > 1 ? `${name} (${tr(KEPT_IN[scope])})` : name);
  const gone = (channel ? [channel.leadAgentRef, ...channel.memberAgentRefs] : []).filter((ref) => !agents.some((a) => a.agentRef === ref));
  const choices = [...agents.map((a): Choice => [a.agentRef, label(a)]), ...gone.map((ref): Choice => [ref, agentName(ref)])];
  const noLeads = agents.filter((a) => CANNOT_LEAD.includes(a.provider) && a.agentRef !== channel?.leadAgentRef).map((a) => a.agentRef);
  return { choices, leads: choices.filter(([ref]) => !noLeads.includes(ref)) };
}

/** Whether a member gets a git worktree of its own: the rule of `helper_worktree` (orchestration/worktrees.rs). False while it is not known. */
function useMemberWorktrees(projectId: string): boolean {
  const isWanted = useGitProbe(projectId) === 'repo';
  const isOn = useStore((st) => memberWorktreesOn(st.s.settings));
  const [canHave, setCanHave] = useState(false);
  useEffect(() => {
    setCanHave(false);
    if (!isWanted || !isOn) return;
    let isCurrent = true;
    // In a project that is a folder inside its repository, or without a commit to start from (its hash is all zeros), they share the folder.
    window.mc.git.worktrees(projectId).then(
      (answer) => { if (isCurrent) setCanHave(answer.ok && answer.data.some((w) => w.isProject && /[^0]/.test(w.head))); },
      () => undefined,
    );
    return () => { isCurrent = false; };
  }, [projectId, isWanted, isOn]);
  return canHave;
}

export interface ChannelDialogProps {
  projectId: string;
  /** The channel to change; without it a new one is made. */
  channel?: ConductorChannel;
  onClose: () => void;
}

export function ChannelDialog({ projectId, channel, onClose }: ChannelDialogProps): JSX.Element {
  const { tr } = useI18n();
  const { choices, leads } = useChoices(channel);
  const hasWorktrees = useMemberWorktrees(projectId);
  const [name, setName] = useState(channel?.name ?? '');
  const [chosenLead, setLead] = useState(channel?.leadAgentRef);
  const [picked, setPicked] = useState<readonly string[]>(channel?.memberAgentRefs ?? []);
  const [maxParallel, setMaxParallel] = useState<number>(channel?.maxParallel ?? PARALLEL);
  const [maxAssignments, setMaxAssignments] = useState<number>(channel?.maxAutoAssignmentsPerRequest ?? ASSIGNMENTS);
  const [isSaving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The agents may still be on their way when the dialog opens.
  const lead = chosenLead ?? leads[0]?.[0] ?? '';
  const members = picked.filter((ref) => ref !== lead);
  const canSave = name.trim() !== '' && lead !== '' && members.length > 0 && !isSaving;

  async function save(): Promise<void> {
    if (!canSave) return;
    setSaving(true);
    const failure = await saveChannel({
      id: channel?.id ?? crypto.randomUUID(), name: name.trim(), projectId, leadAgentRef: lead, memberAgentRefs: members, maxParallel,
      maxAutoAssignmentsPerRequest: maxAssignments,
    });
    setSaving(false);
    setError(failure);
    if (failure === null) onClose();
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={tr(channel ? 'Edytuj kanał' : 'Nowy kanał')}
      testId="dialog-channel"
      onKeyDown={(e) => e.stopPropagation()}
      footer={(
        <>
          <Button testId="channel-cancel" onClick={onClose}>{tr('Anuluj')}</Button>
          <Button variant="primary" testId="channel-save" loading={isSaving} disabled={!canSave} onClick={() => void save()}>{tr('Zapisz')}</Button>
        </>
      )}
    >
      <div className="channel-form">
        <p className="channel-form__about">{tr('Piszesz do prowadzącego. Wiadomość zaczętą od @nazwa dostaje ten członek, od @wszyscy każdy, a resztę rozdziela prowadzący.')}</p>
        <Field label={tr('Nazwa')}>
          <Input
            value={name}
            onChange={setName}
            maxLength={80}
            testId="channel-name"
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void save(); }}
          />
        </Field>
        <Field label={tr('Prowadzący')}>
          <Select value={lead} testId="channel-lead" onChange={(e) => setLead(e.target.value)}>
            {leads.map(([ref, label]) => <option key={ref} value={ref}>{label}</option>)}
          </Select>
        </Field>
        <fieldset className="channel-form__members">
          <legend>{tr('Członkowie')}</legend>
          {choices.filter(([ref]) => ref !== lead).map(([ref, label]) => {
            const isMember = members.includes(ref);
            return (
              <Checkbox
                key={ref}
                testId={`channel-member-${agentRefSlug(ref)}`}
                label={label}
                checked={isMember}
                disabled={!isMember && members.length >= MAX_MEMBERS}
                onChange={(checked) => setPicked(checked ? [...members, ref] : members.filter((m) => m !== ref))}
              />
            );
          })}
          {members.length === 0 && <p className="channel-form__about">{tr('Wybierz co najmniej jednego członka.')}</p>}
          {hasWorktrees && <p className="channel-form__about" data-testid="channel-worktrees">{tr('Każdy członek pracuje we własnym git worktree, więc nie widzi plików zmienionych przez pozostałych.')}</p>}
        </fieldset>
        <Field inline label={tr('Najwięcej naraz')}>
          <NumberField testId="channel-max-parallel" className="channel-form__number" value={maxParallel} min={MIN_PARALLEL} max={MAX_PARALLEL} onChange={setMaxParallel} />
        </Field>
        <Field inline label={tr('Najwięcej przydziałów na prośbę')}>
          <NumberField testId="channel-max-assignments" className="channel-form__number" value={maxAssignments} min={MIN_ASSIGNMENTS} max={MAX_ASSIGNMENTS} onChange={setMaxAssignments} />
        </Field>
        {error !== null && <Callout tone="danger">{tr('Nie udało się zapisać kanału: {error}', { error })}</Callout>}
      </div>
    </Dialog>
  );
}
