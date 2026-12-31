/**
 * The settings of the agent in front and, under them, what is known of that chat. Each choice saves by itself. An agent of the user
 * has a file, and what is chosen here goes into it; the model and the permissions count for the open chat too, but one that has
 * begun keeps its provider. A built-in agent, and one from the files of a project, get them for the chat alone, as in its head. What
 * is no part of what an agent is (its voice, its notifications, a limit) is a setting of the user.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import type { AgentEntry } from '../../../../shared/catalog';
import type { ChatThread, ModelChoice, PermissionLevel } from '../../../../shared/chat';
import { providerDisplayName, type ProviderId } from '../../../../shared/providers';
import { PROVIDER_REGISTRY } from '../../../../shared/providers.gen';
import { speakerWords } from '../../../../shared/voice';
import { AgentAvatar, useAgentJob } from '../../agent/AgentAvatar';
import { faceColor, faceOf, jobOf, startersOf } from '../../agent/agentFace';
import { useAgent, useDraftChoice, useDraftPermission, type DraftThread } from '../../agent/agentUi';
import { changeDraft, chooseDraftModel, chooseThreadModel, confirmFullAccess, mayGoTo, setDraftModel, setThreadModel, setThreadPermission } from '../../agent/chatChoices';
import { DraftModel, ThreadModel, usePermission } from '../../agent/ChatHeader';
import { draftKey, useComposerContent } from '../../agent/composerContent';
import { agentTransportOf } from '../../agent/composerLogic';
import { levelOn, PERMISSION_LABELS } from '../../agent/headerLogic';
import type { TextCodeEditorApi } from '../../components/TextCodeEditor';
import { openAgentFiles } from '../../agentFiles/filesUi';
import { useFeature } from '../../features';
import { useI18n } from '../../i18n';
import { forgetChoice } from '../../models/choice';
import { useModelWords } from '../../models/ModelPicker';
import { askToDrop } from '../../shell/askToDrop';
import { useProviderLimits } from '../../shell/extraLimits';
import { toast, useStore } from '../../store';
import { Button } from '../../ui/Button';
import { useConfirm } from '../../ui/ConfirmDialog';
import { openMenuAt } from '../../ui/ContextMenu';
import { Icon } from '../../ui/Icon';
import { Item, ItemButton } from '../../ui/Item';
import { Problem } from '../../ui/Problem';
import { RowCard } from '../../ui/RowCard';
import { agentMenu, copyAgent } from '../agentActions';
import { hasCliMode, startAgentInCell } from '../agentCells';
import { openAgentEditor } from '../agentEditorHost';
import { agentDefaults, changeAgent, conflictOf, dropTyped, readAgentFile, useAgentFile, type TypedField } from '../agentFile';
import { BrokenFile } from '../AgentFileProblem';
import { formFromEntry, hexColor, isReadable, nameOf, permissionOptions, withModel, withProvider } from '../agentForm';
import { removeAgent } from '../agentRemoval';
import { ERRORS, problemText } from '../problemText';
import { useAgentPrefs } from './agentPrefs';
import { groupChoices } from '../../usage/groupMenu';
import { ChatFacts, hasFacts } from './ChatFacts';
import { BellRow, ResultsSwitch, OpenRow, UsageRow } from './DailyRows';
import { FirstTasksPage } from './FirstTasksPage';
import { InstructionsPage, InstructionsText } from './InstructionsPage';
import { GroupPage } from './GroupPage';
import { LimitPage } from './LimitPage';
import { MorePage } from './MorePage';
import { NamePage } from './NamePage';
import { usePages } from './pages';
import { PanelHead } from './PanelHead';
import { RoutinesPage, useAgentRoutines } from './RoutinesPage';
import { rowsOf, type RowId } from './rows';
import { SkillsPage } from './SkillsPage';
import { VoicePage } from './VoicePage';

type Page = 'look' | 'instructions' | 'skills' | 'starters' | 'routines' | 'voice' | 'accounts' | 'limit' | 'advanced';
const OF_FILE: readonly Page[] = ['look', 'instructions', 'skills', 'starters'];

/** The chat in front: one that has begun, or one that waits for its first message. */
export type Chat = { thread: ChatThread; draft: null } | { thread: null; draft: DraftThread };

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

/** Whether the end of a usage limit is known for its chats: from the account, or because one of them told it. */
function useHasLimit(provider: ProviderId): boolean {
  const told = useProviderLimits()[provider];
  return PROVIDER_REGISTRY.some((p) => p.id === provider && p.limitsKind !== 'none') || (told?.length ?? 0) > 0;
}

/** One for a chat before and after its first message: what is open and being written stays. */
export function AgentPanel({ thread, draft }: Chat) {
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
  const anyJob = useAgentJob(agent);
  const prefs = useAgentPrefs(agentRef);
  const { routines } = useAgentRoutines(agentRef);
  const voice = prefs.speaker && speakerWords(prefs.speaker);
  const accountGroups = groupChoices(settings, provider);
  const has = { accounts: accountGroups.length > 0, limit: useHasLimit(provider), voice: useFeature('voice'), usage: useFeature('usageLedger') };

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
  const editor = useRef<TextCodeEditorApi | null>(null);

  /** Puts the field that somebody else changed to what the file says. */
  async function reload(field: TypedField): Promise<void> {
    if (field === 'instructions' && !await askToDrop()) return;
    dropTyped(agentRef, field);
    await readAgentFile(agentRef);
    // The button is gone with the notice.
    if (field === 'instructions') editor.current?.focus();
    else [`agent-panel-${field}`, 'agent-panel-look'].map((id) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)).find(Boolean)?.focus();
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
  const pages = usePages<Page>(typed === undefined ? null : 'instructions');
  const { open, back } = pages;
  // The file may be gone or broken for a moment: what was written stays on the screen.
  const isGoneFromUnder = pages.page !== null && OF_FILE.includes(pages.page) && form === null && !(pages.page === 'instructions' && typed !== undefined);
  const page = isGoneFromUnder ? null : pages.page;
  useEffect(() => { if (isGoneFromUnder) pages.drop(); }, [isGoneFromUnder]); // eslint-disable-line react-hooks/exhaustive-deps

  const edit = () => openAgentEditor({ agentRef, projectId });
  if (page === 'instructions') {
    if (isOfProject && form) return <InstructionsText text={form.instructions} onBack={back} />;
    return (
      <InstructionsPage
        agentRef={agentRef}
        written={form?.instructions ?? ''}
        typed={typed}
        canSave={form !== null && conflict !== 'instructions'}
        takesFocus={pages.isOpened}
        notice={isMissing ? <Problem testId="agent-panel-error">{tr('Nie ma już tego agenta')}</Problem> : isBroken ? <BrokenFile entry={entry} /> : notice}
        onApi={(api) => { editor.current = api; }}
        onBack={back}
      />
    );
  }
  if (form && entry) {
    const ofFile = { agentRef, file, form, entry, notice, onBack: back };
    if (page === 'look') return <NamePage {...ofFile} />;
    if (page === 'skills') return <SkillsPage {...ofFile} projectId={projectId} isReadOnly={isOfProject} />;
    if (page === 'starters') return <FirstTasksPage {...ofFile} isReadOnly={isOfProject} />;
  }
  if (page === 'routines') return <RoutinesPage agentRef={agentRef} onBack={back} />;
  if (page === 'voice') return <VoicePage agentRef={agentRef} onBack={back} />;
  if (page === 'accounts') return <GroupPage agentRef={agentRef} provider={provider} onBack={back} />;
  if (page === 'limit') return <LimitPage agentRef={agentRef} onBack={back} />;
  if (page === 'advanced') return <MorePage thread={thread} onEditor={form ? edit : undefined} onBack={back} />;

  // The rows come at once with what they say.
  if (!agent.builtin && !agent.gone && !entry && !file.missing) return <div className="agent-panel" data-testid="agent-panel" aria-busy="true" />;

  const isGone = agent.gone || isMissing;
  const kind = agent.builtin ? 'builtin' : !form ? 'plain' : isOfProject ? 'project' : 'own';
  const duplicate = () => openAgentEditor({ duplicateOf: agentRef, projectId });
  const model = { form: 'row' as const, testId: 'agent-panel-model', onChange: (choice: ModelChoice, next: ProviderId) => void chooseModel(choice, next) };

  /** Those of a project are only read, so with nothing in them there is nothing to open. */
  const listRow = (to: 'skills' | 'starters', name: 'skills' | 'checklist', title: string, count: number) => (
    kind === 'project' && count === 0
      ? <Item key={to} density="row" media={<Icon name={name} size={16} />} title={title} value={0} testId={`agent-panel-${to}`} />
      : <OpenRow key={to} name={name} title={title} value={count} testId={`agent-panel-${to}`} onOpen={(row) => open(to, row)} />
  );
  function row(id: RowId): ReactNode {
    switch (id) {
      case 'model': return thread ? <ThreadModel key={id} thread={thread} offers={saved ? (to) => mayGoTo(agent, to) : undefined} {...model} /> : <DraftModel key={id} draft={draft!} {...model} />;
      case 'permission': return wanted && (
        <ItemButton key={id} density="row" iconRight="chevron-down" aria-haspopup="menu" disabled={isStarting} media={<Icon name="shield" size={16} />} title={tr('Uprawnienia')} value={tr(PERMISSION_LABELS[permission.level])} testId="agent-panel-permission" onClick={(e) => openMenuAt(e.currentTarget, permission.items)} />
      );
      case 'accounts': return <OpenRow key={id} name="users" title={tr('Grupa kont')} value={accountGroups.find((group) => group.id === prefs.accountGroup)?.name ?? tr('Domyślna')} testId="agent-panel-accounts" onOpen={(el) => open('accounts', el)} />;
      case 'limit': return <OpenRow key={id} name="refresh" title={tr('Przy limicie')} value={tr(prefs.onLimit === 'resume' ? 'Wznowi sam' : 'Zapyta')} testId="agent-panel-limit" onOpen={(el) => open('limit', el)} />;
      case 'look': return <OpenRow key={id} name="edit" title={tr('Nazwa i wygląd')} testId="agent-panel-look" onOpen={(el) => open('look', el)} />;
      case 'instructions': return <OpenRow key={id} name="note" title={tr('Instrukcje')} testId="agent-panel-instructions" onOpen={(el) => open('instructions', el)} />;
      case 'skills': return listRow('skills', 'skills', tr('Umiejętności'), form!.skills.length);
      case 'starters': return listRow('starters', 'checklist', tr('Pierwsze zadania'), startersOf(form!.starters.split('\n')).length);
      case 'routines': return <OpenRow key={id} name="workflows" title={tr('Automatyzacje')} value={routines?.filter(({ enabled }) => enabled).length} testId="agent-panel-routines" onOpen={(el) => open('routines', el)} />;
      case 'files': return <OpenRow key={id} name="file" title={tr('Pliki')} testId="agent-panel-files" onOpen={() => openAgentFiles(agentRef)} />;
      case 'voice': return <OpenRow key={id} name="volume" title={tr('Głos')} value={voice ? tr(voice.key, voice.params) : tr('Domyślny')} testId="agent-panel-voice" onOpen={(el) => open('voice', el)} />;
      case 'bell': return <BellRow key={id} of={agentRef} />;
      case 'results': return <ResultsSwitch key={id} agentRef={agentRef} />;
      case 'usage': return <UsageRow key={id} agentRef={agentRef} />;
      case 'facts': return <ChatFacts key={id} thread={thread!} />;
      case 'more': return <OpenRow key={id} name="more-horizontal" title={tr('Więcej')} testId="agent-panel-advanced" onOpen={(el) => open('advanced', el)} />;
      default: return null;
    }
  }

  // By the file, which knows a change before the list of agents does.
  const looks = form && entry ? { provider: form.provider, builtin: false, face: faceOf(form.icon, form.name, form.description), color: faceColor(hexColor(form.color), entry.def.color, form.name) } : agent;
  const avatar = <AgentAvatar agent={looks} size="start" />;
  return (
    <div ref={pages.panel} className="agent-panel ui-scroll-edges ui-scroll-edges--top" data-testid="agent-panel">
      {/* A broken file says itself what is wrong. */}
      {!isBroken && notice && <div className="agent-panel__notice">{notice}</div>}
      <PanelHead
        face={kind === 'own' ? (
          <Button variant="link" className="agent-panel__face" aria-label={tr('Zmień wygląd')} title={tr('Zmień wygląd')} testId="agent-panel-face" onClick={(e) => open('look', e.currentTarget)}>
            {avatar}
            <span className="agent-panel__pencil"><Icon name="edit" size={12} /></span>
          </Button>
        ) : avatar}
        name={form ? nameOf(form) : agent.name}
        line={form ? jobOf(form.title, form.description) : agent.builtin ? anyJob : undefined}
        state={isGone && !agent.builtin ? tr('Nie ma już tego agenta') : isOfProject ? tr('Z projektu') : null}
        menu={form ? () => agentMenu({ scope: form.scope, broken: false }, {
          startInCell: hasCliMode(form.provider) ? () => void startAgentInCell(agentRef, projectId) : undefined,
          duplicate,
          copyTo: (to) => void copyAgent(agentRef, to, projectId, confirm),
          remove: () => void removeAgent(agentRef, confirm),
        }) : undefined}
      />
      {isBroken && <BrokenAgent entry={entry} projectId={projectId} />}
      {rowsOf(kind, thread, has, hasFacts(thread)).map(({ label, rows }) => (
        <RowCard key={rows[0]} as="h4" label={label && tr(label)}>{rows.map(row)}</RowCard>
      ))}
      {saved && saved.provider !== provider && <NewChats agentRef={agentRef} projectId={projectId} provider={provider} />}
      {agent.builtin && !isGone && <Button testId="agent-panel-own" onClick={duplicate}>{tr('Zrób własnego na tej podstawie')}</Button>}
    </div>
  );
}
