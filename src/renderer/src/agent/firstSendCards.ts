/** What the user is asked before the first message of a chat goes out: the cards of `firstSend.ts`. */
import { create } from 'zustand';
import type { UntrustedFolder } from '../../../shared/chat';
import type { ChatFailure } from './chatErrors';

export interface FirstSendCard {
  folder: UntrustedFolder | null;
  hasNotice: boolean;
  answer: (isYes: boolean) => void;
  answered: Promise<boolean>;
}

/** The cards that wait for an answer, by the key of the composer whose message waits with them. */
export const useFirstSendCards = create<Readonly<Record<string, FirstSendCard | undefined>>>(() => ({}));

export const NOT_NOW = { ok: false, code: 'refused', message: 'not now' } as const;
/** The small chat has no room for what the user is asked first: the message stays in its field, with a button to the main window. */
export const IN_MAIN = { ok: false, code: 'refused', message: '', key: 'Pierwszą wiadomość wyślij w głównym oknie.' } as const;
/** The user went back to writing: that is no failure. */
export const isNotNow = ({ code, message }: ChatFailure): boolean => code === NOT_NOW.code && message === NOT_NOW.message;
