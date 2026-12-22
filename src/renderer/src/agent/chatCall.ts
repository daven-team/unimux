import type { ChatResult } from '../../../shared/chat';

/** Runs a chat request; what went wrong, or `null`. */
export async function chatError(call: () => Promise<ChatResult<object>>): Promise<string | null> {
  try {
    const result = await call();
    return result.ok ? null : result.message ?? result.code;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
