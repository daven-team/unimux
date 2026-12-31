/** What unimux or another agent wrote to an agent, in one line for a person: in the conversation, in a title and in the queue. */
import { noAnswerReason, type AgentWords } from '../../../shared/agentTalk';
import type { ChatThread } from '../../../shared/chat';
import { agentName } from '../../../shared/conductor';
import { FROM_LEAD, FROM_USER, machineTextOf, machineTitle, type MachineText, type MemberAnswer } from '../../../shared/machineText';
import { plainLine } from '../../../shared/noteTools';
import { findCell } from '../../../shared/state';
import { nameOfAgent } from './agentDirectory';
import { getThread } from './threadIndex';
import { tr } from '../i18n';
import { useChannel, useMemberName } from '../routines/memberNames';
import { getS } from '../store';

/** A title with the words of unimux as what it is about; the one the user gave a chat stays. Empty for an empty one. */
export function shownTitle(of: string | Pick<ChatThread, 'title' | 'titleSource'>): string {
  const title = typeof of === 'string' ? of : of.title;
  const told = typeof of !== 'string' && of.titleSource === 'user' ? null : machineTitle(title);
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

/** What another agent wrote, with the name it goes by now and the words of the window for why it did not answer. */
export const namedWords = ({ from, name, text, ...more }: AgentWords): MemberAnswer => ({ name: senderName(from, undefined) ?? name, text: more.isAnswer ? text : noAnswerReason(text, tr), ...more });

const FENCE = /^\s*(?:`{3,}|~{3,})/u;

/** The first words of a Markdown text, without its marks. */
function firstLine(text: string): string {
  for (const line of text.split('\n')) {
    const plain = FENCE.test(line) ? '' : plainLine(line);
    if (plain) return plain;
  }
  return text.trim().split('\n', 1)[0];
}

function talkLine(members: readonly MemberAnswer[]): string {
  if (members.length > 1) return answersLine(members, (name) => name);
  const [{ name, text, isAnswer }] = members;
  return tr('Od {name}: {text}', { name, text: isAnswer ? firstLine(text) : text });
}

/** Who of a group answered, and who did not. */
function answersLine(members: readonly MemberAnswer[], nameOf: NameOf): string {
  const named = (isAnswer: boolean) => members.filter((m) => m.isAnswer === isAnswer).map(({ name }) => nameOf(name)).join(', ');
  const [names, others] = [named(true), named(false)];
  if (!others) return tr('Odpowiedzi: {names}', { names });
  return names ? tr('Odpowiedzi: {names}. Bez odpowiedzi: {others}', { names, others }) : tr('Bez odpowiedzi: {names}', { names: others });
}

/** The first words of a text nobody typed here, with what sent it. */
function automaticLine(text: string, thread: ChatThread | undefined): string {
  const words = text.trim().split('\n', 1)[0];
  // Of a notice that was cut only this is left.
  if (machineTitle(words)) return shownTitle(words);
  if (thread?.automation && thread.automation.kind !== 'conductor') return tr('Automatyzacja: {text}', { text: words });
  const by = thread?.spawn?.byThreadId === undefined ? undefined : getThread(thread.spawn.byThreadId);
  return by ? tr('Od {name}: {text}', { name: nameOfAgent(by.agentRef), text: words }) : tr('Od unimux: {text}', { text: words });
}

type NameOf = (name: string) => string;

/** The line for `text`. `nameOf`: what to call the members whose answers it brings. */
export function machineLine(text: string, thread?: ChatThread, lead?: string, nameOf: NameOf = (name) => name): string {
  const told = machineTextOf(text);
  switch (told?.kind) {
    case 'inbox': return noticeLine(told, lead);
    case 'wait': return told.isOver ? tr('Minął czas czekania: {name}', { name: told.name }) : tr('Koniec czekania: {name}', { name: told.name });
    case 'restart': return tr('Agent uruchomiony ponownie wraca do swoich zadań');
    case 'answers': return answersLine(told.members, nameOf);
    case 'talk': return talkLine(told.members.map(namedWords));
    default: return automaticLine(text, thread);
  }
}

/** The answers name a member of the group as its file does; here it goes by the name the user knows. */
export function useAnswerName(channelId: string | undefined): NameOf {
  const members = useChannel(channelId)?.memberAgentRefs ?? [];
  const nameOf = useMemberName();
  return (name) => {
    const ref = members.find((member) => agentName(member) === name);
    return ref === undefined ? name : nameOf(ref);
  };
}

/** The line, drawn again when a name or a group changes. */
export function useMachineLine(thread: ChatThread | undefined): (text: string) => string {
  const lead = useChannel(thread?.channelId)?.leadAgentRef;
  const nameOf = useAnswerName(thread?.channelId);
  return (text) => machineLine(text, thread, lead, nameOf);
}
