// 1.2.8: the main window's side of the unimux tools for agents (MCP app tools). The app core sends the actions that change
// what the UI owns (projects, grids, SSH hosts and identities, notes, opening things) as 'mcp:app-action'; they run here with
// the same src/shared functions the UI calls and are answered with mcpApp.done. The handlers live per group in ./mcpApp/
// (each group's file is its own), WINDOW_ACTIONS joins them as "<group>.<action>".
import type { McpAppAnswer, McpAppRequest } from '../../shared/mcpApp';
import { reportError } from './errorReport';
import { underSettings } from './settings/openSettings';
import { dbActions } from './mcpApp/db';
import { filesActions } from './mcpApp/files';
import { gridsActions } from './mcpApp/grids';
import { libraryActions } from './mcpApp/library';
import { mcpServersActions } from './mcpApp/mcpServers';
import { notesActions } from './mcpApp/notes';
import { projectsActions } from './mcpApp/projects';
import { sshActions } from './mcpApp/ssh';
import type { GroupHandlers, WindowHandler } from './mcpApp/types';

export type { McpAppContext, WindowHandler } from './mcpApp/types';

/** The groups by their MCP tool name. */
const GROUPS: Readonly<Record<string, GroupHandlers>> = {
  projects: projectsActions,
  grids: gridsActions,
  ssh: sshActions,
  databases: dbActions,
  notes: notesActions,
  files: filesActions,
  library: libraryActions,
  mcpServers: mcpServersActions,
};

/** Every window action, keyed "<group>.<action>". */
export const WINDOW_ACTIONS: Readonly<Record<string, WindowHandler>> = Object.freeze(Object.fromEntries(
  Object.entries(GROUPS).flatMap(([group, handlers]) => Object.entries(handlers).map(([action, run]) => [`${group}.${action}`, run] as const)),
));

/** What the listener needs from the host (window.mc in the app, a fake in tests). */
export interface McpAppHost {
  onAction(cb: (request: McpAppRequest) => void): () => void;
  done(answer: McpAppAnswer): Promise<unknown>;
  ready(): Promise<unknown>;
}

/** The answer of one request: the handler's result, or its error's message (an unknown action is an error too). */
export async function answerOf(request: McpAppRequest, actions: Readonly<Record<string, WindowHandler>>): Promise<McpAppAnswer> {
  const key = `${request.group}.${request.action}`;
  const run = Object.hasOwn(actions, key) ? actions[key] : undefined;
  if (!run) return { id: request.id, ok: false, error: `Unknown app action ${key}.` };
  try {
    const result = await underSettings(() => run(request.args ?? {}, { cellId: request.cell, projectId: request.projectId ?? null }));
    return { id: request.id, ok: true, result: result ?? null };
  } catch (error) {
    return { id: request.id, ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Remembered request IDs (a repeated delivery of the same request runs once). */
const SEEN_MAX = 500;

/** Subscribes, then tells the core the window listens. Returns the unsubscribe. */
export function startMcpApp(host: McpAppHost, actions: Readonly<Record<string, WindowHandler>> = WINDOW_ACTIONS): () => void {
  const seen = new Set<string>();
  const off = host.onAction((request) => {
    if (seen.has(request.id)) return;
    seen.add(request.id);
    if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value as string);
    void answerOf(request, actions).then((answer) => host.done(answer)).catch((error: unknown) => reportError('mcp-app', error));
  });
  void host.ready().catch((error: unknown) => reportError('mcp-app', error));
  return off;
}

let stop: (() => void) | null = null;

/** The main window only; once per page (a reload subscribes again and says it is ready again). */
export function initMcpApp(): () => void {
  stop ??= startMcpApp({
    onAction: (cb) => window.mc.on('mcp:app-action', cb),
    done: (answer) => window.mc.mcpApp.done(answer),
    ready: () => window.mc.mcpApp.ready(),
  });
  return stop;
}
