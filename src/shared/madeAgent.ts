/** An agent that another one made in a chat with the tools of unimux. */
import { parseAgentRef } from './catalog';
import type { ChatItem } from './chatEvents';

/** The tool as its server names it, or in the words of a program that has only a title for a call. */
const isAgentsTool = (server: string | null, name: string): boolean => (server === null ? /unimux/i.test(name) && /agents/i.test(name) : server === 'unimux' && name === 'agents');

/** The agent a finished call made; `null` for every other call, and for one that the user refused. */
export function madeAgentRef(item: ChatItem): string | null {
  if (item.kind !== 'toolCall' || !isAgentsTool(item.server, item.name) || item.isError || item.resultSummary === null) return null;
  if (!/"action"\s*:\s*"create"/.test(item.inputSummary)) return null;
  // The answer may be cut or quoted once more, so it is no JSON to read.
  const ref = /"agentRef\\?"\s*:\s*\\?"([^"\\]+)/.exec(item.resultSummary)?.[1];
  return ref && parseAgentRef(ref) ? ref : null;
}
