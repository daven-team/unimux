/** Takes an agent off the list: its file goes to the bin and its chats to the archive. Of one that is gone already only the chats are left. */
import { shownName } from '../../../shared/agentNames';
import { namesList } from '../../../shared/agentWork';
import type { ChatThread } from '../../../shared/chat';
import { agentStatus, type AgentSummary } from '../agent/agentDirectory';
import { archiveThreads, leaveDraft, useAgentUi } from '../agent/agentUi';
import { listThreads, whenThread } from '../agent/threadIndex';
import { tr } from '../i18n';
import { getS, toast } from '../store';
import type { ConfirmOptions } from '../ui/ConfirmDialog';
import { moveToBin, request, say } from './agentActions';

type Confirm = (options: ConfirmOptions) => Promise<boolean>;

/** The chats with an agent in every project; archived ones do not count. */
async function openChats(agentRef: string): Promise<readonly ChatThread[]> {
  try {
    return await window.mc.chat.list({ agentRef });
  } catch {
    return listThreads({ agentRef });
  }
}

/** Whether messages wait in the queue of a chat. The index knows it only of one at rest. */
async function hasQueue(thread: ChatThread): Promise<boolean> {
  if (thread.standstill === 'queue') return true;
  if (!['working', 'needsYou'].includes(agentStatus([thread]))) return false;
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
  const about = (some: readonly ChatThread[]) => ({ count: some.length, names: namesList(some.map((t) => t.title || tr('Nowy wątek'))) });
  return [
    ...(elsewhere.length > 0 ? [tr('Dotyczy to też czatów w innych projektach: {names}.', { names: namesList(elsewhere) })] : []),
    ...(working.length > 0 ? [tr('Pracujące czaty ({count}): {names}. Zostaną zatrzymane.', about(working))] : []),
    ...(asking.length > 0 ? [tr('Czaty czekające na Twoją odpowiedź ({count}): {names}. Ich pytania zostaną zamknięte.', about(asking))] : []),
    ...(waiting.length > 0 ? [tr('Czaty z wiadomościami w kolejce ({count}): {names}. Te wiadomości nie zostaną wysłane.', about(waiting))] : []),
  ];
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
export async function removeAgent(agentRef: string, confirm: Confirm): Promise<boolean> {
  const read = await request(() => window.mc.catalog.read(agentRef));
  if (!read.ok) {
    say(read.code);
    return false;
  }
  const { path, hash } = read.entry;
  const name = shownName(read.entry);
  const file = path ?? name;
  const chats = await openChats(agentRef);
  const isWanted = await confirm({
    title: tr('Usunąć agenta {name}?', { name }),
    message: chats.length === 0
      ? tr('Plik {path} trafi do kosza.', { path: file })
      : [tr('Plik {path} trafi do kosza, a czaty z tym agentem do archiwum, gdzie nadal możesz je czytać i znaleźć wyszukiwarką listy agentów.', { path: file }), ...await chatNotes(chats)].join('\n\n'),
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
  leaveDraft(agentRef);
  // A session may take its time to stop, and nobody has to wait for that.
  void archiveChats(agentRef);
  return true;
}

/** Takes an agent off the list whose file is gone or whose provider is turned off, with its chats. Asks when there is more than one chat or one in the middle of something. */
export async function removeFromList({ agentRef, name }: Pick<AgentSummary, 'agentRef' | 'name'>, confirm: Confirm): Promise<void> {
  const chats = await openChats(agentRef);
  if (chats.length === 0) return;
  const notes = await chatNotes(chats);
  if ((chats.length > 1 || notes.length > 0) && !await confirm({
    title: tr('Usunąć agenta {name} z listy?', { name }),
    message: [tr('Czaty z tym agentem ({count}) trafią do archiwum, gdzie nadal możesz je czytać i znaleźć wyszukiwarką listy agentów.', { count: chats.length }), ...notes].join('\n\n'),
    confirmLabel: tr('Usuń z listy'),
    tone: 'danger',
  })) return;
  leaveDraft(agentRef);
  if (await archiveChats(agentRef)) toast(tr('Czaty z agentem {name} są w archiwum.', { name }));
}
