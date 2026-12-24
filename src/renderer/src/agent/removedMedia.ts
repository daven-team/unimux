/** Which pictures and files of the chats unimux took away, so that whoever draws one can say so instead of showing nothing. */
import { useEffect } from 'react';
import { create } from 'zustand';
import type { MediaRemoval } from '../../../shared/chatMedia';
import type { MessageKey } from '../../../shared/i18n';

export type Removed = Readonly<Record<string, MediaRemoval>>;

export const REMOVED: Record<MediaRemoval, MessageKey> = { user: 'Usunięto z czatu', space: 'Usunięto, aby zwolnić miejsce' };

/** By thread, of those whose pictures or files this window has shown. */
const useRemoved = create<Record<string, Removed>>(() => ({}));
/** The newest question about a thread; an older answer that comes late says nothing any more. */
const asked = new Map<string, number>();
/** The threads this window has shown. One whose question failed stays: the next change asks again for the cards on screen. */
const followed = new Set<string>();
let questions = 0;
let isListening = false;

async function load(threadId: string): Promise<void> {
  const mine = ++questions;
  asked.set(threadId, mine);
  try {
    const result = await window.mc.chat.media.removed(threadId);
    if (asked.get(threadId) !== mine) return;
    if (result.ok) useRemoved.setState({ [threadId]: result.removed });
    else asked.delete(threadId);
  } catch {
    // The next picture that is shown asks again.
    if (asked.get(threadId) === mine) asked.delete(threadId);
  }
}

function follow(threadId: string): void {
  if (!isListening) {
    isListening = true;
    window.mc.on('chat:mediaRemoved', (changed) => { if (followed.has(changed)) void load(changed); });
  }
  followed.add(threadId);
  if (!asked.has(threadId)) void load(threadId);
}

const NONE: Removed = {};

/** Why a picture or file is gone; `null` while it is there or nobody knows better. Without a thread, as in a draft, nobody asks. */
export function useMediaRemoval(threadId: string | null, mediaId: string): MediaRemoval | null {
  useEffect(() => { if (threadId) follow(threadId); }, [threadId]);
  return useRemoved((all) => (threadId ? all[threadId]?.[mediaId] ?? null : null));
}

/** The same for all of a thread. */
export function useRemovedMedia(threadId: string | null): Removed {
  useEffect(() => { if (threadId) follow(threadId); }, [threadId]);
  return useRemoved((all) => (threadId ? all[threadId] ?? NONE : NONE));
}
