import { createContext } from 'react';
import type { RightDetail } from '../../../shared/rightPanel';

/** The detail that the right panel shows, for the content its registry entry loads. */
export const DetailContext = createContext<RightDetail | null>(null);
