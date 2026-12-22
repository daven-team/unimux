import type { ChatResult } from '../../../shared/chat';
import { failureOf, type ChatFailure } from './chatErrors';

/** Runs a chat request; what went wrong, or `null`. */
export async function chatFailure(call: () => Promise<ChatResult<object>>): Promise<ChatFailure | null> {
  try {
    const result = await call();
    return result.ok ? null : { code: result.code, message: result.message, key: result.key };
  } catch (e) {
    return failureOf(e);
  }
}

/** The same as one text: the service's message key or own words, or its code. */
export async function chatError(call: () => Promise<ChatResult<object>>): Promise<string | null> {
  const failure = await chatFailure(call);
  return failure && (failure.key ?? failure.message ?? failure.code);
}
