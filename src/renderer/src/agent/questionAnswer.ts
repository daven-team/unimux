/** What is written in the composer while a card waits above it: the answer to the question on screen, or the refusal of what the
 *  agent wants to do. The card on screen says here what it takes, the composer asks before it sends a message. */
import { useLayoutEffect, useRef } from 'react';
import { create } from 'zustand';
import type { MessageKey } from '../../../shared/i18n';
import { composerField } from './composerField';
import { contentOf, useContents } from './composerContent';
import { withQuotes } from './quotes';

/** `sent`: the text went out with the answer. `next`: the refusal went out, but not the text, which has to follow as a message.
 *  `failed`: nothing went out. */
export type Taken = 'sent' | 'next' | 'failed';

export interface FieldCard {
  /** The question or the request; another step of a card is another one. */
  id: string;
  kind: 'question' | 'permission';
  /** The button of a permission that says yes: a text never does. */
  allow: MessageKey | null;
}

interface State {
  card: (FieldCard & { take: (text: string) => Promise<Taken> }) | null;
  /** The card that was on screen while the field was last empty: what is written since then is for it, and for no other. */
  bound: string | null;
  /** The card that has its answer from here and only waits to be settled. */
  answered: string | null;
  /** The user agreed in words. */
  isConsent: boolean;
}

const NOTHING: State = { card: null, bound: null, answered: null, isConsent: false };
const useCards = create<Readonly<Record<string, State>>>(() => ({}));

const stateOf = (threadId: string): State => useCards.getState()[threadId] ?? NOTHING;
const change = (threadId: string, next: Partial<State>): void =>
  useCards.setState((all) => ({ ...all, [threadId]: { ...(all[threadId] ?? NOTHING), ...next } }));

function isBlank(threadId: string): boolean {
  const { text, quotes = [], attachments } = contentOf(threadId);
  return text.trim() === '' && quotes.length === 0 && attachments.length === 0;
}

// A field that is empty again is for the card on screen, and what was said about its last text no longer holds.
useContents.subscribe((all, before) => {
  for (const [threadId, { card, bound, isConsent }] of Object.entries(useCards.getState())) {
    if (all[threadId]?.text === before[threadId]?.text && all[threadId]?.quotes === before[threadId]?.quotes && all[threadId]?.attachments === before[threadId]?.attachments) continue;
    const next = isBlank(threadId) ? card?.id ?? null : bound;
    if (next !== bound || isConsent) change(threadId, { bound: next, isConsent: false });
  }
});

/** Tells the composer of `threadId` what the card takes that is on screen; `null` for one that takes no text. */
export function useFieldCard(threadId: string, card: FieldCard | null, take: (text: string) => Promise<Taken>): void {
  const latest = useRef(take);
  latest.current = take;
  const { id, kind, allow } = card ?? {};
  useLayoutEffect(() => {
    if (id === undefined || kind === undefined) return undefined;
    const { bound } = stateOf(threadId);
    change(threadId, {
      card: { id, kind, allow: allow ?? null, take: (text) => latest.current(text) }, bound: isBlank(threadId) ? id : bound, answered: null, isConsent: false,
    });
    return () => { if (stateOf(threadId).card?.id === id) change(threadId, { card: null, answered: null, isConsent: false }); };
  }, [threadId, id, kind, allow]);
}

const cardIn = ({ card, bound, answered }: State): State['card'] => (card && card.id === bound && card.id !== answered ? card : null);

/** What a text in the field of `threadId` is for now; `null`: it is a message. */
export const fieldCard = (threadId: string): FieldCard | null => cardIn(stateOf(threadId));
export const useCardOfField = (threadId: string): FieldCard | null => useCards((all) => cardIn(all[threadId] ?? NOTHING));

/** The user wants to answer the card on screen in words: also with what already stands in the field. */
export function answerInField(threadId: string): void {
  const { card } = stateOf(threadId);
  if (card) change(threadId, { bound: card.id });
  composerField()?.focus();
}

/** The text that stands in the field for the card `id`; `null` without one. */
export function wordsFor(threadId: string, id: string): string | null {
  const { text, quotes, attachments } = contentOf(threadId);
  return fieldCard(threadId)?.id === id && text.trim() !== '' && attachments.length === 0 ? withQuotes(quotes, text.trim()) : null;
}

/** Gives the text to the card it is for. */
export async function takeText(threadId: string, text: string): Promise<Taken> {
  const card = cardIn(stateOf(threadId));
  if (!card) return 'failed';
  // Whatever the user writes until the card is settled is a message.
  change(threadId, { answered: card.id });
  const taken = await card.take(text);
  if (taken === 'failed' && stateOf(threadId).answered === card.id) change(threadId, { answered: null });
  return taken;
}

/** The name of the button to press, once the user agreed in words. */
export const useConsentHint = (threadId: string): MessageKey | null => useCards((all) => (all[threadId]?.isConsent ? all[threadId].card?.allow ?? null : null));
export const hintConsent = (threadId: string): void => change(threadId, { isConsent: true });

/** "Yes" in the languages of unimux, without accents and signs. "No" is none: it is a yes in one of them and a no in the others. */
const YES = new Set([
  'tak', 'ok', 'okej', 'okey', 'okay', 'oki', 'spoko', 'zgoda', 'zgadzam sie', 'zezwol', 'zezwalam', 'pozwalam', 'dobrze', 'dobra', 'jasne', 'pewnie', 'mozesz', 'dawaj', 'smialo', 'zatwierdz', 'zatwierdzam',
  'yes', 'y', 'yeah', 'yep', 'yup', 'sure', 'allow', 'approve', 'approved', 'fine', 'go', 'go ahead', 'do it',
  'ja', 'j', 'jo', 'klar', 'einverstanden', 'erlauben', 'in ordnung', 'mach', 'mach das', 'genehmigt',
  'si', 's', 'vale', 'claro', 'permitir', 'adelante', 'de acuerdo', 'aprobar',
  'oui', 'ouais', 'd accord', 'autoriser', 'bien sur', 'vas y', 'approuver',
  'sim', 'pode', 'podes', 'esta bem', 'autorizar', 'aprovar', 't',
]);

/** Whether a text says nothing but yes. */
export function isConsent(text: string): boolean {
  const plain = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ł', 'l').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  // A thumb up or a check mark alone says it too.
  return plain === '' ? /^[\s\u{1f44d}\u{1f44c}\u{2705}\u{2714}\u{fe0f}\u{1f3fb}-\u{1f3ff}!.]+$/u.test(text) && /[\u{1f44d}\u{1f44c}\u{2705}\u{2714}]/u.test(text) : YES.has(plain);
}
