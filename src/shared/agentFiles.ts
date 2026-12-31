// The page Files: the pictures and files of all chats in one place; the mirror of Rust `unimux_chat::files`.
import type { ChatResult } from './chat';

/** `tool`: a tool read or showed it; `project`: an agent made it in the project. */
export type FileFrom = 'user' | 'agent' | 'tool' | 'project';

export interface AgentFile {
  /** `<threadId>/<mediaId>` or `<threadId>/made/<hash of the path>`. No call takes a path. */
  id: string;
  threadId: string;
  threadTitle: string;
  agentRef: string;
  projectId: string;
  name: string;
  mime: string;
  /** 0 of a file of a project that is gone. */
  size: number;
  kind: 'image' | 'file';
  width?: number;
  height?: number;
  from: FileFrom;
  /** When it came into the chat or an agent wrote it last, in ms. */
  at: number;
  /** Where it lies in the project, or where the file lay that the chat has a copy of. For the user to read and copy. */
  path?: string;
  folderId?: string;
  /** A file of a project is not at its place any more, or the copy of a chat is not there. */
  isGone?: true;
  /** unimux took the copy away to save space. */
  wasSwept?: true;
}

export interface FileFolder { id: string; name: string; parentId?: string }

/** `page`: files in one answer of `list`. `levels`: a folder in a folder in a folder. */
export const FILE_LIMITS = { page: 200, folders: 200, levels: 3, nameChars: 80 } as const;

export interface FileQuery {
  agentRef?: string;
  /** `none`: the files in no folder. */
  folderId?: string | 'none';
  from?: FileFrom[];
  /** All its words are in the name, the path or the title of the chat; case and accents do not count. */
  text?: string;
  since?: number;
  /** Also code, and what tools read and looked at. */
  all?: boolean;
  /** By the name and not by the time. */
  byName?: boolean;
  cursor?: string;
}

/** `hidden`: how many more `all` would find. */
export interface FilePage { files: AgentFile[]; cursor: string | null; total: number; hidden: number }

/** `counts`: the files of each folder, by its id. `agents`: those of each agent. `loose`: those in no folder. */
export interface FolderList { folders: FileFolder[]; counts: Record<string, number>; agents: Record<string, number>; loose: number; total: number }

/** What the page shows of a file. A page or an SVG comes as its text: nothing in a file ever runs or loads anything. */
export interface FilePreview {
  /** `image`: drawn, from `mediaUrl` or, of a project, from the bytes that come with it. */
  kind: 'image' | 'text' | 'none' | 'gone';
  size: number;
  text?: string;
  /** `text` is only the start. */
  isCut?: true;
  /** Of the bytes that come with it. */
  mime?: string;
  /** Of a copy that a chat keeps: what became of the file it was made of. Absent when it never was a file of the user. */
  original?: 'same' | 'changed' | 'gone';
  /** Of a file of a project: when it was written last, in ms. */
  changedAt?: number;
}

/** `window.mc.agentFiles`; `agentFiles:changed` tells to read again. `error` is a message key. */
export interface AgentFilesApi {
  list(query: FileQuery): Promise<FilePage>;
  /** `all`: the counts have what `list` leaves out by itself too. */
  folders(all?: boolean): Promise<FolderList>;
  /** Without an id it makes a new one. */
  saveFolder(folder: { id?: string; name: string; parentId?: string }): Promise<{ ok: boolean; error?: string; folder?: FileFolder }>;
  /** Removes it and the folders in it. Their files stay, in no folder. */
  removeFolder(id: string): Promise<{ ok: boolean; error?: string }>;
  /** `null`: out of every folder. */
  move(ids: string[], folderId: string | null): Promise<{ ok: boolean; error?: string }>;
  /** Takes them out of the list, and deletes the copies unimux keeps of those of a chat. Never touches a file of a project. */
  forget(ids: string[]): Promise<{ ok: boolean; error?: string }>;
  preview(id: string): Promise<ChatResult<{ preview: FilePreview; data?: Uint8Array }>>;
  /**
   * Opens it with the program of the system. `isCopy`: the original is gone or changed, so what opened is a copy that can only be
   * read. `revealed`: a file that could run something is only shown in its folder.
   */
  open(id: string): Promise<ChatResult<{ isCopy: boolean; revealed: boolean }>>;
  reveal(id: string): Promise<ChatResult<{ isCopy: boolean; revealed: boolean }>>;
}
