/** The thread a row belongs to, for the parts deep in it that open, show or resolve something of that thread. */
import { createContext, useContext } from 'react';
import type { ChatItem } from '../../../../shared/chatEvents';

export const RowThread = createContext('');

/** Its id; empty outside a thread. */
export const useRowThread = (): string => useContext(RowThread);

/** The steps of a row the user did not allow: they end with an error, but nothing in them failed. */
export const RefusedSteps = createContext<ReadonlySet<ChatItem>>(new Set());
