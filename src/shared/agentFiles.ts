// The page Files: the pictures and files of all chats in one place; the mirror of Rust `unimux_chat::files`.

/** `tool`: a tool read or showed it; `project`: an agent made or changed it in the project. */
export type FileFrom = 'user' | 'agent' | 'tool' | 'project';

export interface AgentFile {
  /** `<threadId>/<mediaId>` or `<threadId>/made/<hash of the path>`. */
  id: string;
  threadId: string;
  agentRef: string;
  projectId: string;
  name: string;
  mime: string;
  size: number;
  kind: 'image' | 'file';
  from: FileFrom;
  /** When, in ms. */
  at: number;
  /** Only with `from: 'project'`. */
  path?: string;
  folderId?: string;
  isGone?: true;
}

export interface FileFolder { id: string; name: string; parentId?: string }

/** `page`: files in one answer of `list`. `levels`: a folder in a folder in a folder. */
export const FILE_LIMITS = { page: 200, folders: 200, levels: 3, nameChars: 80 } as const;

export interface FileQuery {
  agentRef?: string;
  /** `none`: the files in no folder. */
  folderId?: string | 'none';
  from?: FileFrom[];
  text?: string;
  since?: number;
  /** Also what tools read and looked at. */
  all?: boolean;
  cursor?: string;
}

/** `window.mc.agentFiles`; `agentFiles:changed` tells to read again. `error` is a message key. */
export interface AgentFilesApi {
  list(query: FileQuery): Promise<{ files: AgentFile[]; cursor: string | null; total: number }>;
  /** `counts`: the files of each folder, by its id. */
  folders(): Promise<{ folders: FileFolder[]; counts: Record<string, number> }>;
  /** Without an id it makes a new one. */
  saveFolder(folder: { id?: string; name: string; parentId?: string }): Promise<{ ok: boolean; error?: string; folder?: FileFolder }>;
  /** Its files stay, in no folder. */
  removeFolder(id: string): Promise<{ ok: boolean; error?: string }>;
  /** `null`: out of every folder. */
  move(ids: string[], folderId: string | null): Promise<{ ok: boolean; error?: string }>;
  /** Takes them out of the list. Never touches a file of a project. */
  forget(ids: string[]): Promise<{ ok: boolean; error?: string }>;
}
