/**
 * What stands around a chat: the main window with its projects, files and terminals, or the small window on the desktop, which
 * has none of them. The messages, the cards and the composer ask here, so that they load without the app around them.
 */
import type { ComponentType } from 'react';
import type { ChatResult } from '../../../shared/chat';
import type { ChatMedia, MediaOwner } from '../../../shared/chatMedia';
import type { ProviderId } from '../../../shared/providers';
import type { ProviderUsage } from '../../../shared/usage';
import type { Action, MenuItem } from '../ui/types';
import type { DraftThread } from './composerContent';
import type { FirstSend } from './firstSend';
import type { MarksProps } from './message/MessageMarks';
import type { Message, Tr } from './message/messageMenu';
import type { Revealed } from './message/reveal';
import type { ProjectFacts } from '../../../shared/firstSteps';
import type { Fix } from './providerNews';
import type { ReadMessage } from './voice/readAloud';

/** The switch to another account, with its question and its messages. */
export interface AccountSwitch {
  isBusy: boolean;
  switchTo(account: ProviderUsage): void;
}

export interface ChatHost {
  /** The small window: its composer has no skills and prompts, and the queue is one line that leads to the main window. */
  isSmall: boolean;
  openThread(threadId: string): void;
  /** An empty chat with an agent. */
  openDraft(agentRef: string, projectId: string): void;
  /** Puts a chat away; false when it stayed, which the user was told. The small chat may not: there a new chat is always a thread. */
  archive?(threadId: string): Promise<boolean>;
  branchThread(threadId: string, fromItemId: string): Promise<void>;
  /** A file on the disk, by its whole path. */
  openFile(path: string): Promise<void>;
  openLink(url: string): Promise<void>;
  /** Takes over a link of an answer to a file outside the project. Without it the user is asked right here, and the file is shown in its folder. */
  openOutside?(threadId: string, address: string): Promise<void>;
  openPicture(owner: MediaOwner, items: readonly ChatMedia[], at: number): void;
  openModelPicker(threadId: string): void;
  /** Signs in (`then` runs once that worked), updates or installs a provider. `from`: the button that asked. */
  fixProvider(from: HTMLElement, fix: Fix, provider: ProviderId, then: () => void): void;
  /** Sends a message once the user is signed in, knows whose account it is and trusts the folder. */
  withFirstSteps<T>(send: FirstSend, call: () => Promise<ChatResult<T>>): Promise<ChatResult<T>>;
  /** Runs a request that may start an agent, again after each folder the user says yes to. */
  withFolderTrust<T>(call: () => Promise<ChatResult<T>>): Promise<ChatResult<T>>;
  /** Shows what has no room here in the main window, with what is written in the composer of `key`. `goes`: the user sent that
   *  already, so the main window sends it once it asked what comes first. */
  toMain?(key: string, goes?: boolean): Omit<Action, 'onClick'> & { onClick(): void };
  /** Tells in which project a chat works, and changes it for one that has not begun. */
  Project?: ComponentType<{ threadId?: string; draft?: DraftThread }>;
  /** Asks something about a chat that leaves nothing in it, at once when there is a `question`. The small chat has no room for it. */
  openAside?(threadId: string, question?: string): void;
  /** What the menu of a message offers besides copying it and answering to it. The small chat has no such menu. */
  messageItems?(message: Message, tr: Tr): MenuItem[];
  /** The pin and the reaction under a message, for which the small chat has no room. */
  MessageMarks?: ComponentType<MarksProps>;
  /** On the message that is read aloud: that it is, and a stop. The small chat reads none. */
  ReadMark?: ComponentType<ReadMessage>;
  /** The message of a thread the user jumped to last. Nothing in the small chat leads to one. */
  useRevealed?(threadId: string): Revealed | null;
  /** Begins a spoken conversation; `key`: the one of the composer. Only in the main window, which can stay in view. */
  startTalk?(key: string): void;
  /** Ends the one that runs. */
  endTalk?(): void;
  /** Over the message field, the place of a conversation with this chat; `id`: the key of the composer. */
  TalkPlace?: ComponentType<{ id: string }>;
  /** What Git and the files say of a project. The small chat may not ask. */
  readFacts?(projectId: string): Promise<ProjectFacts | null>;
  /** What the names of its files alone say, long before Git has answered. */
  readFiles?(projectId: string): Promise<ProjectFacts>;
  /** What `readFacts` found last, at once. */
  lastFacts?(projectId: string): ProjectFacts | null;
  /** Without it a failure has no button for its diagnostics. */
  copyDiagnostics?(threadId: string): Promise<void>;
  /** Without it a limit offers no other account. */
  useAccountSwitch?(): AccountSwitch;
  /** The thread whose messages the user can see. */
  useSeenThreadId(): string | null;
  /** Whether other parts of the window may write into the composer that is mounted. */
  useIsTarget(): boolean;
  /** Runs `write`, which puts something into the chat, with nothing over the chat; `then` moves the focus where that had to be moved away. */
  bringForward(write: () => void, then: () => void): void;
}

let host: ChatHost | null = null;

/** Said once, before a chat is drawn. */
export function setChatHost(next: ChatHost): void {
  host = next;
}

export function chatHost(): ChatHost {
  if (!host) throw new Error('the chat has no host');
  return host;
}
