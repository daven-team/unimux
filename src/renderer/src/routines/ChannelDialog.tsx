/** Makes a group of agents or changes one: who is in it, its name and who hands out the work. */
import { useState, type JSX } from 'react';
import { agentLabel } from '../../../shared/agentNames';
import { agentRefSlug } from '../../../shared/catalog';
import { agentName, CHANNEL_LIMITS, type ConductorChannel } from '../../../shared/conductor';
import { PROVIDER_REGISTRY } from '../../../shared/providers.gen';
import { AgentAvatar } from '../agent/AgentAvatar';
import { BUILTIN, unlistedAgent, useAgentDirectory, useIsListComplete, type AgentSummary } from '../agent/agentDirectory';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { Button, Callout, Dialog, Field, Icon, Input } from '../ui';
import { openMenuAt } from '../ui/ContextMenu';
import { saveChannel } from './conductorStore';
import './routines.css';

const PARALLEL = CHANNEL_LIMITS.maxParallel[2];
const ASSIGNMENTS = CHANNEL_LIMITS.maxAutoAssignmentsPerRequest[2];
/** The members and the one that leads them. */
const MAX_AGENTS = CHANNEL_LIMITS.members[1] + 1;
const MAX_NAME = 80;

/** The providers without MCP servers, so without the team tools: their agents work on a task but cannot hand one out. */
const CANNOT_LEAD = PROVIDER_REGISTRY.filter((p) => p.agentTransport === 'pi-rpc').map((p): string => p.id);

interface Choice {
  agent: AgentSummary;
  label: string;
  /** It cannot work now: its provider is turned off, its file cannot be read, or there is none any more. */
  isGone: boolean;
  /** It has no file any more, so a group with it is not saved. */
  isDeleted: boolean;
}

/** The agents to choose from; those of `channel` also when the list has them no more. */
function useChoices(projectId: string, channel: ConductorChannel | undefined): Choice[] {
  const { tr } = useI18n();
  const directory = useAgentDirectory();
  const agents = directory.filter((a) => !a.broken);
  const settings = useStore((st) => st.s.settings);
  const isComplete = useIsListComplete();
  const lost = [...new Set(channel ? [channel.leadAgentRef, ...channel.memberAgentRefs] : [])].filter((ref) => !agents.some((a) => a.agentRef === ref));
  return [
    ...agents.map((agent): Choice => ({ agent, label: agentLabel(agent, agents, tr), isGone: false, isDeleted: false })),
    ...lost.map((ref): Choice => ({
      agent: unlistedAgent(ref, undefined, settings, projectId), label: isComplete ? tr('{name} (niedostępny)', { name: agentName(ref) }) : agentName(ref), isGone: isComplete,
      isDeleted: isComplete && !ref.startsWith(BUILTIN) && !directory.some((a) => a.agentRef === ref),
    })),
  ];
}

/** An agent to click: in the group or not. */
function Face({ choice: { agent, label }, isIn, disabled, onClick }: { choice: Choice; isIn: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <Button variant="ghost" className="channel-form__face" aria-pressed={isIn} title={label} disabled={disabled} testId={`channel-member-${agentRefSlug(agent.agentRef)}`} onClick={onClick}>
      <span className="channel-form__picture">
        <AgentAvatar agent={agent} size="lg" />
        {isIn && <span className="channel-form__check"><Icon name="check" size={12} /></span>}
      </span>
      <span className="channel-form__label">{label}</span>
    </Button>
  );
}

export interface ChannelDialogProps {
  projectId: string;
  /** The group to change; without it a new one is made. */
  channel?: ConductorChannel;
  onClose: () => void;
}

export function ChannelDialog({ projectId, channel, onClose }: ChannelDialogProps): JSX.Element {
  const { tr } = useI18n();
  const choices = useChoices(projectId, channel);
  const [name, setName] = useState(channel?.name ?? '');
  const [chosenLead, setLead] = useState(channel?.leadAgentRef);
  /** In the order they were chosen. */
  const [picked, setPicked] = useState<readonly string[]>(channel ? [channel.leadAgentRef, ...channel.memberAgentRefs] : []);
  const [isSaving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Those of them there still are. */
  const inGroup = picked.flatMap((ref) => choices.find((c) => c.agent.agentRef === ref) ?? []);
  // Whoever led the group goes on, also while it cannot work or on a provider that would not be offered.
  const leads = inGroup.filter(({ agent, isGone }) => agent.agentRef === channel?.leadAgentRef || !isGone && !CANNOT_LEAD.includes(agent.provider));
  const lead = leads.find(({ agent }) => agent.agentRef === chosenLead) ?? leads[0];
  const leadRef = lead?.agent.agentRef;
  const members = inGroup.map(({ agent }) => agent.agentRef).filter((ref) => ref !== leadRef);
  const freeName = [...(lead ? [lead] : []), ...inGroup.filter((c) => c !== lead)].map((c) => c.label).join(', ');
  const isShort = inGroup.length < 2;
  const canSave = leadRef !== undefined && members.length > 0 && !isSaving;

  async function save(): Promise<void> {
    if (!canSave) return;
    setSaving(true);
    const failure = await saveChannel({
      id: channel?.id ?? crypto.randomUUID(), name: name.trim() || [...freeName].slice(0, MAX_NAME).join('').trim(), projectId, leadAgentRef: leadRef, memberAgentRefs: members,
      maxParallel: channel?.maxParallel ?? PARALLEL, maxAutoAssignmentsPerRequest: channel?.maxAutoAssignmentsPerRequest ?? ASSIGNMENTS,
    });
    setSaving(false);
    setError(failure);
    if (failure === null) onClose();
  }

  function setLeadTo(agentRef: string): void {
    setLead(agentRef);
    if (lead?.isDeleted) setPicked(picked.filter((ref) => ref !== leadRef));
  }

  const chooseLead = (button: HTMLElement): void => openMenuAt(button, leads.map(({ agent, label }) => ({
    id: agent.agentRef, label, media: <AgentAvatar agent={agent} />, checked: agent.agentRef === leadRef, testId: `channel-lead-${agentRefSlug(agent.agentRef)}`,
    onSelect: () => setLeadTo(agent.agentRef),
  })));

  return (
    <Dialog
      open
      onClose={onClose}
      title={tr(channel ? 'Edytuj grupę' : 'Nowa grupa')}
      testId="dialog-channel"
      onKeyDown={(e) => e.stopPropagation()}
      footer={(
        <>
          <Button testId="channel-cancel" onClick={onClose}>{tr('Anuluj')}</Button>
          <Button variant="primary" testId="channel-save" loading={isSaving} disabled={!canSave} onClick={() => void save()}>{tr(channel ? 'Zapisz' : 'Utwórz')}</Button>
        </>
      )}
    >
      <div className="channel-form">
        <div role="group" aria-label={tr('Agenci')} aria-describedby={isShort ? 'channel-short' : undefined} className="channel-form__faces">
          {choices.map((choice) => {
            const { agentRef } = choice.agent;
            const isIn = picked.includes(agentRef);
            return (
              <Face
                key={agentRef}
                choice={choice}
                isIn={isIn}
                disabled={isSaving || !isIn && inGroup.length >= MAX_AGENTS}
                onClick={() => setPicked(isIn ? picked.filter((ref) => ref !== agentRef) : [...picked, agentRef])}
              />
            );
          })}
        </div>
        <Field label={tr('Nazwa')}>
          <Input
            value={name}
            onChange={setName}
            placeholder={freeName}
            maxLength={MAX_NAME}
            testId="channel-name"
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void save(); }}
          />
        </Field>
        <div className="channel-form__lead">
          {lead && !isShort && (
            <Button variant="ghost" size="sm" iconRight={leads.length > 1 ? 'chevron-down' : undefined} disabled={leads.length < 2} aria-haspopup="menu" testId="channel-lead" onClick={(e) => chooseLead(e.currentTarget)}>
              {tr('Prowadzi: {name}', { name: lead.label })}
            </Button>
          )}
          {isShort && <span id="channel-short" className="channel-form__note" data-testid="channel-short">{tr('Wybierz co najmniej dwóch agentów')}</span>}
          {!lead && !isShort && <span className="channel-form__note" data-testid="channel-no-lead">{tr('Dodaj agenta, który może prowadzić grupę')}</span>}
        </div>
        {error !== null && <Callout tone="danger">{tr('Nie udało się zapisać grupy: {error}', { error })}</Callout>}
      </div>
    </Dialog>
  );
}
