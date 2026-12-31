/** Reads one message of a chat aloud: `readAloud.ts` is what others call. One at a time in the whole window. */
import { lineAt, linesOf, spokenPieces } from '../../../../shared/spokenText';
import type { VoiceFault, VoiceSound } from '../../../../shared/voice';
import { chosenLanguage, tr } from '../../i18n';
import { toast } from '../../store';
import { isThreadInFront } from '../agentUi';
import { composerField, composerFieldOf } from '../composerField';
import { getThread } from '../threadIndex';
import { chatWire } from '../wire';
import { createAnswerFeed, type Message } from './answerFeed';
import { barBox } from './barPlace';
import { noteLevel, quietLevels, STEP_MS } from './levels';
import { openPlayer } from './player';
import { isComposerShown, prepareVoice } from './prepare';
import { NO_READING, useReading, type ReadMessage } from './readAloud';
import { createReader } from './reader';
import { isTaken, otherLanguage, speakerOf, wordsOf } from './speaking';
import { isComing, useVoiceStatus } from './voiceStatus';
import { noteVoice, useVoiceNote } from './voiceTrouble';
import { faultWords, megabytes } from './voiceWords';

const BROKEN = { ok: false, fault: 'engine' } as const;

/** What `readAloud.ts` loads. */
export interface MessageReader {
  read(message: ReadMessage): Promise<void>;
  stop(): Promise<unknown>;
  pause(isPaused: boolean): void;
}

interface Run {
  pause(isPaused: boolean): void;
  end(): void;
}
let now: Run | null = null;
/** Another one with every start and every stop. */
let round = 0;
/** The session of before is closed. */
let free: Promise<unknown> = Promise.resolve();

/** How loud a sound is behind this second of it. */
export function loudness({ pcm, rate }: VoiceSound, seconds: number): number {
  const samples = Math.floor(pcm.byteLength / 2);
  const from = Math.min(samples, Math.max(0, Math.floor(seconds * rate)));
  const to = Math.min(samples, from + Math.round(rate * STEP_MS / 1000));
  const bytes = new DataView(pcm.buffer, pcm.byteOffset, samples * 2);
  let sum = 0;
  for (let i = from; i < to; i++) sum += (bytes.getInt16(i * 2, true) / 32768) ** 2;
  return to > from ? Math.sqrt(sum / (to - from)) : 0;
}

const secondsOf = ({ pcm, rate }: VoiceSound): number => pcm.byteLength / 2 / rate;

/** Where the user can see it: at the field of the chat, or over the page they are on. An old chat may have no field. */
function tell(threadId: string, why: VoiceFault, bytes?: number): void {
  if (why === 'cancelled') return;
  if (composerFieldOf(threadId) && isComposerShown(threadId)) return noteVoice({ key: threadId, why, use: 'read', bytes });
  const { key, params } = faultWords(why, { size: bytes ? megabytes(bytes, chosenLanguage()) : '' });
  toast(tr(key, params), 'error');
}

/** Loads the voice. The field of the chat says how far that is and what went wrong; without one it is said here. */
async function prepare(threadId: string): Promise<boolean> {
  if (composerFieldOf(threadId)) return prepareVoice('read', threadId);
  const late = setTimeout(() => {
    if (useVoiceStatus.getState().status?.packs.some(isComing)) toast(tr('Pobieram głos. Czytanie zacznie się, gdy będzie gotowy.'));
  }, 1000);
  const isReady = await prepareVoice('read', threadId, isThreadInFront);
  clearTimeout(late);
  const { note } = useVoiceNote.getState();
  if (!isReady && note?.key === threadId) {
    noteVoice(null);
    tell(threadId, note.why as VoiceFault, note.bytes);
  }
  return isReady;
}

function find({ threadId, itemId }: ReadMessage): Message | null {
  const entry = chatWire().store(threadId).get().entries.get(itemId);
  return entry?.kind === 'item' && entry.item.kind === 'agentMessage' ? entry : null;
}
const isStreaming = ({ item, streaming }: Message): boolean => streaming && item.endedAt === null;

export function stop(): Promise<unknown> {
  round++;
  now?.end();
  return free;
}

export const pause = (isPaused: boolean): void => now?.pause(isPaused);

export async function read(message: ReadMessage): Promise<void> {
  await stop();
  const mine = ++round;
  const first = find(message);
  if (!first || isTaken()) return;
  const text = first.item.kind === 'agentMessage' ? first.item.text : '';
  if (!isStreaming(first) && spokenPieces(text, true).length === 0) return toast(tr('W tej wiadomości nie ma nic do przeczytania.'));
  if (!await prepare(message.threadId) || mine !== round || isTaken()) return;
  now = start(message, first);
}

function start(message: ReadMessage, first: Message): Run {
  const { threadId } = message;
  const agentRef = getThread(threadId)?.agentRef ?? '';
  let session: number | null = null;
  let isOver = false;
  let isReading = false;
  /** The message as it was last: a chat that is left lets go of its messages. */
  let kept = first;
  const look = (): Message => (kept = find(message) ?? kept);
  /** The lines of every sound that waits or plays. */
  const lines = new WeakMap<VoiceSound, string[]>();

  const player = openPlayer((sound, seconds) => {
    noteLevel(loudness(sound, seconds));
    const line = lineAt(lines.get(sound) ?? [], seconds / secondsOf(sound));
    if (line !== useReading.getState().line) useReading.setState({ line });
  });
  const feed = createAnswerFeed(() => null, otherLanguage, look);
  const reader = createReader({
    player,
    next: (isFirst) => feed.next(isFirst),
    wordsOf,
    async say(text, { language }) {
      if (session === null) return { ok: false, fault: 'cancelled' };
      const speaker = speakerOf(agentRef);
      const answer = await window.mc.voice.say(session, { text, language, ...speaker && { speaker } }).catch(() => BROKEN);
      if (answer.ok) lines.set(answer, linesOf(text));
      return answer;
    },
    onReading(is) {
      isReading = is;
      if (!is && !isStreaming(look())) end();
    },
    onFault(fault) {
      end();
      tell(threadId, fault);
    },
  });

  /** More of a message that is still written may be there, or its end. */
  function onChange(): void {
    reader.look();
    if (!isOver && !isReading && session !== null && !isStreaming(look())) end();
  }

  function end(): void {
    if (isOver) return;
    isOver = true;
    for (const off of stops) off();
    if (now === run) now = null;
    reader.close();
    player.close();
    quietLevels();
    if (session !== null) free = window.mc.voice.close(session).catch(() => undefined);
    session = null;
    const { activeElement } = document;
    useReading.setState(NO_READING, true);
    // The button that had the focus goes, in the bar and at the message.
    if (barBox().contains(activeElement) || activeElement?.closest('.chat-row__read')) composerField()?.focus();
  }

  async function open(): Promise<void> {
    const answer = await window.mc.voice.open('read', 'auto').catch(() => BROKEN);
    if (isOver) return answer.ok ? window.mc.voice.close(answer.session).catch(() => undefined) : undefined;
    if (!answer.ok) {
      end();
      // Only a window that is hidden by now gets no session.
      return answer.fault === 'gone' ? undefined : tell(threadId, answer.fault);
    }
    ({ session } = answer);
    onChange();
  }

  /** Where Esc has a use of its own, and every handler that used it has said so by now. */
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return;
    if (e.target instanceof Element && e.target.closest('.xterm, [data-ui-own-escape]')) return;
    e.preventDefault();
    void stop();
  };
  window.addEventListener('keydown', onKey);

  const stops = [
    () => window.removeEventListener('keydown', onKey),
    chatWire().store(threadId).subscribe(onChange),
    window.mc.on('voice:ended', (ended, why) => {
      if (ended !== session) return;
      session = null;
      end();
      if (why === 'engine') tell(threadId, why);
    }),
  ];
  const run: Run = {
    pause(isPaused) {
      if (isPaused) reader.hold();
      else reader.goOn();
      quietLevels();
      useReading.setState({ isPaused });
    },
    end,
  };
  quietLevels();
  useReading.setState({ message, agentRef, isPaused: false, line: '' });
  free = open();
  return run;
}
