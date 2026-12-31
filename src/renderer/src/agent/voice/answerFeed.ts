/** What an agent answers, as parts to read aloud: from the messages it began after the user spoke, never from its thoughts, commands
 *  or tools. In the chat on the screen they come sentence by sentence, elsewhere message by message, as the texts do. */
import type { Language } from '../../../../shared/languages';
import type { MessageKey } from '../../../../shared/i18n';
import { firstWords, fitsPart, guessLanguage, mostBehind, spokenPieces, type SpokenNote, type SpokenPiece } from '../../../../shared/spokenText';
import type { Entry, ThreadModel } from '../threadModel';

/** A part to say. `key`: a sentence of unimux, in the language of the answer. */
export type SpokenPart = { language: Language } & ({ text: string } | { key: MessageKey });

export const NOTES = {
  code: 'Kod jest na czacie.', table: 'Tabela jest na czacie.', rest: 'Resztę przeczytasz na czacie.',
} as const satisfies Record<SpokenNote, MessageKey>;

/** Marks in a text that streams what this window never got (`threadModel.ts`): the whole text comes with the end of the message. */
const GAP = '\n\n[...]\n\n';

export interface AnswerFeed {
  /** The next part, or null when there is none yet. `isFirst`: the voice waits for it, so it is short. */
  next(isFirst: boolean): SpokenPart | null;
  /** From now on: what begins later is read, and nothing of before. `since`: from this time on. */
  begin(since?: number): void;
  /** Nothing of before is read any more, only what begins now. */
  skip(): void;
  /** Nothing more is read until `begin`. */
  silence(): void;
  /** The language of what was read last. */
  language(): Language;
}

export type Message = Extract<Entry, { kind: 'item' }>;

/** `otherwise`: the language of an answer that does not tell it. `only`: this one message and nothing else, and all of it, at once. */
export function createAnswerFeed(read: () => ThreadModel | null, otherwise: () => Language, only?: () => Message): AnswerFeed {
  let since = Infinity;
  /** The message that is read, and how many of its pieces were. */
  let current: { id: string; taken: number } | null = null;
  /** The end of a sentence whose first words were said. */
  let rest: { text: string; language: Language } | null = null;
  /** How long the part of before is. */
  let before = 0;
  let said = new Set<SpokenNote>();
  let spoken: Language | null = null;
  let cached: { entry: Entry; pieces: SpokenPiece[] } | null = null;

  function piecesOf(entry: Message): readonly SpokenPiece[] {
    if (cached?.entry === entry) return cached.pieces;
    const { item } = entry;
    const text = item.kind === 'agentMessage' ? item.text : '';
    const isWhole = item.endedAt !== null || !entry.streaming;
    cached = { entry, pieces: spokenPieces(isWhole ? text : text.split(GAP, 1)[0], isWhole, only && Infinity) };
    return cached.pieces;
  }

  /** The messages after the one that is read, that one first. */
  function messages(): Message[] {
    if (only) return [only()];
    const model = read();
    if (!model || since === Infinity) return [];
    const found: Message[] = [];
    // The newest ones stand at the end.
    for (let i = model.order.length - 1; i >= 0; i--) {
      const entry = model.entries.get(model.order[i]);
      if (entry?.kind !== 'item' || entry.item.kind !== 'agentMessage') continue;
      if (entry.item.startedAt < since) break;
      found.unshift(entry);
      if (entry.item.id === current?.id) break;
    }
    return found;
  }

  const isUnread = (piece: SpokenPiece): boolean => 'text' in piece || !said.has(piece.note);
  const hasNews = (entry: Message, taken: number): boolean => piecesOf(entry).slice(taken).some(isUnread);

  function choose(): Message | null {
    const found = messages();
    const own = found.find(({ item }) => item.id === current?.id);
    // What was begun is read to its end. Of those that wait only the newest is, so that the voice never lags behind the work.
    if (own && hasNews(own, current!.taken)) return own;
    const next = found.filter((entry) => entry !== own).reverse().find((entry) => hasNews(entry, 0));
    if (!next) return null;
    current = { id: next.item.id, taken: 0 };
    return next;
  }

  const languageOf = (text: string, entry: Message): Language =>
    guessLanguage(text) ?? guessLanguage(entry.item.kind === 'agentMessage' ? entry.item.text : '') ?? otherwise();

  function start(at: number): void {
    since = at;
    current = null;
    rest = null;
  }

  return {
    next(isFirst) {
      if (rest) {
        const part = rest;
        rest = null;
        before = part.text.length;
        return part;
      }
      const entry = choose();
      if (!entry || !current) return null;
      const pieces = piecesOf(entry);
      while (current.taken < pieces.length && !isUnread(pieces[current.taken])) current.taken++;
      const first = pieces[current.taken++];
      if ('note' in first) {
        said.add(first.note);
        before = NOTES[first.note].length;
        return { key: NOTES[first.note], language: spoken = languageOf('', entry) };
      }
      const language = spoken = languageOf(first.text, entry);
      const most = mostBehind(before);
      const [head, tail] = isFirst || first.text.length > most ? firstWords(first.text) : [first.text];
      before = head.length;
      if (tail !== undefined) {
        rest = { text: tail, language };
        return { text: head, language };
      }
      let text = head;
      for (; current.taken < pieces.length; current.taken++) {
        const piece = pieces[current.taken];
        if (!('text' in piece) || !fitsPart(text.length, piece.text.length, isFirst, most) || languageOf(piece.text, entry) !== language) break;
        text += ` ${piece.text}`;
      }
      before = text.length;
      return { text, language };
    },
    begin(at = Date.now()) {
      start(at);
      said = new Set();
    },
    skip() {
      if (since !== Infinity) start(Date.now());
    },
    silence: () => start(Infinity),
    language: () => spoken ?? otherwise(),
  };
}
