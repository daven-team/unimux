// The chats Ctrl+Tab walks and the tab "Czat" of the strip. The code of the chat (agent/chatTabs.tsx) fills it when it is loaded:
// the main window only knows their keys, a window that never was in Agent mode has none.
import type { ComponentType } from 'react';
import { create } from 'zustand';

export interface OpenChat {
  key: string;
  /** Its project, when it is not the one on screen. */
  place?: string;
}

/** They follow the chat of the key by themselves. */
export interface ChatParts {
  Face: ComponentType<{ chatKey: string }>;
  Title: ComponentType<{ chatKey: string }>;
  /** What it waits for or how many answers were not read yet. */
  Mark: ComponentType<{ chatKey: string }>;
}

interface OpenChats {
  chats: readonly OpenChat[];
  /** The one in the chat: a new one without messages too. */
  front: string | null;
  /** Its title and its agent. */
  frontName: string | null;
  parts: ChatParts | null;
  open(key: string): void;
}

export const useOpenChats = create<OpenChats>(() => ({ chats: [], front: null, frontName: null, parts: null, open: () => {} }));

export const isChatKey = (key: string): boolean => key.startsWith('chat:');
