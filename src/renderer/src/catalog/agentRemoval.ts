/** Takes an agent off the list: its file goes to the bin and its chats to the archive. Of one that is gone already only the chats are left. */
import { shownName } from '../../../shared/agentNames';
import { namesList } from '../../../shared/agentWork';
import type { ChatThread } from '../../../shared/chat';
import type { Project } from '../../../shared/types';
import { agentStatus, BUILTIN, type AgentSummary } from '../agent/agentDirectory';
import { forgetInGroups } from '../agent/agentGroups';
import { archiveThreads, leaveDraft, useAgentUi } from '../agent/agentUi';
import { contentOf, draftKey, isEmptyContent } from '../agent/composerContent';
import { forgetComposer } from '../agent/composerDrafts';
import { shownTitle } from '../agent/machineLine';
import { listThreads, whenThread } from '../agent/threadIndex';
import { tr } from '../i18n';
import { forgetChoice } from '../models/choice';
import { getS, toast } from '../store';
import type { ConfirmOptions } from '../ui/ConfirmDialog';
import { moveToBin, request, say } from './agentActions';
import { forgetTyped } from './agentFile';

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

/** Moves the file of an agent to the bin and its chats to the archive, once the user agreed; whether the file is gone. */
export const removeAgent = (agentRef: string, confirm: Confirm): Promise<boolean> => once(agentRef, async () => {
  const read = await request(() => window.mc.catalog.read(agentRef));
  if (!read.ok) {
    say(read.code);
    return false;
  }
  const { path, hash } = read.entry;
  const name = shownName(read.entry);
  const file = path ?? name;
  const chats = await openChats(agentRef);
  const notes = await chatNotes(chats);
  const begun = begunIn(agentRef);
  const isWanted = await confirm({
    title: tr('Usunąć agenta {name}?', { name }),
    message: [
      chats.length === 0
        ? tr('Plik {path} trafi do kosza.', { path: file })
        : tr('Plik {path} trafi do kosza, a czaty z tym agentem do archiwum, gdzie nadal możesz je czytać i znaleźć wyszukiwarką listy agentów.', { path: file }),
      ...notes, ...begunNotes(begun),
    ].join('\n\n'),
    confirmLabel: tr('Usuń'),
    tone: 'danger',
  });
  if (!isWanted) return false;
  // Before the file goes: the list hears of that sooner than this call.
  setLeaving(agentRef, true);
  const result = await moveToBin(file, confirm, (isForGood) => window.mc.catalog.remove(agentRef, hash, isForGood));
  if (!result?.ok) {
    setLeaving(agentRef, false);
    if (result) say(result.code);
    return false;
  }
  dropBegun(agentRef, begun);
  forgetTyped(agentRef);
  forgetChoice(agentRef);
  forgetInGroups(agentRef);
  // A session may take its time to stop, and nobody has to wait for that.
  void archiveChats(agentRef);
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
