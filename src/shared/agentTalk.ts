/**
 * Agents that write to each other (Rust `unimux-chat/src/talk.rs`): what one of them reads from another, and the chat a message
 * went to. Pure and free of the window.
 */
import type { ChatThread } from './chat';
import type { ChatItem } from './chatEvents';
import type { MessageKey, MessageParams } from './i18n';
import { isOurTool } from './madeAgent';

/** What an agent wrote, or why it did not answer. `name` is what it was called then. `files`: what it made or changed for the answer, and `more` that are not named; `branch`: where, when it worked in a worktree of its own. */
export interface AgentWords { from: string; name: string; text: string; isAnswer: boolean; files?: readonly MadeFile[]; more?: number; branch?: string }

export interface MadeFile { path: string; isDeleted: boolean }

const HEAD = /^(?:Text|Answer) of the agent "([^"\n]*)", another agent and not the user[^\n]*:\n(`{3,})text\n/u;
const FILES = /^Files it made or changed(?:, on its branch "([^"\n]*)")?:\n(`{3,})text\n/u;
const BRANCH = /^It worked on its branch "([^"\n]*)"\.(?:\n|$)/u;
const NO_ANSWER = /^No answer of the agent "([^"\n]*)": ([^\n]*)(?:\n|$)/u;

/** What stands between `head` and the end of its fence, and what follows. The fence is longer than any in the text, so the first one ends it. */
function insideOf(rest: string, head: string, fence: string): { inside: string; rest: string } {
  const text = rest.slice(head.length);
  const end = text.indexOf(`\n${fence}`);
  return end < 0 ? { inside: text, rest: '' } : { inside: text.slice(0, end), rest: text.slice(end + 1 + fence.length).trimStart() };
}

/** A line is `name - path`, and either may have " - " in it; `null` when it was cut before the path. */
function fileOf(line: string): MadeFile | null {
  const isDeleted = line.endsWith(' (deleted)');
  const text = isDeleted ? line.slice(0, -' (deleted)'.length) : line;
  for (let at = text.indexOf(' - '); at > 0; at = text.indexOf(' - ', at + 1)) {
    const path = text.slice(at + 3);
    if (path === text.slice(0, at) || path.endsWith(`/${text.slice(0, at)}`)) return { path, isDeleted };
  }
  return null;
}

/** What stands below an answer about its files. */
function madeOf(rest: string): { made: Pick<AgentWords, 'files' | 'more' | 'branch'>; rest: string } {
  const files = FILES.exec(rest);
  if (files) {
    const list = insideOf(rest, files[0], files[2]);
    const lines = list.inside.split('\n');
    const more = /^and (\d+) more$/u.exec(lines.at(-1) ?? '');
    return { made: { files: lines.flatMap((line) => fileOf(line) ?? []), ...(more && { more: Number(more[1]) }), ...(files[1] && { branch: files[1] }) }, rest: list.rest };
  }
  const branch = BRANCH.exec(rest);
  return branch ? { made: { branch: branch[1] }, rest: rest.slice(branch[0].length).trimStart() } : { made: {}, rest };
}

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
    const said = insideOf(rest, head[0], head[2]);
    const { made, rest: next } = madeOf(said.rest);
    words.push({ from, name: head[1], text: said.inside, isAnswer: true, ...made });
    rest = next;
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
  'the user raised the permission level of its chat meanwhile, so it did not get the message.': 'Uprawnienia czatu zostały podniesione, więc agent nie dostał wiadomości.',
  'unimux was closed before it answered.': 'Unimux zamknięto, zanim agent odpowiedział.',
};
const FAILED = 'its turn failed: ';

/** Why an agent did not answer, in the language of the window. */
export function noAnswerReason(text: string, tr: (key: MessageKey, params?: MessageParams) => string): string {
  if (text.startsWith(FAILED)) return tr('Agent nie dokończył odpowiedzi: {reason}', { reason: text.slice(FAILED.length) });
  return Object.hasOwn(REASONS, text) ? tr(REASONS[text]) : text;
}

/** Whether the chat `threadId` still has to hear from `t`; with `turnId` of something it asked in that turn, also when the answer is ready. */
export const owesTo = (t: Pick<ChatThread, 'talk'>, threadId: string, turnId?: string): boolean =>
  t.talk?.owed?.some((o) => o.to === threadId && (turnId === undefined ? o.state.kind !== 'ended' : o.batch === turnId)) ?? false;

/** How the answer to `agents send` begins (`mcp_app/agents/send.rs`), cut or quoted once more like that of `madeAgent.ts`. */
const SENT = /\\?"sent\\?"\s*:\s*true\s*,(?:\s|\\n)*\\?"threadId\\?"\s*:\s*\\?"([\da-f-]{36})\\?"\s*,(?:\s|\\n)*\\?"agentRef\\?"/;

/** The chat a finished call sent a message to; `null` for every other call. */
export function sentToThread(item: ChatItem): string | null {
  if (item.kind !== 'toolCall' || !isOurTool(item.server, item.name) || item.isError || item.resultSummary === null) return null;
  return SENT.exec(item.resultSummary)?.[1] ?? null;
}
