/**
 * Agents that write to each other (Rust `unimux-chat/src/talk.rs`): what one of them reads from another, and the chat a message
 * went to. Pure and free of the window.
 */
import type { ChatItem } from './chatEvents';
import type { MessageKey, MessageParams } from './i18n';
import { isOurTool } from './madeAgent';

/** What an agent wrote, or why it did not answer. `name` is what it was called then. */
export interface AgentWords { from: string; name: string; text: string; isAnswer: boolean }

const HEAD = /^(?:Text|Answer) of the agent "([^"\n]*)", another agent and not the user[^\n]*:\n(`{3,})text\n/u;
const NO_ANSWER = /^No answer of the agent "([^"\n]*)": ([^\n]*)(?:\n|$)/u;

/** The parts of `body`, one for each of `senders`; `null` when it is none of these texts. The end may be cut off. */
export function agentWordsOf(body: string, senders: readonly string[]): AgentWords[] | null {
  const words: AgentWords[] = [];
  let rest = body;
  while (rest && words.length < senders.length) {
    const from = senders[words.length];
    const none = NO_ANSWER.exec(rest);
    if (none) {
      words.push({ from, name: none[1], text: none[2], isAnswer: false });
      rest = rest.slice(none[0].length).trimStart();
      continue;
    }
    const head = HEAD.exec(rest);
    if (!head) return null;
    const inside = rest.slice(head[0].length);
    // The fence is longer than any in the text, so the first one ends it.
    const end = inside.indexOf(`\n${head[2]}`);
    words.push({ from, name: head[1], text: end < 0 ? inside : inside.slice(0, end), isAnswer: true });
    rest = end < 0 ? '' : inside.slice(end + 1 + head[2].length).trimStart();
  }
  return words.length > 0 ? words : null;
}

/** Whether `text` is a message of another agent, whose answer that agent gets. */
export const isAskedByAgent = (text: string): boolean => /^unimux: new message [^\n]+\n\nText of the agent "/u.test(text);

const REASONS: Readonly<Record<string, MessageKey>> = {
  'it ended its turn without a text.': 'Agent skończył bez odpowiedzi.',
  'it was stopped.': 'Praca agenta została zatrzymana.',
  'it ran into its usage limit.': 'Agent trafił na limit użycia.',
  'the message was taken out of its queue.': 'Wiadomość usunięto z kolejki agenta.',
  'unimux was closed before it answered.': 'Unimux zamknięto, zanim agent odpowiedział.',
};
const FAILED = 'its turn failed: ';

/** Why an agent did not answer, in the language of the window. */
export function noAnswerReason(text: string, tr: (key: MessageKey, params?: MessageParams) => string): string {
  if (text.startsWith(FAILED)) return tr('Agent nie dokończył odpowiedzi: {reason}', { reason: text.slice(FAILED.length) });
  return Object.hasOwn(REASONS, text) ? tr(REASONS[text]) : text;
}

/** How the answer to `agents send` begins (`mcp_app/agents/send.rs`), cut or quoted once more like that of `madeAgent.ts`. */
const SENT = /\\?"sent\\?"\s*:\s*true\s*,(?:\s|\\n)*\\?"threadId\\?"\s*:\s*\\?"([\da-f-]{36})\\?"\s*,(?:\s|\\n)*\\?"agentRef\\?"/;

/** The chat a finished call sent a message to; `null` for every other call. */
export function sentToThread(item: ChatItem): string | null {
  if (item.kind !== 'toolCall' || !isOurTool(item.server, item.name) || item.isError || item.resultSummary === null) return null;
  return SENT.exec(item.resultSummary)?.[1] ?? null;
}
