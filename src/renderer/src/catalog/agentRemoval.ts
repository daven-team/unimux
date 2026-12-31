/** Removes an agent or a chat for good with all that is its own, as the backend counts it and carries it out
 *  (`src-tauri/crates/unimux-app/src/removal`). Taking one that is gone off the list only puts its chats into the archive. */
import { createElement } from 'react';
import type { RemovalLeft, RemovalTarget } from '../../../shared/agentRemoval';
import { shownName } from '../../../shared/agentNames';
import { namesList } from '../../../shared/agentWork';
import { agentModeSettingsOf, type ChatThread } from '../../../shared/chat';
import type { MessageKey } from '../../../shared/i18n';
import { providerDisplayName, type ProviderId } from '../../../shared/providers';
import type { Project } from '../../../shared/types';
import { agentStatus, BUILTIN, type AgentSummary } from '../agent/agentDirectory';
import { forgetInGroups } from '../agent/agentGroups';
import { archiveThreads, closeTab, leaveDraft, useAgentUi } from '../agent/agentUi';
import { readChannels } from '../agent/channelIndex';
import { failureOf, failureText, type ChatFailure } from '../agent/chatErrors';
import { contentOf, draftKey, isEmptyContent } from '../agent/composerContent';
import { forgetComposer } from '../agent/composerDrafts';
import { shownTitle } from '../agent/machineLine';
import { listThreads, whenThread } from '../agent/threadIndex';
import { tr } from '../i18n';
import { forgetChoice } from '../models/choice';
import { getS, toast } from '../store';
import type { ConfirmOptions } from '../ui/ConfirmDialog';
import { confirmForGood, request, say } from './agentActions';
import { forgetTyped } from './agentFile';
import { RemovalQuestion } from './RemovalQuestion';

type Confirm = (options: ConfirmOptions) => Promise<boolean>;

const underWay = new Set<string>();

/** Does one removal of an agent at a time: the question takes a moment to come, and a second one would wait behind it. */
async function once(agentRef: string, remove: () => Promise<boolean>): Promise<boolean> {
  if (underWay.has(agentRef)) return false;
  underWay.add(agentRef);
  try {
    return await remove();
  } finally {
    underWay.delete(agentRef);
  }
}

/** The chats with an agent in every project; archived ones do not count. */
async function openChats(agentRef: string): Promise<readonly ChatThread[]> {
  try {
    return await window.mc.chat.list({ agentRef });
  } catch {
    return listThreads({ agentRef });
  }
}

/** Whether messages wait in the queue of a chat. The index knows it only of one at rest, and not when a usage limit or the end
 *  of unimux cut its last turn off: it says that instead. */
async function hasQueue(thread: ChatThread): Promise<boolean> {
  if (thread.standstill === 'queue') return true;
  if (!thread.standstill && !['working', 'needsYou'].includes(agentStatus([thread]))) return false;
  try {
    const result = await window.mc.chat.read(thread.id);
    if (!result.ok) return true;
    const queues = result.page.events.flatMap(({ event }) => (event.type === 'queueChanged' ? [event.items] : []));
    return (queues.at(-1)?.length ?? 0) > 0;
  } catch {
    // Better to warn about nothing than to lose a message in silence.
    return true;
  }
}

/** What the user should know about chats before they go to the archive. */
async function chatNotes(threads: readonly ChatThread[]): Promise<string[]> {
  const queued = await Promise.all(threads.map(hasQueue));
  const { projects, activeProjectId } = getS();
  const elsewhere = projects.filter((p) => p.id !== activeProjectId && threads.some((t) => t.projectId === p.id)).map((p) => p.name);
  const working = threads.filter((t) => agentStatus([t]) === 'working');
  const asking = threads.filter((t) => agentStatus([t]) === 'needsYou' || t.openQuestions);
  const waiting = threads.filter((_, i) => queued[i]);
  const about = (some: readonly ChatThread[]) => ({ count: some.length, names: namesList(some.map((t) => shownTitle(t) || tr('Nowy czat'))) });
  return [
    ...(elsewhere.length > 0 ? [tr('Dotyczy to też czatów w innych projektach: {names}.', { names: namesList(elsewhere) })] : []),
    ...(working.length > 0 ? [tr('Pracujące czaty ({count}): {names}. Zostaną zatrzymane.', about(working))] : []),
    ...(asking.length > 0 ? [tr('Czaty czekające na Twoją odpowiedź ({count}): {names}. Ich pytania zostaną zamknięte.', about(asking))] : []),
    ...(waiting.length > 0 ? [tr('Czaty z wiadomościami w kolejce ({count}): {names}. Te wiadomości nie zostaną wysłane.', about(waiting))] : []),
  ];
}

/** The projects where a message to an agent was begun in a new chat. Only the row of the agent leads there, so it goes with the agent;
 *  that of a built-in one waits until its provider is turned on again. One on its way is about to be a chat. */
function begunIn(agentRef: string): readonly Project[] {
  if (agentRef.startsWith(BUILTIN)) return [];
  return getS().projects.filter(({ id }) => {
    const key = draftKey({ agentRef, projectId: id });
    return !isEmptyContent(key) && !contentOf(key).starting;
  });
}

const begunNotes = (projects: readonly Project[]): string[] => (projects.length === 0 ? [] : [
  tr('Niewysłane wiadomości w nowych czatach z tym agentem przepadną. Projekty: {names}.', { names: namesList(projects.map((p) => p.name)) }),
]);

/** Leaves the new chats with an agent, with what the user was told goes. */
function dropBegun(agentRef: string, projects: readonly Project[]): void {
  const keys = projects.map(({ id }) => draftKey({ agentRef, projectId: id }));
  forgetComposer((key) => keys.includes(key));
  leaveDraft(agentRef);
}

const setLeaving = (agentRef: string, isLeaving: boolean): void =>
  useAgentUi.setState(({ leavingAgents }) => ({ leavingAgents: [...leavingAgents.filter((ref) => ref !== agentRef), ...(isLeaving ? [agentRef] : [])] }));

/** Archives every chat with the agent; whether none is left. The list shows the agent again only when one stayed. */
async function archiveChats(agentRef: string): Promise<boolean> {
  setLeaving(agentRef, true);
  try {
    // Read again: a chat may have come while the question was open.
    const ids = (await openChats(agentRef)).map((t) => t.id);
    const isAll = await archiveThreads(ids);
    // The list hears of it a little later than this call.
    if (isAll) await Promise.all(ids.map((id) => whenThread(id, (thread) => thread?.archived !== false)));
    return isAll;
  } finally {
    setLeaving(agentRef, false);
  }
}

interface Asked {
  title: string;
  confirmLabel: string;
  isChat: boolean;
  /** Text that waits in the fields of the chats, unsent. */
  hasTyped: boolean;
  typed: readonly string[];
  /** Before anything goes: the lists hear of that sooner than this call. */
  onAgreed: () => void;
}

/** Asks and removes; what is left, or `null` when nothing was removed. When there is more by then than the user agreed to, the
 *  question comes again. */
async function removeForGood(target: RemovalTarget, { title, confirmLabel, isChat, hasTyped, typed, onAgreed }: Asked, confirm: Confirm): Promise<{ left: readonly RemovalLeft[]; keepsChats: boolean } | null> {
  const fail = (failure: ChatFailure): null => {
    toast(tr(failureText(failure)), 'error');
    return null;
  };
  const about = {
    isChat, hasTyped, typed, providerName: (id: ProviderId) => providerDisplayName(id, getS().settings),
    elsewhere: (ids: readonly string[]) => getS().projects.filter((p) => p.id !== getS().activeProjectId && ids.includes(p.id)).map((p) => p.name),
  };
  try {
    const counted = await window.mc.chat.removalFacts(target);
    if (!counted.ok) return fail(counted);
    let { facts } = counted;
    let isChanged = false;
    let keepChats = false;
    for (;;) {
      const message = createElement(RemovalQuestion, { facts, about, isChanged, keepsChats: keepChats, onKeepChats: (keeps) => { keepChats = keeps; } });
      if (!await confirm({ title, message, confirmLabel, tone: 'danger', cautious: true })) return null;
      onAgreed();
      const choice = { plan: facts.plan, keepChats: keepChats || facts.onlyArchive === true };
      let result = await window.mc.chat.removeForGood(target, choice);
      if (result.ok && 'noBin' in result.answer) {
        if (!await confirmForGood(result.answer.noBin, confirm)) return null;
        result = await window.mc.chat.removeForGood(target, { ...choice, isForGood: true });
      }
      if (!result.ok) return fail(result);
      if ('left' in result.answer) return { left: result.answer.left, keepsChats: choice.keepChats };
      if (!('changed' in result.answer)) return null;
      facts = result.answer.changed;
      isChanged = true;
    }
  } catch (e) {
    return fail(failureOf(e));
  }
}

const LEFT: Record<RemovalLeft['kind'], MessageKey> = { worktree: 'osobna kopia plików', session: 'sesja', file: 'plik' };

/** Says what is left, if anything is. */
function sayLeft(key: 'Agent usunięty. Zostało: {list}' | 'Czat usunięty. Zostało: {list}', left: readonly RemovalLeft[]): void {
  if (left.length > 0) toast(tr(key, { list: left.map(({ kind, what }) => `${tr(LEFT[kind])} ${what}`).join(', ') }), 'error');
}

/** Closes chats that are gone or in the archive; `keepsTexts`: what was typed there stays. */
function forgetChats(isGone: (id: string) => boolean, keepsTexts = false): void {
  const { visibleThreadId } = useAgentUi.getState();
  // The one on the screen comes last: its place would else go to another one that is gone.
  const open = agentModeSettingsOf(getS().settings).openThreads.filter((id) => id !== visibleThreadId);
  for (const id of [...open, ...(visibleThreadId ? [visibleThreadId] : [])]) if (isGone(id)) closeTab(id);
  if (!keepsTexts) forgetComposer(isGone);
}

/** Removes an agent with all that is its own, once the user agreed; whether it is gone. `goneName`: its file is gone already. */
export const removeAgent = (agentRef: string, confirm: Confirm, goneName?: string): Promise<boolean> => once(agentRef, async () => {
  let name = goneName;
  if (name === undefined) {
    const read = await request(() => window.mc.catalog.read(agentRef));
    if (!read.ok) {
      say(read.code);
      return false;
    }
    name = shownName(read.entry);
  }
  const begun = begunIn(agentRef);
  // Afterwards nothing says whose they were.
  const own = new Set(listThreads({ agentRef, includeArchived: true }).map(({ id }) => id));
  const done = await removeForGood({ agentRef }, {
    title: tr('Usunąć agenta {name}?', { name }), confirmLabel: tr('Usuń agenta'), isChat: false,
    hasTyped: listThreads({ agentRef }).some(({ id }) => !isEmptyContent(id)), typed: begunNotes(begun),
    onAgreed: () => setLeaving(agentRef, true),
  }, confirm);
  // Its row goes with its chats; when something went wrong it is there again.
  setLeaving(agentRef, false);
  if (!done) return false;
  forgetChats((id) => own.has(id), done.keepsChats);
  dropBegun(agentRef, begun);
  forgetTyped(agentRef);
  forgetChoice(agentRef);
  void readChannels().catch(() => undefined);
  sayLeft('Agent usunięty. Zostało: {list}', done.left);
  return true;
});

/** Removes one chat with all that is its own, once the user agreed. */
export const removeChat = (thread: ChatThread, confirm: Confirm): Promise<boolean> => once(thread.id, async () => {
  const name = shownTitle(thread) || tr('Nowy czat');
  const done = await removeForGood({ threadId: thread.id }, {
    title: tr('Usunąć czat „{name}”?', { name }), confirmLabel: tr('Usuń czat'), isChat: true,
    hasTyped: !isEmptyContent(thread.id), typed: [], onAgreed: () => undefined,
  }, confirm);
  if (!done) return false;
  forgetChats((id) => id === thread.id);
  sayLeft('Czat usunięty. Zostało: {list}', done.left);
  return true;
});

/** Takes an agent off the list whose file is gone or whose provider is turned off, with its chats. Asks when there is more than one chat, one in the middle of something or a message that would be lost. */
export const removeFromList = ({ agentRef, name }: Pick<AgentSummary, 'agentRef' | 'name'>, confirm: Confirm): Promise<boolean> => once(agentRef, async () => {
  const chats = await openChats(agentRef);
  if (chats.length === 0) return false;
  const notes = await chatNotes(chats);
  const begun = begunIn(agentRef);
  notes.push(...begunNotes(begun));
  if ((chats.length > 1 || notes.length > 0) && !await confirm({
    title: tr('Usunąć agenta {name} z listy?', { name }),
    message: [tr('Czaty z tym agentem ({count}) trafią do archiwum, gdzie nadal możesz je czytać i znaleźć wyszukiwarką listy agentów.', { count: chats.length }), ...notes].join('\n\n'),
    confirmLabel: tr('Usuń z listy'),
    tone: 'danger',
  })) return false;
  dropBegun(agentRef, begun);
  forgetTyped(agentRef);
  forgetInGroups(agentRef);
  const isAll = await archiveChats(agentRef);
  if (isAll) toast(tr('Czaty z agentem {name} są w archiwum.', { name }));
  return isAll;
});
