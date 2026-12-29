/**
 * The tab `Agent` of the right panel: the agent of the chat in front and, under it, what is known of that chat. Each row saves by
 * itself. An agent of the user has a file, and what is chosen here goes into it; the model and the permissions count for the open
 * chat too, but one that has begun keeps its provider. A built-in agent, and one from the files of a project, get them for the
 * chat alone, as in its head.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import type { AgentEntry } from '../../../shared/catalog';
import type { ChatThread, ModelChoice, PermissionLevel } from '../../../shared/chat';
import { providerDisplayName, type ProviderId } from '../../../shared/providers';
import type { SkillEntry } from '../../../shared/skills';
import { AgentAvatar } from '../agent/AgentAvatar';
import { BUILTIN, type AgentSummary } from '../agent/agentDirectory';
import { faceColor, faceOf, MAX_DISPLAY_NAME, MAX_TITLE } from '../agent/agentFace';
import { useAgent, useDraftChoice, useDraftPermission, type DraftThread } from '../agent/agentUi';
import { DraftModel, ThreadModel, usePermission } from '../agent/ChatHeader';
import { changeDraft, chooseDraftModel, chooseThreadModel, confirmFullAccess, mayGoTo, setDraftModel, setThreadModel, setThreadPermission } from '../agent/chatChoices';
import { draftKey, useComposerContent } from '../agent/composerContent';
import { agentTransportOf } from '../agent/composerLogic';
import { copyDiagnostics } from '../agent/diagnostics';
import { levelOn, PERMISSION_LABELS } from '../agent/headerLogic';
import { deleteMedia } from '../agent/mediaSpace';
import { hasUsage, ThreadCost } from '../agent/ThreadCost';
import { LazyTextCodeEditor } from '../components/LazyTextCodeEditor';
import type { TextCodeEditorApi } from '../components/TextCodeEditor';
import { useI18n } from '../i18n';
import { forgetChoice } from '../models/choice';
import { useModelWords } from '../models/ModelPicker';
import { askToDrop } from '../shell/askToDrop';
import { matchesShortcut } from '../shortcuts';
import { toast, useStore } from '../store';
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
  agentDefaults, changeAgent, conflictOf, dropTyped, readAgentFile, saveTyped, typeInto, useAgentFile, type AgentFile, type TypedField,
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
  ref?: Ref<HTMLButtonElement>;
}

/** A line with its value on the right, as the field of the model beside it. */
function Row({ label, value, testId, popup, isOpen, controls, disabled, onClick, ref }: RowProps) {
  return (
    <Button ref={ref} field className="model-field agent-row" iconRight={popup || isOpen !== undefined ? 'chevron-down' : 'chevron-right'} aria-haspopup={popup} aria-expanded={isOpen} aria-controls={controls} disabled={disabled} testId={testId} onClick={(e) => onClick(e.currentTarget)}>
      <span className="model-field__label agent-row__label">{label}</span>
      {value && <span className="agent-row__value">{value}</span>}
    </Button>
  );
}

/** What opens under its button is on the screen then, also at the end of a low panel. */
function useInView(isOpen: boolean): Ref<HTMLDivElement> {
  const part = useRef<HTMLDivElement>(null);
  useEffect(() => { if (isOpen) part.current?.scrollIntoView({ block: 'nearest' }); }, [isOpen]);
  return part;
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
      <Input value={file.typed.name?.text ?? nameOf(form)} maxLength={MAX_DISPLAY_NAME} onChange={(text) => typeInto(agentRef, 'name', text)} testId="agent-panel-name" data-first-focus {...useTypedField(agentRef, 'name')} />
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
  if (!form) return <div className="agent-panel__face"><AgentAvatar agent={agent} size="start" /></div>;
  const face = faceOf(form.icon, form.name, form.description);
  const color = faceColor(hexColor(form.color), entry?.def.color, form.name);
  const save = (part: Partial<AgentForm>) => void changeAgent(agent.agentRef, (now) => ({ ...now, ...part }));
  return (
    <>
      <Button variant="ghost" className="agent-panel__face agent-panel__face--own" aria-label={tr('Zmień wygląd')} title={tr('Zmień wygląd')} aria-expanded={isOpen} aria-controls={isOpen ? id : undefined} testId="agent-panel-face" onClick={() => setOpen(!isOpen)}>
        <AgentAvatar agent={{ provider: form.provider, face, color, builtin: false }} size="start" />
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
  const [isFailed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  const row = useRef<HTMLButtonElement>(null);
  const part = useInView(isOpen);
  useEffect(() => {
    if (!isOpen) return;
    let last = 0;
    const read = () => {
      const mine = ++last;
      window.mc.skills.list(projectId).then(
        (list) => { if (mine === last) { setSkills(list); setFailed(false); } },
        () => { if (mine === last) setFailed(true); },
      );
    };
    read();
    const off = window.mc.on('skills:changed', read);
    return () => { last = -1; off(); };
  }, [isOpen, projectId, tries]);
  const { options, notes, nameOf } = skillChoice(form, entry, skills ?? []);

  /** Only what the user did: the row may be older than the file while an earlier change is on its way. */
  function choose(names: readonly string[]): void {
    const added = names.filter((name) => !form.skills.includes(name));
    const removed = form.skills.filter((name) => !names.includes(name));
    void changeAgent(agentRef, (now) => ({ ...now, skills: [...now.skills.filter((name) => !removed.includes(name) && !added.includes(name)), ...added] }));
  }

  function retry(): void {
    setFailed(false);
    setTries(tries + 1);
    row.current?.focus();
  }

  return (
    <>
      <Row ref={row} label={tr('Umiejętności')} value={String(form.skills.length)} testId="agent-panel-skills" isOpen={isOpen} controls={isOpen ? id : undefined} onClick={() => setOpen(!isOpen)} />
      {isOpen && (
        <div ref={part} id={id} className="agent-panel__open" role="group" aria-label={tr('Umiejętności')}>
          <NameChoice names={form.skills} options={options} nameOf={nameOf} ariaLabel={tr('Umiejętności')} testId="agent-panel-skill" onChange={choose} onEmptied={() => row.current?.focus()} />
          {isFailed && <Problem testId="agent-panel-skills-error" action={{ label: tr('Spróbuj ponownie'), onClick: retry }}>{tr('Nie udało się odczytać ani zapisać plików umiejętności.')}</Problem>}
          {skills && options.length === 0 && form.skills.length === 0 && <p className="agent-panel__note">{tr('Nie ma jeszcze umiejętności')}</p>}
          {/* Until the list was read, none of them would seem to be here. */}
          {skills && notes.map((note) => <p key={note} className="agent-panel__note">{note}</p>)}
        </div>
      )}
    </>
  );
}

const firstLine = (text: string): string => text.split('\n').map((line) => line.replace(/^[#>*\-\s]+/, '').trim()).find(Boolean) ?? '';

interface InstructionsProps {
  agentRef: string;
  /** What the file says. */
  written: string;
  typed: string | undefined;
  /** Not while the file cannot take them. */
  canSave: boolean;
  /** The user opened them now, so the cursor goes there. */
  takesFocus: boolean;
  notice: ReactNode;
  onApi: (editor: TextCodeEditorApi | null) => void;
  onClose: () => void;
}

/** The instructions over the whole panel; they are saved by their button. */
function Instructions({ agentRef, written, typed, canSave, takesFocus, notice, onApi, onClose }: InstructionsProps) {
  const { tr } = useI18n();
  const [isSaving, setSaving] = useState(false);
  const isTyped = typed !== undefined;

  async function save(): Promise<void> {
    if (isSaving || !isTyped || !canSave) return;
    setSaving(true);
    const isSaved = await saveTyped(agentRef, 'instructions');
    setSaving(false);
    if (isSaved) onClose();
  }

  async function back(): Promise<void> {
    if (isTyped && !await askToDrop()) return;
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
      <LazyTextCodeEditor value={typed ?? written} language="markdown" autoFocus={takesFocus} ariaLabel={tr('Instrukcje')} onApi={onApi} onChange={(text) => typeInto(agentRef, 'instructions', text)} />
      <div className="agent-panel__foot" data-keeps-clear=""><Button variant="primary" loading={isSaving} keepsFocus disabled={!isTyped || !canSave} testId="agent-panel-save" onClick={() => void save()}>{tr('Zapisz')}</Button></div>
    </div>
  );
}

/** What only few people look for, closed. */
function Advanced({ children }: { children: ReactNode }) {
  const { tr } = useI18n();
  const id = useId();
  const [isOpen, setOpen] = useState(false);
  const part = useInView(isOpen);
  return (
    <div className="agent-panel__advanced">
      <Button variant="ghost" size="sm" className="agent-panel__toggle" aria-expanded={isOpen} aria-controls={isOpen ? id : undefined} testId="agent-panel-advanced" onClick={() => setOpen(!isOpen)}>
        <Icon name="chevron-right" size={12} className={cx(isOpen && 'is-open')} />{tr('Zaawansowane')}
      </Button>
      {isOpen && <div ref={part} id={id} className="agent-panel__more">{children}</div>}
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

/** What the next chats with an agent start with, while this one runs on another provider. */
function NewChats({ agentRef, projectId, provider }: { agentRef: string; projectId: string; provider: ProviderId }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const agent = useAgent(agentRef);
  const { name, effort } = useModelWords(agent.provider, useDraftChoice({ agentRef, projectId, model: null, permission: null }), null, { isNew: agent.provider !== provider, projectId });
  if (agent.provider === provider) return null;
  const model = [providerDisplayName(agent.provider, settings), name, effort].filter(Boolean).join(', ');
  return <p className="agent-panel__note" data-testid="agent-panel-new-chats">{tr('Nowe czaty z tym agentem: {model}', { model })}</p>;
}

/** One for a chat before and after its first message: what is open and being written stays. */
function AgentPanel({ thread, draft }: Chat) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const settings = useStore((st) => st.s.settings);
  const draftLevel = useDraftPermission(draft);
  /** `null` while the file it comes from was not read yet. */
  const wanted = thread ? thread.permission : draftLevel;
  // The thread that is being made has its level already.
  const { starting } = useComposerContent(draft ? draftKey(draft) : '');
  const isStarting = draft !== null && starting === true;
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
    if (!saved) return thread ? chooseThreadModel(thread, choice) : chooseDraftModel(draft, agent, choice, next);
    // An empty chat asks by itself, but not when it has full access already. One that has begun does not move at all.
    const isFull = (id: ProviderId, level: PermissionLevel): boolean => levelOn(agentTransportOf(id), level) === 'full';
    const isRaised = isFull(next, saved.permission) && !isFull(saved.provider, saved.permission);
    if (isRaised && (thread || isFull(provider, permission.level)) && !await confirmFullAccess(confirm, true)) return;
    const isStaying = thread !== null && next !== provider;
    if (!isStaying && !await (thread ? setThreadModel(thread, choice) : setDraftModel(draft, agent, choice, next, true))) return;
    if (!await changeAgent(agentRef, (now) => withModel(withProvider(now, next), choice.model ?? '', choice.effort ?? ''))) return;
    forgetChoice(agentRef);
    if (isStaying) toast(tr('Nowe czaty z tym agentem zaczną z {next}. Ten czat zostaje przy {provider}.', { next: providerDisplayName(next, settings), provider: providerDisplayName(provider, settings) }));
  }

  async function choosePermission(level: PermissionLevel): Promise<void> {
    if (level !== permission.level) {
      if (!thread) changeDraft(draft, { permission: level });
      else if (!await setThreadPermission(thread, level)) return;
    }
    if (saved) await changeAgent(agentRef, (now) => ({ ...now, permission: level }));
  }

  const permission = usePermission(provider, wanted ?? 'ask', (level) => void choosePermission(level), {
    levels: isOfProject ? permissionOptions('project', agentDefaults().permission) : undefined, saved: saved?.permission,
  });

  const isBroken = entry !== null && !entry.editable;
  const isMissing = file.missing === 'notFound';
  const conflict = conflictOf(file);
  const panel = useRef<HTMLDivElement>(null);
  const editor = useRef<TextCodeEditorApi | null>(null);

  /** Puts the field that somebody else changed to what the file says. */
  async function reload(field: TypedField): Promise<void> {
    if (field === 'instructions' && !await askToDrop()) return;
    dropTyped(agentRef, field);
    await readAgentFile(agentRef);
    // The button is gone with the notice.
    if (field === 'instructions') editor.current?.focus();
    else panel.current?.querySelector<HTMLElement>(`[data-testid="agent-panel-${field}"]`)?.focus();
  }

  let notice: ReactNode = null;
  if (conflict) {
    notice = (
      <Problem testId="agent-panel-conflict" action={{ label: tr('Wczytaj ponownie'), onClick: () => void reload(conflict), testId: 'agent-panel-reload' }}>
        {tr('Plik zmienił się poza unimux.')} {tr('Twoje zmiany nie są zapisane. Wczytanie pliku je odrzuci.')}
      </Problem>
    );
  } else if (failure) {
    notice = <Problem testId="agent-panel-error" raw={failure.problems?.map(problemText).join('\n')}>{tr(ERRORS[failure.code])}</Problem>;
  } else if (file.missing && !isMissing) {
    notice = <Problem testId="agent-panel-error" action={{ label: tr('Spróbuj ponownie'), onClick: () => void readAgentFile(agentRef) }}>{tr(ERRORS[file.missing])}</Problem>;
  }

  // What was written there and not saved is what the user comes back to; the focus stays where it is then.
  const typed = file.typed.instructions?.text;
  const [opened, setOpened] = useState<'byRow' | 'again' | null>(typed === undefined ? null : 'again');
  // The file may be gone or broken for a moment: what was written stays on the screen.
  const isWriting = opened !== null && (form !== null || typed !== undefined);
  const wasWriting = useRef(isWriting);
  useEffect(() => {
    // The row that opened the instructions has the focus again once they are closed.
    if (wasWriting.current && !isWriting) panel.current?.querySelector<HTMLElement>('[data-testid="agent-panel-instructions"]')?.focus();
    if (!isWriting) setOpened(null);
    wasWriting.current = isWriting;
  }, [isWriting]);
  if (isWriting) {
    return (
      <Instructions
        agentRef={agentRef}
        written={form?.instructions ?? ''}
        typed={typed}
        canSave={form !== null && conflict !== 'instructions'}
        takesFocus={opened === 'byRow'}
        notice={isMissing ? <Problem testId="agent-panel-error">{tr('Nie ma już tego agenta')}</Problem> : isBroken ? <BrokenFile entry={entry} /> : notice}
        onApi={(api) => { editor.current = api; }}
        onClose={() => setOpened(null)}
      />
    );
  }

  // The fields come at once with what they hold.
  if (!agent.builtin && !agent.gone && !entry && !file.missing) return <div className="agent-panel" data-testid="agent-panel" aria-busy="true" />;

  const isGone = agent.gone || isMissing;
  const state = isGone && !agent.builtin ? tr('Nie ma już tego agenta') : isOfProject ? tr('Z projektu') : null;
  const duplicate = () => openAgentEditor({ duplicateOf: agentRef, projectId });
  const model = { form: 'field' as const, testId: 'agent-panel-model', onChange: (choice: ModelChoice, next: ProviderId) => void chooseModel(choice, next) };
  return (
    <div ref={panel} className="agent-panel" data-testid="agent-panel">
      {/* A broken file says itself what is wrong. */}
      {!isBroken && notice && <div className="agent-panel__notice agent-panel__notice--over">{notice}</div>}
      <div className="agent-panel__who">
        <Face agent={agent} form={form} entry={entry} />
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
      <div className="agent-panel__rows">
        {thread ? <ThreadModel thread={thread} offers={saved ? (id) => mayGoTo(agent, id) : undefined} {...model} /> : <DraftModel draft={draft} {...model} />}
        {saved && saved.provider !== provider && <NewChats agentRef={agentRef} projectId={projectId} provider={provider} />}
        {wanted && <Row label={tr('Uprawnienia')} value={tr(PERMISSION_LABELS[permission.level])} testId="agent-panel-permission" popup="menu" disabled={isStarting} onClick={(row) => openMenuAt(row, permission.items)} />}
        {form && entry && <SkillsRow agentRef={agentRef} form={form} entry={entry} projectId={projectId} />}
        {form && <Row label={tr('Instrukcje')} value={firstLine(form.instructions)} testId="agent-panel-instructions" onClick={() => setOpened('byRow')} />}
      </div>
      {agent.builtin && !isGone && <Button className="agent-panel__own" testId="agent-panel-own" onClick={duplicate}>{tr('Zrób własnego na tej podstawie')}</Button>}
      {thread && (hasUsage(thread) || thread.worktree) && (
        <section className="agent-panel__chat" aria-label={tr('Ten czat')}>
          <h3 className="agent-panel__title">{tr('Ten czat')}</h3>
          <Facts items={[
            { label: tr('Zużycie'), value: hasUsage(thread) && <ThreadCost thread={thread} /> },
            // Only an agent with a worktree of its own works somewhere else than in the project folder.
            { label: tr('Gałąź'), value: thread.worktree?.branch },
            // Its end tells the copy: it wraps and is never cut.
            { label: tr('Folder'), value: thread.worktree && <>{thread.worktree.path}</> },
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

/** One of the two is there while the tab shows. */
export function AgentSettingsPanel({ thread, draft }: { thread: ChatThread | null; draft: DraftThread | null }) {
  const chat: Chat | null = thread ? { thread, draft: null } : draft && { thread: null, draft };
  if (!chat) return null;
  const { agentRef } = chat.thread ?? chat.draft;
  // Another agent starts with all of it closed, and what was typed about the last one goes into its file. The built-in ones have
  // nothing of the kind, and an empty chat goes from one to the other while its model is picked.
  return <AgentPanel key={agentRef.startsWith(BUILTIN) ? BUILTIN : agentRef} {...chat} />;
}
