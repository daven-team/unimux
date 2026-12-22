/** What the composer decides without a DOM: its keys, the ways to send, dropped files and changes of the queue. */
import type { Attachment, SendMode } from '../../../shared/chat';
import type { AdapterCaps, QueuedMessage } from '../../../shared/chatEvents';
import { buildPathText, type DropKind } from '../../../shared/pathDrop';
import type { AppPlatform } from '../../../shared/platform';
import { PROVIDER_REGISTRY, type AgentTransport } from '../../../shared/providers.gen';
import type { ShellKind } from '../../../shared/types';

export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;

const IMAGE_MIMES: Readonly<Record<string, string>> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
};

export type ComposerKey = 'send' | 'newline' | 'recall' | 'slash' | 'none';

export function composerKey(
  e: { key: string; shiftKey: boolean; isComposing: boolean },
  s: { text: string; history: readonly string[]; attachments?: readonly Attachment[] },
): ComposerKey {
  if (e.isComposing) return 'none';
  if (e.key === 'Enter') {
    if (e.shiftKey) return 'newline';
    return s.text.trim() || s.attachments?.length ? 'send' : 'none';
  }
  if (e.key === 'ArrowUp' && !e.shiftKey && recalledText(s.history, s.text) !== null) return 'recall';
  return e.key === '/' && s.text === '' ? 'slash' : 'none';
}

/** What Up brings back: the last sent text, and from a recalled one the text sent before it. */
export function recalledText(history: readonly string[], text: string): string | null {
  if (text === '') return history.at(-1) ?? null;
  // In a text of more lines Up moves the caret.
  return text.includes('\n') ? null : history[history.lastIndexOf(text) - 1] ?? null;
}

export function sendModes(caps: AdapterCaps | null, working: boolean): SendMode[] {
  if (!working) return [];
  return caps?.steer ? ['queue', 'steer'] : ['queue'];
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

/** Images go as attachments where the agent takes them; every other file is named in the text, the way its agent reads paths. */
export function attachmentsFromDrop(
  files: readonly DroppedFile[], o: { transport: AgentTransport | null; cwd: string; platform: AppPlatform; shell: ShellKind },
): { text: string; attachments: Attachment[]; tooLarge: number; skipped: number } {
  const takesImages = o.transport === 'claude-stream-json' || o.transport === 'codex-app-server';
  const attachments: Attachment[] = [];
  const paths: DroppedFile[] = [];
  let tooLarge = 0;
  for (const file of files) {
    const mime = file.kind === 'file' ? IMAGE_MIMES[/\.(\w+)$/.exec(file.abs)?.[1].toLowerCase() ?? ''] : undefined;
    if (!takesImages || !mime || file.size === null) paths.push(file);
    else if (file.size > IMAGE_MAX_BYTES) tooLarge++;
    else attachments.push({ kind: 'image', path: file.abs, mime });
  }
  const { text, skipped } = buildPathText(o.transport === 'claude-stream-json' ? 'claude' : 'codex', paths, o);
  return { text, attachments, tooLarge, skipped };
}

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

export function editQueued(items: readonly QueuedMessage[], id: string, text: string): QueuedMessage[] {
  return items.map((m) => (m.id === id ? { ...m, text } : m));
}

export function removeQueued(items: readonly QueuedMessage[], id: string): QueuedMessage[] {
  return items.filter((m) => m.id !== id);
}
