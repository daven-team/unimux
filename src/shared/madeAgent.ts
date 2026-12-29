/** An agent that another one made in a chat with the tools of unimux. */
import { parseAgentRef } from './catalog';
import type { ChatItem } from './chatEvents';

/** A tool of unimux as its server names it, or in the words of a program that has only a title for a call. The one that makes agents mostly stands behind `unimux_more`. */
export const isOurTool = (server: string | null, name: string): boolean => (server === null ? /unimux/i.test(name) : server === 'unimux' && (name === 'agents' || name === 'unimux_more'));

/**
 * How the answer to `agents create` begins (`mcp_app/agents.rs`), and no other one. A chat keeps only the first part of an input,
 * where the action may stand behind long instructions. The answer may be cut too or quoted once more, so it is no JSON to read.
 */
const MADE = /\\?"created\\?"\s*:\s*true\s*,(?:\s|\\n)*\\?"agentRef\\?"\s*:\s*\\?"([^"\\]+)/;

/** The agent a finished call made; `null` for every other call, and for one that the user refused. */
export function madeAgentRef(item: ChatItem): string | null {
  if (item.kind !== 'toolCall' || !isOurTool(item.server, item.name) || item.isError || item.resultSummary === null) return null;
  const ref = MADE.exec(item.resultSummary)?.[1];
  return ref && parseAgentRef(ref) ? ref : null;
}
