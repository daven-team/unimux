/** What is written in the composer while a card waits above it: the answer to the question on screen, or the refusal of what the
 *  agent wants to do. The card on screen says here what it takes, the composer asks before it sends a message. */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { create } from 'zustand';
import { composerField } from './composerField';
import { changeContent, contentOf, useComposerContent, useContents, type ComposerContent } from './composerContent';
import { startsWithMention } from './composerLogic';
import { splitQuotes, withQuotes } from './quotes';
import { getThread } from './threadIndex';

/** `sent`: the text went out with the answer. `next`: the refusal went out, but not the text, which has to follow as a message.
 *  `failed`: nothing went out. */
export type Taken = 'sent' | 'next' | 'failed';

export interface FieldCard {
  /** The question or the request; another step of a card is another one. */
  id: string;
  kind: 'question' | 'permission';
  /** What stands on the button of a permission that says yes, since a text never does; `null` without one. */
  allow: string | null;
  /** The form of a program: there "true" may mean "do it", so only what the user typed fills it in. */
  isForm?: boolean;
}

interface State {
  card: (FieldCard & { take: (text: string) => Promise<Taken> }) | null;
  /** The card that what the user writes is for. An empty field is for the one on screen; a text stays with the card it was begun
   *  for, and one that somebody else put there is for none. */
  bound: string | null;
  /** The card whose answer is on its way or there, and which only waits to be settled. */
  answered: string | null;
  /** Any card on screen, also one that takes no text. */
  shown: string | null;
}

const NOTHING: State = { card: null, bound: null, answered: null, shown: null };
const useCards = create<Readonly<Record<string, State>>>(() => ({}));

/** Hears of every change of a card on the screen, outside React. */
export const onFieldCards = (heard: () => void): (() => void) => useCards.subscribe(heard);

const stateOf = (threadId: string): State => useCards.getState()[threadId] ?? NOTHING;
const change = (threadId: string, next: Partial<State>): void =>
  useCards.setState((all) => ({ ...all, [threadId]: { ...(all[threadId] ?? NOTHING), ...next } }));

function isBlank(threadId: string): boolean {
  const { text, quotes = [], attachments } = contentOf(threadId);
  return text.trim() === '' && quotes.length === 0 && attachments.length === 0;
}

/** The card the user is writing for at this very moment. */
let writingFor: string | null = null;

/** Does `work`, which changes the text of a field in the name of the user, who writes for `card` (`writesFor`). Whatever else
 *  comes into a field, a prepared text or a message that did not go out, is no answer. */
export function writing(card: string | null, work: () => void): void {
  writingFor = card;
  try {
    work();
  } finally {
    writingFor = null;
  }
}

// A field that is empty again is for the card on screen.
useContents.subscribe((all, before) => {
  for (const [threadId, { card, bound }] of Object.entries(useCards.getState())) {
    if (all[threadId] === before[threadId]) continue;
    const isTheirs = all[threadId]?.text === before[threadId]?.text || writingFor === bound;
    const next = isBlank(threadId) ? card?.id ?? null : isTheirs ? bound : null;
    if (next !== bound) change(threadId, { bound: next });
  }
});

/** Tells the composer of `threadId` what the card takes that is on screen; `null` for one that takes no text. */
export function useFieldCard(threadId: string, card: FieldCard | null, take: (text: string) => Promise<Taken>): void {
  const latest = useRef(take);
  latest.current = take;
  const { id, kind, allow, isForm = false } = card ?? {};
  useLayoutEffect(() => {
    if (id === undefined || kind === undefined) return undefined;
    const { bound } = stateOf(threadId);
    change(threadId, {
      card: { id, kind, allow: allow ?? null, isForm, take: (text) => latest.current(text) }, bound: isBlank(threadId) ? id : bound, answered: null,
    });
    return () => { if (stateOf(threadId).card?.id === id) change(threadId, { card: null, answered: null }); };
  }, [threadId, id, kind, allow, isForm]);
}

const cardIn = ({ card, bound, answered }: State): State['card'] => (card && card.id === bound && card.id !== answered ? card : null);

/** The card the user writes for now, whatever they write. */
export const writesFor = (threadId: string): string | null => cardIn(stateOf(threadId))?.id ?? null;

/** What has a picture, or goes to a member of a group, is a message, also while a card takes words. */
const isMessage = (threadId: string, { text, quotes, attachments, adding = 0 }: ComposerContent): boolean =>
  attachments.length > 0 || adding > 0 || getThread(threadId)?.channelId !== undefined && startsWithMention(withQuotes(quotes, text));

/** The card that gets what stands in the field of `threadId`; `null`: it is a message. */
export const fieldCard = (threadId: string): FieldCard | null => (isMessage(threadId, contentOf(threadId)) ? null : cardIn(stateOf(threadId)));
export function useCardOfField(threadId: string): FieldCard | null {
  const card = useCards((all) => cardIn(all[threadId] ?? NOTHING));
  const content = useComposerContent(threadId);
  return card && !isMessage(threadId, content) ? card : null;
}

/** The user wants to answer the card on screen in words: also with what already stands in the field. */
export function answerInField(threadId: string): void {
  const { card } = stateOf(threadId);
  if (card) change(threadId, { bound: card.id });
  composerField()?.focus();
}

/** The user picked a choice instead: a text in the field is a message again. */
export function setWordsAside(threadId: string): void {
  if (!isBlank(threadId)) change(threadId, { bound: null });
}

/** The text that stands in the field for the card `id`; `null` without one. */
export function wordsFor(threadId: string, id: string): string | null {
  const { text, quotes } = contentOf(threadId);
  return fieldCard(threadId)?.id === id && text.trim() !== '' ? withQuotes(quotes, text.trim()) : null;
}

/** Whether there is such a text. */
export function useHasWords(threadId: string, id: string): boolean {
  const has = (): boolean => wordsFor(threadId, id) !== null;
  useCards(has);
  return useContents(has);
}

/** An answer to the card on screen is on its way: what the user writes from now on is a message. Gives the way back for one that
 *  did not go out. */
export function noteAnswer(threadId: string): () => void {
  const id = stateOf(threadId).card?.id ?? null;
  change(threadId, { answered: id });
  return () => { if (stateOf(threadId).answered === id) change(threadId, { answered: null }); };
}

export const noteShownCard = (threadId: string, shown: string | null): void => change(threadId, { shown });
export const useShownCard = (threadId: string): string | null => useCards((all) => all[threadId]?.shown ?? null);

/** The cards of the chat on screen with an answer that did not go out: picked, or written in the card. */
export const useBegunCards = create<{ keys: readonly string[] }>(() => ({ keys: [] }));
export function useNoteBegun(key: string, isBegun: boolean): void {
  useEffect(() => {
    if (!isBegun) return undefined;
    useBegunCards.setState(({ keys }) => ({ keys: [...keys, key] }));
    return () => useBegunCards.setState(({ keys }) => ({ keys: keys.filter((k) => k !== key) }));
  }, [key, isBegun]);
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

/** The user pressed the button that says yes to the card `id`: a yes in the field has done its job. */
export function dropConsent(threadId: string, id: string): void {
  const { text, attachments } = contentOf(threadId);
  if (stateOf(threadId).bound === id && attachments.length === 0 && isConsent(text)) changeContent(threadId, { text: '', quotes: undefined });
}

/** "Yes" in the languages of unimux, without accents and signs. "No" is none: it is a yes in one of them and a no in the others. */
const YES = [
  'tak', 'ok', 'okej', 'okey', 'okay', 'oki', 'spoko', 'zgoda', 'zgadzam sie', 'zezwol', 'zezwalam', 'pozwalam', 'dobrze', 'dobra', 'jasne', 'pewnie', 'mozesz', 'dawaj', 'smialo', 'zatwierdz', 'zatwierdzam',
  'kontynuuj', 'potwierdzam', 'akceptuje', 'rob', 'rob to', 'zrob to', 'dzialaj', 'uruchom', 'uruchom to',
  'yes', 'y', 'yeah', 'yep', 'yup', 'sure', 'allow', 'approve', 'approved', 'fine', 'go', 'go ahead', 'go on', 'go for it', 'do it', 'run it', 'proceed', 'continue', 'accept', 'confirm',
  'ja', 'j', 'jo', 'klar', 'einverstanden', 'erlauben', 'in ordnung', 'mach', 'mach das', 'genehmigt', 'weiter', 'akzeptieren', 'bestatigen', 'fortfahren',
  'si', 's', 'vale', 'claro', 'permitir', 'adelante', 'de acuerdo', 'aprobar', 'continua', 'continuar', 'aceptar', 'acepto', 'confirmar', 'confirmo', 'hazlo',
  'oui', 'ouais', 'd accord', 'autoriser', 'bien sur', 'vas y', 'approuver', 'continuer', 'continuez', 'accepter', 'confirmer', 'fais le',
  'sim', 'pode', 'podes', 'esta bem', 'autorizar', 'aprovar', 't', 'aceitar', 'aceito', 'faz isso',
];
/** What may stand beside a yes and changes nothing about it. */
const POLITE = [
  'prosze', 'dzieki', 'dziekuje', 'please', 'thanks', 'thank you', 'bitte', 'danke', 'por favor', 'gracias', 'merci', 's il te plait', 's il vous plait', 'stp', 'svp', 'obrigado', 'obrigada',
];
/** Nothing but these, one after another. */
const madeOf = (phrases: readonly string[]): RegExp => new RegExp(`^(?:(?:${phrases.join('|')}) )+$`);
const ONLY_YES = madeOf([...YES, ...POLITE]);
const ONLY_POLITE = madeOf(POLITE);
/** Nobody says yes at greater length. */
const YES_LENGTH = 60;

/** Whether a text says nothing but yes, whatever it quotes. */
export function isConsent(text: string): boolean {
  const words = splitQuotes(text).text;
  const plain = words.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ł', 'l').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (plain !== '') return plain.length <= YES_LENGTH && ONLY_YES.test(`${plain} `) && !ONLY_POLITE.test(`${plain} `);
  // A thumb up or a check mark alone says it too.
  return /^[\s\u{1f44d}\u{1f44c}\u{2705}\u{2714}\u{fe0f}\u{1f3fb}-\u{1f3ff}!.]+$/u.test(words) && /[\u{1f44d}\u{1f44c}\u{2705}\u{2714}]/u.test(words);
}
