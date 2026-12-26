/** What unimux or another agent wrote to an agent, in one line for a person: in the conversation, in a title and in the queue. */
import type { ChatThread } from '../../../shared/chat';
import { FROM_LEAD, FROM_USER, machineTextOf, machineTitle, type MachineText } from '../../../shared/machineText';
import { findCell } from '../../../shared/state';
import { useAllChannels } from './channelIndex';
import { nameOfAgent } from './agentDirectory';
import { getThread } from './threadIndex';
import { tr } from '../i18n';
import { getS } from '../store';

/** A title with the words of unimux as what it is about; a title somebody chose stays. Empty for an empty one. */
export function shownTitle(title: string): string {
  const told = machineTitle(title);
  if (!told) return title;
  const { tasks } = getS().automation;
  const task = told.id.length >= 8 ? tasks.find(({ id }) => id.startsWith(told.id)) : undefined;
  return task?.title || told.title || tr('Zadanie od unimux');
}

/** Who "from" is, as far as it is anybody: an id nobody knows any more names no one. */
function senderName(from: string, lead: string | undefined): string | null {
  if (from === FROM_LEAD) return lead ? nameOfAgent(lead) : null;
  const threadId = from.startsWith('thread:') ? from.slice('thread:'.length) : null;
  const thread = threadId === null ? undefined : getThread(threadId);
  if (thread) return nameOfAgent(thread.agentRef);
  const cell = findCell(getS(), from)?.cell;
  if (cell) return cell.name || null;
  return threadId !== null || !from || /^[\da-f]{8}-[\da-f-]{27}$/iu.test(from) ? null : from;
}

function noticeLine({ items: [item, ...more] }: Extract<MachineText, { kind: 'inbox' }>, lead: string | undefined): string {
  if (!item || more.length > 0) return tr('Nowe zadania i wiadomości');
  const name = item.from === FROM_USER ? null : senderName(item.from, lead);
  if (item.what === 'message') return item.from === FROM_USER ? tr('Wiadomość od Ciebie') : name ? tr('Wiadomość od {name}', { name }) : tr('Nowa wiadomość dla agenta');
  const title = item.title || getS().automation.tasks.find(({ id }) => id === item.id)?.title;
  if (!title) return name ? tr('Zadanie od {name}', { name }) : tr('Nowe zadanie dla agenta');
  if (item.from === FROM_USER) return tr('Zadanie od Ciebie: {title}', { title });
  return name ? tr('Zadanie od {name}: {title}', { name, title }) : tr('Nowe zadanie: {title}', { title });
}

/** The first words of a text nobody typed here, with what sent it. */
function automaticLine(text: string, thread: ChatThread | undefined): string {
  const words = text.trim().split('\n', 1)[0];
  if (thread?.automation && thread.automation.kind !== 'conductor') return tr('Automatyzacja: {text}', { text: words });
  const by = thread?.spawn?.byThreadId === undefined ? undefined : getThread(thread.spawn.byThreadId);
  return by ? tr('Od {name}: {text}', { name: nameOfAgent(by.agentRef), text: words }) : tr('Od unimux: {text}', { text: words });
}

/** The line for `text`. `names`: what to call the members whose answers it brings. */
export function machineLine(text: string, thread?: ChatThread, lead?: string, names: (name: string) => string = (name) => name): string {
  const told = machineTextOf(text);
  switch (told?.kind) {
    case 'inbox': return noticeLine(told, lead);
    case 'wait': return told.isOver ? tr('Minął czas czekania: {name}', { name: told.name }) : tr('Koniec czekania: {name}', { name: told.name });
    case 'answers': return tr('Odpowiedzi: {names}', { names: told.members.map(({ name }) => names(name)).join(', ') });
    default: return automaticLine(text, thread);
  }
}

/** The line, drawn again when a name or a group changes. */
export function useMachineLine(thread: ChatThread | undefined): (text: string, names?: (name: string) => string) => string {
  const lead = useAllChannels().find(({ id }) => id === thread?.channelId)?.leadAgentRef;
  return (text, names) => machineLine(text, thread, lead, names);
}
