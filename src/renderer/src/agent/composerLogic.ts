/** What the composer decides without a DOM: its keys, dropped files and changes of the queue. */
import type { AgentModeSettings, Attachment } from '../../../shared/chat';
import type { AdapterCaps, QueuedMessage } from '../../../shared/chatEvents';
import { buildPathText, type DropKind, type DropText } from '../../../shared/pathDrop';
import type { AppPlatform } from '../../../shared/platform';
import { PROVIDER_REGISTRY, type AgentTransport } from '../../../shared/providers.gen';
import type { ShellKind } from '../../../shared/types';
import { withQuotes } from './quotes';

/** What an agent may get as a picture. The content decides, this only says which files are asked for it. */
const PICTURE_FILE = /\.(png|jpe?g|gif|webp)$/i;

/** `sendLater`: once the agent is done, when it works now. */
export type ComposerKey = 'send' | 'sendLater' | 'newline' | 'recall' | 'slash' | 'none';

/** `sendKey`: `modEnter` sends with Ctrl+Enter, and Enter is a new line; what waits for the agent goes with Shift too. */
export function composerKey(
  e: { key: string; shiftKey: boolean; isComposing: boolean; /** Ctrl, on macOS Cmd. */ isMod?: boolean },
  s: { text: string; quotes?: readonly string[]; history: readonly string[]; attachments?: readonly Attachment[]; isAdding?: boolean },
  sendKey?: AgentModeSettings['sendKey'],
): ComposerKey {
  if (e.isComposing) return 'none';
  if (e.key === 'Enter') {
    if (sendKey === 'modEnter' ? !e.isMod : e.shiftKey) return 'newline';
    if (!s.text.trim() && !s.attachments?.length && !s.isAdding) return 'none';
    return (sendKey === 'modEnter' ? e.shiftKey : e.isMod) ? 'sendLater' : 'send';
  }
  if (e.key === 'ArrowUp' && !e.shiftKey && recalledText(s.history, s.text, s.quotes) !== null) return 'recall';
  return e.key === '/' && s.text === '' ? 'slash' : 'none';
}

/** What Up brings back: the last sent text, and from a recalled one the text sent before it. A sent text has its quotes in it. */
export function recalledText(history: readonly string[], text: string, quotes: readonly string[] = []): string | null {
  const now = withQuotes(quotes, text);
  if (now === '') return history.at(-1) ?? null;
  // In a text of more lines Up moves the caret.
  return text.includes('\n') ? null : history[history.lastIndexOf(now) - 1] ?? null;
}

/** How Agent mode talks to a provider; `null` for one without Agent mode. Own providers and endpoints speak ACP. */
export function agentTransportOf(provider: string): AgentTransport | null {
  if (provider.startsWith('custom-') || provider.startsWith('endpoint-')) return 'acp';
  return PROVIDER_REGISTRY.find((d) => d.id === provider)?.agentTransport ?? null;
}

export interface DroppedFile {
  kind: DropKind;
  abs: string;
  /** `null`: not known. */
  size: number | null;
}

/** Whether the agent sees pictures; `null`: it has not said yet. What its session said goes before what its kind can do. */
export const seesPictures = (transport: AgentTransport | null, caps: AdapterCaps | null): boolean | null =>
  caps?.images ?? (transport === null || transport === 'acp' ? null : true);

/** A picture that never was a file: an agent that sees no pictures can do nothing with it. */
export const isPasted = ({ kind, media }: Attachment): boolean => kind === 'image' && media !== undefined && !media.sourcePath;

/** Whether a message in a channel may go to its members, who see pictures even when the lead does not. The service decides, and
 *  keeps one in the queue that is for the lead after all (Rust `route_message`). */
export const startsWithMention = (text: string): boolean => /^[\s,]*@\S/.test(text);

/** Which dropped files may go as pictures; the agent gets the paths of the others in the text. */
export function splitDrop(files: readonly DroppedFile[], sees: boolean | null): { pictures: DroppedFile[]; others: DroppedFile[] } {
  const isPicture = ({ kind, abs }: DroppedFile): boolean => sees !== false && kind === 'file' && PICTURE_FILE.test(abs);
  return { pictures: files.filter(isPicture), others: files.filter((file) => !isPicture(file)) };
}

/** Files named in the text, the way the agent reads paths. */
export const dropText = (
  files: readonly Pick<DroppedFile, 'kind' | 'abs'>[], o: { transport: AgentTransport | null; cwd: string; platform: AppPlatform; shell: ShellKind },
): DropText => buildPathText(o.transport === 'claude-stream-json' ? 'claude' : 'codex', [...files], o);

/** `inserted` over the part of `text` between `start` and `end`, and where the caret goes. */
export function pasteText(text: string, start: number, end: number, inserted: string): { text: string; caret: number } {
  return { text: text.slice(0, start) + inserted + text.slice(end), caret: start + inserted.length };
}

/** Moves a message one place up or down; at the edge the order stays. */
export function moveQueued(items: readonly QueuedMessage[], id: string, dir: -1 | 1): QueuedMessage[] {
  const next = [...items];
  const from = next.findIndex((m) => m.id === id);
  const to = from + dir;
  if (from >= 0 && to >= 0 && to < next.length) [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/** Puts a message in the place of another one. */
export function moveQueuedTo(items: readonly QueuedMessage[], id: string, to: number): QueuedMessage[] {
  const moved = items.find((m) => m.id === id);
  if (!moved) return [...items];
  const next = items.filter((m) => m.id !== id);
  next.splice(to, 0, moved);
  return next;
}

export function editQueued(items: readonly QueuedMessage[], id: string, text: string): QueuedMessage[] {
  return items.map((m) => (m.id === id ? { ...m, text } : m));
}

export function removeQueued(items: readonly QueuedMessage[], id: string): QueuedMessage[] {
  return items.filter((m) => m.id !== id);
}
