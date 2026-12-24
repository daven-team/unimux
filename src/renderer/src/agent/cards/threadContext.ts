/** The thread a row belongs to, for the parts deep in it that open, show or resolve something of that thread. */
import { createContext, useContext } from 'react';

export const RowThread = createContext('');

/** Its id; empty outside a thread. */
export const useRowThread = (): string => useContext(RowThread);
