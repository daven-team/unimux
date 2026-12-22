/** What the cards share: the entries they draw and whether the user opened them. */
import { useState } from 'react';
import type { ChatItem } from '../../../../shared/chatEvents';

export interface ItemEntry<K extends ChatItem['kind']> {
  kind: 'item';
  item: Extract<ChatItem, { kind: K }>;
  streaming: boolean;
}

export interface CardProps<K extends ChatItem['kind']> {
  entry: ItemEntry<K>;
  expanded?: boolean;
  /** The folder of the thread; empty while it is not known. */
  cwd: string;
}

/** Names an item in the whole app: a provider may number its items anew in every thread. */
export const itemKey = ({ turnId, id }: ChatItem): string => `${turnId}/${id}`;

/** What the user opened or closed. The list drops the rows out of view, and they must come back as they were left. */
const chosen = new Map<string, boolean>();

export function useExpanded(key: string, initial = false): [boolean, () => void] {
  const [open, setOpen] = useState(() => chosen.get(key) ?? initial);
  const toggle = () => {
    chosen.set(key, !open);
    setOpen(!open);
  };
  return [open, toggle];
}
