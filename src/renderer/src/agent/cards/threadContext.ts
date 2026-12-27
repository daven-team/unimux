/** The thread a row belongs to, for the parts deep in it that open, show or resolve something of that thread. */
import { createContext, useContext, type ComponentType, type ReactNode } from 'react';
import type { ChatItem } from '../../../../shared/chatEvents';
import type { Place } from '../pendingBatch';

export const RowThread = createContext('');

/** Its id; empty outside a thread. */
export const useRowThread = (): string => useContext(RowThread);

/** The chat stands in a small window: its rows show less. */
export const CompactChat = createContext(false);

/** The place of the card on screen among the requests that wait; `null` while there is only one. */
export const CardPlace = createContext<Place | null>(null);

/** The steps of a row the user did not allow or stopped: they end with an error, but nothing in them failed. */
export const RefusedSteps = createContext<ReadonlySet<ChatItem>>(new Set());

export interface Routed {
  /** Draws who works on the requests `ids` in the place of the line that they were handed on (`children`), or where no line of the
   *  conversation tells of them (`isLoose`). */
  Rows: ComponentType<{ ids: readonly string[]; isLoose?: boolean; children?: ReactNode }>;
  /** The requests of the group that are not done. */
  open: readonly string[];
  /** Some of them did not reach every member yet. */
  isHeld: boolean;
}

/** Only in the chat of the one who leads a group (`routines/GroupRequests.tsx`). */
export const RoutedRequests = createContext<Routed | null>(null);
