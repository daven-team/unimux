// 1.2.8: unimux tools for agents (MCP app tools): what travels between the app core (unimux-app src/mcp_app) and the main
// window. A window action runs the same src/shared functions the UI calls (src/renderer/src/mcpApp.ts); a confirmation or a
// password question shows in the main window's dialog (components/McpAppDialog.tsx). Passwords typed there go to the core
// as the answer of today's SSH / DB prompts and never to the agent.
import type { AppAskAgent } from './chatEvents';
import type { DbPrompt } from './db';
import type { MessageKey } from './i18n';
import type { McpConfirmKey } from './mcpAppMessages';

/** The questions about more than one agent, each with a task of its own in the text. */
const ABOUT_AGENTS: readonly string[] = ['uruchomić agentów w siatce {target}', 'zapisać szablon {target} z poleceniami dla agentów'] satisfies McpConfirmKey[];

/** The heading of what agents will be told. */
export const toldHeading = (actionKey: string): 'Zadania' | 'Zadanie dla agenta' => (ABOUT_AGENTS.includes(actionKey) ? 'Zadania' : 'Zadanie dla agenta');

/** An app action for the main window (`mcp:app-action`). `projectId` is the calling cell's project. */
export interface McpAppRequest {
  id: string;
  cell: string;
  projectId: string | null;
  group: string;
  action: string;
  args: Record<string, unknown>;
}

/** The main window's answer to an app action (`mcpApp.done`). */
export type McpAppAnswer = { id: string; ok: true; result?: unknown } | { id: string; ok: false; error: string };

/** Who asks in a dialog: the calling cell's name (or its ID) and colour. */
export interface McpAsker { cell: string; cellName: string; cellColor?: string }

/** A confirmation (`mcp:confirm`), or `done` when it was answered elsewhere or timed out (the dialog drops it). */
export type McpConfirmRequest =
  | { id: string; done: true; /** Nobody answered in time. */ expired?: true }
  | (McpAsker & { id: string; done?: undefined; actionKey: McpConfirmKey; target: string; params?: Record<string, string>; /** The unified diff of the change. */ diff?: string; /** What an agent will be told. */ prompt?: string; /** The arguments of the call. */ input?: Record<string, unknown>; /** What the user has to know beside the question. */ notes?: { key: string; params: Record<string, string> }[]; /** The agents that would be made. */ agents?: AppAskAgent[]; /** A question of unimux in its own words, with the words of its buttons. */ buttons?: { allow: MessageKey; deny: MessageKey } });

/** A password question (`mcp:secret`) with the shape of today's SSH / DB prompts, or `done`. */
export type McpSecretRequest =
  | { id: string; done: true; /** Nobody answered in time. */ expired?: true }
  | (McpAsker & { id: string; done?: undefined; target: string; prompt: DbPrompt });

/** The user's answer to a password question: the reply of the SSH cell card / DB login (null: closed without answering). */
export type McpSecretAnswer =
  | { promptId: string; cancel: true }
  | { promptId: string; values: string[]; remember?: boolean; useSaved?: boolean }
  | { promptId: string; hostKey: 'once' | 'save' | 'replace' };

/** window.mc.mcpApp: the main window's side of the app tools. */
export interface McpAppApi {
  /** The window listens (again after a reload): window actions may come, open dialogs are sent again. */
  ready(): Promise<void>;
  /** Answers an app action. False when the core no longer waits for it. */
  done(answer: McpAppAnswer): Promise<boolean>;
  answerConfirm(id: string, allow: boolean): Promise<boolean>;
  answerSecret(id: string, answer: McpSecretAnswer | null): Promise<boolean>;
}
