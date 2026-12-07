// 1.2.8 MCP app tools: what a window action handler is (src/renderer/src/mcpApp.ts runs them for the main window).
import type { McpAppRequest } from '../../../shared/mcpApp';

/** Who asked: the calling cell and its project (the default project of an action). */
export interface McpAppContext { cellId: string; projectId: string | null }

/**
 * One window action: gets the arguments unimux-mcp already checked against its registry (`action` included) and answers
 * with a compact JSON result (ids, names, short fields; never a secret). A thrown Error's message goes back to the agent as
 * the tool error, so write it in plain English the agent can act on ("Project not found."). It must call the same
 * src/shared / actions.ts functions the UI calls, so an action through MCP and the same click give the same state.
 */
export type WindowHandler = (args: McpAppRequest['args'], ctx: McpAppContext) => Promise<unknown>;

/** The handlers of one group, keyed by action name (`create`, `list`, ...). */
export type GroupHandlers = Readonly<Record<string, WindowHandler>>;

/** The answer of an action whose task has not landed yet. */
export const notYet: WindowHandler = async () => { throw new Error('Not implemented yet.'); };
