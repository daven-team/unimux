/**
 * The tab `Agent` of the right panel: the agent of the chat in front and, under it, what is known of that chat. Each row saves by
 * itself. An agent of the user has a file, and what is chosen here goes into it; the model and the permissions count for the open
 * chat too. A built-in agent, and one from the files of a project, get them for the chat alone, as in its head.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { AgentEntry } from '../../../shared/catalog';
import type { ChatThread, ModelChoice, PermissionLevel } from '../../../shared/chat';
import type { ProviderId } from '../../../shared/providers';
import type { SkillEntry } from '../../../shared/skills';
import { AgentAvatar } from '../agent/AgentAvatar';
import type { AgentSummary } from '../agent/agentDirectory';
import { faceColor, faceOf, MAX_DISPLAY_NAME, MAX_TITLE } from '../agent/agentFace';
import { useAgent, useDraftPermission, type DraftThread } from '../agent/agentUi';
import { DraftModel, ThreadModel, usePermission } from '../agent/ChatHeader';
import { changeDraft, chooseDraftModel, chooseThreadModel, confirmFullAccess, setDraftModel, setThreadModel, setThreadPermission } from '../agent/chatChoices';
import { draftKey, useComposerContent } from '../agent/composerContent';
import { agentTransportOf } from '../agent/composerLogic';
import { copyDiagnostics } from '../agent/diagnostics';
import { levelOn, PERMISSION_LABELS } from '../agent/headerLogic';
import { deleteMedia } from '../agent/mediaSpace';
import { hasUsage, ThreadCost } from '../agent/ThreadCost';
import { LazyTextCodeEditor } from '../components/LazyTextCodeEditor';
import { useI18n } from '../i18n';
import { forgetChoice } from '../models/choice';
import { askToDrop } from '../shell/askToDrop';
import { matchesShortcut } from '../shortcuts';
import { Button } from '../ui/Button';
import { useConfirm } from '../ui/ConfirmDialog';
import { openMenuAt } from '../ui/ContextMenu';
import { cx } from '../ui/cx';
import { Facts } from '../ui/Facts';
import { Field } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { Input } from '../ui/Input';
import { Problem } from '../ui/Problem';
import { Textarea } from '../ui/Textarea';
import { agentMenu, copyAgent } from './agentActions';
import { hasCliMode, startAgentInCell } from './agentCells';
import { openAgentEditor } from './agentEditorHost';
import {
  agentDefaults, changeAgent, dropTyped, readAgentFile, reloadAgentFile, saveTyped, typeInto, useAgentFile, type AgentFile, type TypedField,
} from './agentFile';
import { BrokenFile } from './AgentFileProblem';
import { formFromEntry, hexColor, isReadable, nameOf, permissionOptions, purposeOf, withModel, withProvider, type AgentForm } from './agentForm';
import { removeAgent } from './agentRemoval';
import { FacePicker } from './FacePicker';
import { NameChoice } from './NameList';
import { ERRORS, problemText } from './problemText';
import { skillChoice } from './skillChoice';
import './agentSettingsPanel.css';

const MAX_DESCRIPTION = 1024;

/** The chat in front: one that has begun, or one that waits for its first message. */
type Chat = { thread: ChatThread; draft: null } | { thread: null; draft: DraftThread };

interface RowProps {
  label: string;
  value?: string;
  testId: string;
  /** What it opens: a menu, or a part of the panel under it. */
  popup?: 'menu';
  isOpen?: boolean;
  controls?: string;
  disabled?: boolean;
  onClick: (row: HTMLElement) => void;
}

/** A line with its value on the right, as the field of the model beside it. */
function Row({ label, value, testId, popup, isOpen, controls, disabled, onClick }: RowProps) {
  return (
    <Button className="agent-row" iconRight={popup || isOpen !== undefined ? 'chevron-down' : 'chevron-right'} aria-haspopup={popup} aria-expanded={isOpen} aria-controls={controls} disabled={disabled} testId={testId} onClick={(e) => onClick(e.currentTarget)}>
      <span className="agent-row__label">{label}</span>
      {value && <span className="agent-row__value">{value}</span>}
    </Button>
  );
}

/** What was typed goes into the file once the field is left, also when it goes away with the chat. */
function useTypedField(agentRef: string, field: TypedField): { onBlur: () => void; onKeyDown: (e: KeyboardEvent<HTMLElement>) => void } {
  useEffect(() => () => void saveTyped(agentRef, field), [agentRef, field]);
  return {
    onBlur: () => void saveTyped(agentRef, field),
    onKeyDown: (e) => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void saveTyped(agentRef, field);
      } else if (e.key === 'Escape' && dropTyped(agentRef, field)) {
        // The next one closes the panel, where it lies over the chat.
        e.preventDefault();
        e.stopPropagation();
      }
    },
  };
}

interface FileProps {
  agentRef: string;
  file: AgentFile;
  form: AgentForm;
}

function NameField({ agentRef, file, form }: FileProps) {
  const { tr } = useI18n();
  return (
    <Field label={tr('Nazwa')}>
      <Input value={file.typed.name?.text ?? nameOf(form)} maxLength={MAX_DISPLAY_NAME} onChange={(text) => typeInto(agentRef, 'name', text)} testId="agent-panel-name" {...useTypedField(agentRef, 'name')} />
    </Field>
  );
}

function PurposeField({ agentRef, file, form }: FileProps) {
  const { tr } = useI18n();
  return (
    <Field label={tr('W czym pomaga')}>
      <Textarea
        value={file.typed.purpose?.text ?? purposeOf(form)}
        rows={2}
        autoGrow
        maxRows={6}
        maxLength={form.title.trim() ? MAX_TITLE : MAX_DESCRIPTION}
        onChange={(text) => typeInto(agentRef, 'purpose', text)}
        testId="agent-panel-purpose"
        {...useTypedField(agentRef, 'purpose')}
      />
    </Field>
  );
}

/** The face; of an own agent a button that opens the characters and colours under it. */
function Face({ agent, form, entry }: { agent: AgentSummary; form: AgentForm | null; entry: AgentEntry | null }) {
  const { tr } = useI18n();
  const id = useId();
  const [isOpen, setOpen] = useState(false);
  if (!form) return <div className="agent-panel__face"><AgentAvatar agent={agent} size="start" isStill /></div>;
  const face = faceOf(form.icon, form.name, form.description);
  const color = faceColor(hexColor(form.color), entry?.def.color, form.name);
  const save = (part: Partial<AgentForm>) => void changeAgent(agent.agentRef, (now) => ({ ...now, ...part }));
  return (
    <>
      <Button variant="ghost" className="agent-panel__face agent-panel__face--own" aria-label={tr('Zmień wygląd')} title={tr('Zmień wygląd')} aria-expanded={isOpen} aria-controls={isOpen ? id : undefined} testId="agent-panel-face" onClick={() => setOpen(!isOpen)}>
        <AgentAvatar agent={{ provider: form.provider, face, color, builtin: false }} size="start" isStill />
        <span className="agent-panel__pencil"><Icon name="edit" size={12} /></span>
      </Button>
      {isOpen && <div id={id} className="agent-panel__faces"><FacePicker face={face} color={color} onFace={(icon) => save({ icon })} onColor={(own) => save({ color: own })} /></div>}
    </>
  );
}

function SkillsRow({ agentRef, form, entry, projectId }: { agentRef: string; form: AgentForm; entry: AgentEntry; projectId: string }) {
  const { tr } = useI18n();
  const id = useId();
  const [isOpen, setOpen] = useState(false);
  /** `null` until they were read. */
  const [skills, setSkills] = useState<readonly SkillEntry[] | null>(null);
  useEffect(() => {
    if (!isOpen) return;
    let last = 0;
    const read = () => {
      const mine = ++last;
      window.mc.skills.list(projectId).then((list) => { if (mine === last) setSkills(list); }, () => undefined);
    };
    read();
    const off = window.mc.on('skills:changed', read);
    return () => { last = -1; off(); };
  }, [isOpen, projectId]);
  const { options, notes } = skillChoice(form, entry, skills ?? []);
  return (
    <>
      <Row label={tr('Umiejętności')} value={String(form.skills.length)} testId="agent-panel-skills" isOpen={isOpen} controls={isOpen ? id : undefined} onClick={() => setOpen(!isOpen)} />
      {isOpen && skills && (
        <div id={id} className="agent-panel__open" role="group" aria-label={tr('Umiejętności')}>
          <NameChoice names={form.skills} options={options} ariaLabel={tr('Umiejętności')} testId="agent-panel-skill" onChange={(names) => void changeAgent(agentRef, (now) => ({ ...now, skills: names }))} />
          {options.length === 0 && form.skills.length === 0 && <p className="agent-panel__note">{tr('Nie ma jeszcze umiejętności')}</p>}
          {notes.map((note) => <p key={note} className="agent-panel__note">{note}</p>)}
        </div>
      )}
    </>
  );
}

const firstLine = (text: string): string => text.split('\n').map((line) => line.replace(/^[#>*\-\s]+/, '').trim()).find(Boolean) ?? '';

/** The instructions over the whole panel; they are saved by their button. */
function Instructions({ agentRef, file, form, notice, onClose }: FileProps & { notice: ReactNode; onClose: () => void }) {
  const { tr } = useI18n();
  const [isSaving, setSaving] = useState(false);
  const typed = file.typed.instructions;

  async function save(): Promise<void> {
    if (isSaving) return;
    setSaving(true);
    const isSaved = await saveTyped(agentRef, 'instructions');
    setSaving(false);
    if (isSaved) onClose();
  }

  async function back(): Promise<void> {
    if (typed && !await askToDrop()) return;
    dropTyped(agentRef, 'instructions');
    onClose();
  }

  function onKeyDown(e: KeyboardEvent): void {
    const isSave = matchesShortcut('modal.save', e.nativeEvent);
    if (e.defaultPrevented || !isSave && e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    void (isSave ? save() : back());
  }

  return (
    <div className="agent-panel agent-panel--writing" data-testid="agent-panel-writing" onKeyDown={onKeyDown}>
      <div className="agent-panel__writing-head">
        <IconButton icon="chevron-left" size="sm" label={tr('Wróć')} testId="agent-panel-back" onClick={() => void back()} />
        <h3 className="agent-panel__title">{tr('Instrukcje')}</h3>
      </div>
      {notice && <div className="agent-panel__notice">{notice}</div>}
      <LazyTextCodeEditor value={typed?.text ?? form.instructions} language="markdown" autoFocus ariaLabel={tr('Instrukcje')} onChange={(text) => typeInto(agentRef, 'instructions', text)} />
      <div className="agent-panel__foot"><Button variant="primary" loading={isSaving} keepsFocus disabled={!typed} testId="agent-panel-save" onClick={() => void save()}>{tr('Zapisz')}</Button></div>
    </div>
  );
}

/** What only few people look for, closed. */
function Advanced({ children }: { children: ReactNode }) {
  const { tr } = useI18n();
  const id = useId();
  const [isOpen, setOpen] = useState(false);
  return (
    <div className="agent-panel__advanced">
      <Button variant="ghost" size="sm" className="agent-panel__toggle" aria-expanded={isOpen} aria-controls={isOpen ? id : undefined} testId="agent-panel-advanced" onClick={() => setOpen(!isOpen)}>
        <Icon name="chevron-right" size={12} className={cx(isOpen && 'is-open')} />{tr('Zaawansowane')}
      </Button>
      {isOpen && <div id={id} className="agent-panel__more">{children}</div>}
    </div>
  );
}

/** An agent whose file is broken: what is wrong, and the few things that can be done with it. */
function BrokenAgent({ entry, projectId }: { entry: AgentEntry; projectId: string }) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const { agentRef, path } = entry;
  return (
    <div className="agent-panel__broken">
      <BrokenFile entry={entry} />
      <div className="agent-panel__buttons">
        {isReadable(entry) && <Button size="sm" onClick={() => openAgentEditor({ duplicateOf: agentRef, projectId })}>{tr('Duplikuj')}</Button>}
        {path && <Button size="sm" onClick={() => window.mc.revealPath(path)}>{tr('Pokaż w menedżerze plików')}</Button>}
        {entry.hash !== '' && <Button variant="ghost" size="sm" onClick={() => void removeAgent(agentRef, confirm)}>{tr('Usuń')}</Button>}
      </div>
    </div>
  );
}

/** `wanted`: the level of the chat; `null` while the file it comes from was not read yet. */
function AgentPanel({ thread, draft, wanted, isStarting = false }: Chat & { wanted: PermissionLevel | null; isStarting?: boolean }) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const { agentRef, projectId } = thread ?? draft;
  const agent = useAgent(agentRef, thread?.provider ?? draft?.provider);
  const provider = thread?.provider ?? draft?.provider ?? agent.provider;
  const file = useAgentFile(agent.builtin ? null : agentRef);
  const { entry, failure } = file;
  const form = entry?.editable ? formFromEntry(entry, agentDefaults()) : null;
  const isOfProject = agentRef.startsWith('project:');
  /** What is chosen here is written into the file. */
  const saved = form && !isOfProject ? form : null;

  async function chooseModel(choice: ModelChoice, next: ProviderId): Promise<void> {
    // A chat that was moved to another provider says nothing about the agent, until the user picks one more provider here.
    const isForFile = saved !== null && (next === saved.provider || next !== provider);
    if (!isForFile) return thread ? chooseThreadModel(thread, choice) : chooseDraftModel(draft, agent, choice, next);
    // The chat may have full access already while the file does not: the question about the chat would not come.
    const isFull = (id: ProviderId, level: PermissionLevel): boolean => levelOn(agentTransportOf(id), level) === 'full';
    const isRaised = isFull(next, saved.permission) && !isFull(saved.provider, saved.permission);
    if (isRaised && isFull(provider, permission.level) && !await confirmFullAccess(confirm)) return;
    if (!await (thread ? setThreadModel(thread, choice) : setDraftModel(draft, agent, choice, next))) return;
    if (await changeAgent(agentRef, (now) => withModel(withProvider(now, next), choice.model ?? '', choice.effort ?? ''))) forgetChoice(agentRef);
  }

  function choosePermission(level: PermissionLevel): void {
    if (level !== permission.level) {
      if (thread) void setThreadPermission(thread, level);
      else changeDraft(draft, { permission: level });
    }
    if (saved) void changeAgent(agentRef, (now) => ({ ...now, permission: level }));
  }

  const permission = usePermission(provider, wanted ?? 'ask', choosePermission, {
    levels: isOfProject ? permissionOptions('project', agentDefaults().permission) : undefined, saved: saved?.permission,
  });

  const isBroken = entry !== null && !entry.editable;
  let notice: ReactNode = null;
  if (failure?.code === 'conflict') {
    notice = <Problem testId="agent-panel-conflict" action={{ label: tr('Wczytaj ponownie'), onClick: () => void reloadAgentFile(agentRef), testId: 'agent-panel-reload' }}>{tr('Plik zmienił się poza unimux.')}</Problem>;
  } else if (failure) {
    notice = <Problem testId="agent-panel-error" raw={failure.problems?.map(problemText).join('\n')}>{tr(ERRORS[failure.code])}</Problem>;
  } else if (file.missing && file.missing !== 'notFound') {
    notice = <Problem testId="agent-panel-error" action={{ label: tr('Spróbuj ponownie'), onClick: () => void readAgentFile(agentRef) }}>{tr(ERRORS[file.missing])}</Problem>;
  }

  // The row that opened the instructions has the focus again once they are closed.
  const rows = useRef<HTMLDivElement>(null);
  // What was written there and not saved is what the user comes back to.
  const [isOpened, setWriting] = useState(file.typed.instructions !== undefined);
  const isWriting = form !== null && isOpened;
  const wasWriting = useRef(isWriting);
  useEffect(() => {
    if (wasWriting.current && !isWriting) rows.current?.querySelector<HTMLElement>('[data-testid="agent-panel-instructions"]')?.focus();
    wasWriting.current = isWriting;
  }, [isWriting]);
  if (form && isWriting) return <Instructions agentRef={agentRef} file={file} form={form} notice={notice} onClose={() => setWriting(false)} />;

  // The fields come at once with what they hold.
  if (!agent.builtin && !agent.gone && !entry && !file.missing) return <div className="agent-panel" data-testid="agent-panel" aria-busy="true" />;

  const isGone = agent.gone || file.missing === 'notFound';
  const state = isGone && !agent.builtin ? tr('Nie ma już tego agenta') : isOfProject ? tr('Z projektu') : null;
  const duplicate = () => openAgentEditor({ duplicateOf: agentRef, projectId });
  const model = { form: 'field' as const, testId: 'agent-panel-model', onChange: (choice: ModelChoice, next: ProviderId) => void chooseModel(choice, next) };
  return (
    <div className="agent-panel" data-testid="agent-panel">
      {/* A broken file says itself what is wrong. */}
      {!isBroken && notice}
      <div className="agent-panel__who">
        {form && (
          <IconButton
            className="agent-panel__menu"
            icon="more-horizontal"
            size="sm"
            label={tr('Więcej')}
            aria-haspopup="menu"
            testId="agent-panel-menu"
            onClick={(e) => openMenuAt(e.currentTarget, agentMenu({ scope: form.scope, broken: false }, {
              startInCell: hasCliMode(form.provider) ? () => void startAgentInCell(agentRef, projectId) : undefined,
              duplicate,
              copyTo: (to) => void copyAgent(agentRef, to, projectId, confirm),
              remove: () => void removeAgent(agentRef, confirm),
            }))}
          />
        )}
        <Face agent={agent} form={form} entry={entry} />
        {!form && <h3 className="agent-panel__name">{agent.name}</h3>}
        {state && <span className="agent-panel__state">{state}</span>}
      </div>
      {form && (
        <>
          <NameField agentRef={agentRef} file={file} form={form} />
          <PurposeField agentRef={agentRef} file={file} form={form} />
        </>
      )}
      {isBroken && <BrokenAgent entry={entry} projectId={projectId} />}
      <div ref={rows} className="agent-panel__rows">
        {thread ? <ThreadModel thread={thread} {...model} /> : <DraftModel draft={draft} {...model} />}
        {wanted && <Row label={tr('Uprawnienia')} value={tr(PERMISSION_LABELS[permission.level])} testId="agent-panel-permission" popup="menu" disabled={isStarting} onClick={(row) => openMenuAt(row, permission.items)} />}
        {form && entry && <SkillsRow agentRef={agentRef} form={form} entry={entry} projectId={projectId} />}
        {form && <Row label={tr('Instrukcje')} value={firstLine(form.instructions)} testId="agent-panel-instructions" onClick={() => setWriting(true)} />}
      </div>
      {agent.builtin && !isGone && <Button className="agent-panel__own" testId="agent-panel-own" onClick={duplicate}>{tr('Zrób własnego na tej podstawie')}</Button>}
      {thread && (hasUsage(thread) || thread.worktree) && (
        <section className="agent-panel__chat" aria-label={tr('Ten czat')}>
          <h3 className="agent-panel__title">{tr('Ten czat')}</h3>
          <Facts items={[
            { label: tr('Zużycie'), value: hasUsage(thread) && <ThreadCost thread={thread} /> },
            // Only an agent with a worktree of its own works somewhere else than in the project folder.
            { label: tr('Gałąź'), value: thread.worktree?.branch },
            { label: tr('Folder'), value: thread.worktree?.path },
          ]} />
        </section>
      )}
      {(form || thread) && (
        <Advanced>
          {form && <Button variant="ghost" size="sm" icon="edit" testId="agent-panel-editor" onClick={() => openAgentEditor({ agentRef, projectId })}>{tr('Otwórz edytor agenta')}</Button>}
          {thread && <Button variant="ghost" size="sm" icon="copy" testId="chat-diagnostics" onClick={() => void copyDiagnostics(thread.id)}>{tr('Kopiuj diagnostykę')}</Button>}
          {thread && <Button variant="ghost" size="sm" icon="trash" testId="chat-delete-media" onClick={() => void deleteMedia(thread.id)}>{tr('Usuń obrazy i pliki tego czatu')}</Button>}
        </Advanced>
      )}
    </div>
  );
}

function DraftPanel({ draft }: { draft: DraftThread }) {
  const wanted = useDraftPermission(draft);
  // The thread that is being made has its level already.
  const { starting } = useComposerContent(draftKey(draft));
  return <AgentPanel thread={null} draft={draft} wanted={wanted} isStarting={starting} />;
}

/** One of the two is there while the tab shows. */
export function AgentSettingsPanel({ thread, draft }: { thread: ChatThread | null; draft: DraftThread | null }) {
  // Another agent starts with all of it closed, and what was typed about the last one goes into its file.
  if (thread) return <AgentPanel key={thread.agentRef} thread={thread} draft={null} wanted={thread.permission} />;
  return draft && <DraftPanel key={draft.agentRef} draft={draft} />;
}
