/** Reads parts aloud, one after another: the next one is made while the one before it plays. */
import type { VoiceFault, VoiceResult, VoiceSound } from '../../../../shared/voice';
import type { SpokenPart } from './answerFeed';
import type { Player } from './io';

/** How many parts there are at once: the one that plays and the one behind it. */
const AT_ONCE = 2;
/** What was read is known for this long. */
const KEPT_MS = 10_000;
/** The reading is over when nothing followed for this long: until then a sentence that streams is on its way. */
const REST_MS = 700;
/** What was read reaches the microphone this much later. */
const ECHO_LAG_MS = 300;
/** A speech that begins this long after a part ended has nothing of it. Longer than the rest: the echo of a short last word is told
 *  only when the reading is over. */
const CLEAR_MS = REST_MS + ECHO_LAG_MS;

export interface ReaderDeps {
  player: Player;
  /** Makes the sound of a part. */
  say(text: string, part: SpokenPart, isFirst: boolean): Promise<VoiceResult<VoiceSound>>;
  /** The words of a part. */
  wordsOf(part: SpokenPart): Promise<string>;
  /** The next part of the answer, or null. */
  next(isFirst: boolean): SpokenPart | null;
  onReading(isReading: boolean): void;
  onFault(fault: VoiceFault): void;
}

export interface Reader {
  /** There may be something new to read. */
  look(): void;
  /** Says this before the answer goes on. */
  tell(parts: readonly SpokenPart[]): void;
  drop(): void;
  /** Stands still while the user speaks, and goes on. */
  hold(): void;
  goOn(): void;
  /** What the loudspeaker may have put into a speech that began at `at`. */
  overheard(at: number): string[];
  close(): void;
}

interface Said {
  text: string;
  addedAt: number;
  /** Infinity until it was played. */
  endedAt: number;
}

export function createReader({ player, say, wordsOf, next, onReading, onFault }: ReaderDeps): Reader {
  let told: SpokenPart[] = [];
  /** Another one: what is made or played belongs to an answer that is not wanted any more. */
  let run = 0;
  let isMaking = false;
  let waiting = 0;
  let isReading = false;
  let isClosed = false;
  let said: Said[] = [];
  let resting: ReturnType<typeof setTimeout> | undefined;
  /** Since when it stands still. */
  let heldAt: number | null = null;

  function note(is: boolean): void {
    clearTimeout(resting);
    resting = undefined;
    if (is === isReading) return;
    isReading = is;
    onReading(is);
  }

  /** The sound of a part. Nobody but us drops one, so an engine that broke down, or a session that gave way to another one, is asked
   *  once more. */
  async function made(text: string, part: SpokenPart, isFirst: boolean, mine: number): Promise<VoiceResult<VoiceSound>> {
    const answer = await say(text, part, isFirst);
    if (answer.ok || mine !== run || !['engine', 'gone', 'cancelled'].includes(answer.fault)) return answer;
    return say(text, part, isFirst);
  }

  async function make(part: SpokenPart, isFirst: boolean): Promise<void> {
    const mine = run;
    isMaking = true;
    note(true);
    const text = await wordsOf(part);
    const answer = mine === run ? await made(text, part, isFirst, mine) : null;
    if (mine !== run || !answer) return;
    isMaking = false;
    if (answer.ok) {
      const mark: Said = { text, addedAt: Date.now(), endedAt: Infinity };
      said = [...said.filter(({ endedAt }) => endedAt > Date.now() - KEPT_MS), mark];
      waiting++;
      void player.add(answer).then(() => {
        mark.endedAt = Math.min(mark.endedAt, Date.now());
        if (mine !== run) return;
        waiting--;
        look();
      });
    } else if (answer.fault !== 'cancelled') {
      drop();
      return onFault(answer.fault);
    }
    look();
  }

  function look(): void {
    if (isClosed || isMaking || waiting >= AT_ONCE) return;
    const isFirst = waiting === 0;
    const part = told.shift() ?? next(isFirst);
    if (part) return void make(part, isFirst);
    if (isFirst && isReading) resting ??= setTimeout(() => note(false), REST_MS);
  }

  /** What was played, and the part that plays: those behind it are only made, and so is one that came while it stands still. */
  const heardOf = (): Said[] => {
    const playing = said.findIndex(({ endedAt }) => endedAt === Infinity);
    if (playing < 0) return said;
    return said.slice(0, heldAt !== null && said[playing].addedAt >= heldAt ? playing : playing + 1);
  };

  /** When the last sound of a part was heard. */
  const endOf = ({ endedAt }: Said): number => (endedAt === Infinity && heldAt !== null ? heldAt : endedAt);

  function drop(): void {
    run++;
    said = heardOf();
    for (const part of said) part.endedAt = Math.min(endOf(part), Date.now());
    told = [];
    isMaking = false;
    waiting = 0;
    player.stop();
    note(false);
  }

  return {
    look,
    tell(parts) {
      told.push(...parts);
      look();
    },
    drop,
    hold() {
      heldAt ??= Date.now();
      player.pause();
    },
    goOn() {
      heldAt = null;
      player.resume();
    },
    overheard: (at) => heardOf().filter((part) => endOf(part) >= at - CLEAR_MS).map(({ text }) => text),
    close() {
      isClosed = true;
      drop();
    },
  };
}
