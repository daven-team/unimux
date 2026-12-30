/** Sends a message to a chat, from its composer or from somebody who speaks to it. */
import type { SendMode, UserInput } from '../../../shared/chat';
import { getLibraryChatTarget } from '../library/chatTarget';
import { TWICE_MS } from '../twice';
import { chatFailure } from './chatCall';
import { chatHost } from './chatHost';
import { addForLater, changeContent, contentOf, isDraftKey, isEmptyContent, rememberSent, returnToContent } from './composerContent';
import { flushComposerDrafts } from './composerDrafts';
import { insertInto } from './composerInsert';
import { isNotNow } from './firstSendCards';
import { getThread } from './threadIndex';

/** When the last message went out from a composer: the button under the pointer may be another one since, also that of the thread
 *  which the message began. */
let sentAt = -Infinity;

export function noteSend(): void {
  sentAt = performance.now();
}

/** Whether a click may still be the second one of two on the button that sent. */
export const isJustSent = (): boolean => performance.now() - sentAt < TWICE_MS;

/** Sends to a thread, never to a card that waits there. False: it was refused, and the text is back in its field. */
export async function sendToThread(threadId: string, input: UserInput, mode: SendMode = 'steer'): Promise<boolean> {
  rememberSent(threadId, input.text);
  changeContent(threadId, { failure: undefined, sending: input });
  flushComposerDrafts();
  const provider = getThread(threadId)?.provider ?? '';
  const failure = await chatFailure(() => chatHost().withFirstSteps({ key: threadId, provider, place: { threadId } }, () => window.mc.chat.send(threadId, input, mode)));
  changeContent(threadId, { sending: undefined });
  if (failure === null) return true;
  returnToContent(threadId, input);
  changeContent(threadId, { failure: isNotNow(failure) ? undefined : failure });
  return false;
}

/** Who waits for what becomes of the message that begins the chat of a draft, by the key of the draft. */
const waiting = new Map<string, (threadId: string | null) => void>();

const followers = new Set<(key: string, threadId: string) => void>();
/** `follow` hears of every draft that became a thread, whoever sent its first message. */
export const onBegun = (follow: (key: string, threadId: string) => void): void => void followers.add(follow);

/** The composer of a draft tells which thread it became; null: the message was refused and is in the field again. */
export function noteBegun(key: string, threadId: string | null): void {
  if (threadId !== null) for (const follow of followers) follow(key, threadId);
  waiting.get(key)?.(threadId);
  waiting.delete(key);
}

/** Sends what the user said. False: it did not go out, and the text is in its field. An empty chat begins through its composer,
 *  which has to be there and empty but for `doubted`, a text of the conversation: that one goes on in the field of the thread.
 *  `onBegun` hears then which thread it became. */
export async function sendFromVoice(key: string, text: string, { doubted, onBegun }: { doubted?: string; onBegun?: (threadId: string) => void } = {}): Promise<boolean> {
  if (!isDraftKey(key)) return sendToThread(key, { text, attachments: [] });
  const target = getLibraryChatTarget();
  if (target?.threadId === key && isEmptyContent(key, doubted)) {
    const left = contentOf(key).text.trim();
    return new Promise((resolve) => {
      waiting.set(key, (threadId) => {
        if (threadId !== null) onBegun?.(threadId);
        resolve(threadId !== null);
      });
      if (left) {
        changeContent(key, { text: '' });
        addForLater(key, left);
      }
      target.insert(text, { send: true });
    });
  }
  insertInto(key, text, null);
  return false;
}
