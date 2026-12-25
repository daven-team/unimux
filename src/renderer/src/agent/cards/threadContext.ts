/** The thread a row belongs to, for the parts deep in it that open, show or resolve something of that thread. */
import { createContext, useContext } from 'react';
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
