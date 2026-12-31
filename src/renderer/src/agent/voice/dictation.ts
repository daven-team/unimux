/**
 * Dictation into the field of a chat. `key`: the key of its composer, a thread or a draft. One at a time, and the text always goes
 * where it was begun: whoever leaves the chat ends it, and finds the text there.
 */
import type { Heard, VoiceFault } from '../../../../shared/voice';
import { tr } from '../../i18n';
import { toast } from '../../store';
import { appendToComposer, changeContent, contentOf, isAdding, isDraftKey } from '../composerContent';
import { composerFieldOf } from '../composerField';
import { fieldCard, writesFor, writing } from '../questionAnswer';
import { onBegun } from '../sendMessage';
import { chatWire } from '../wire';
import { NO_DICTATION, useDictation } from './dictationState';
import type { MicFault } from './io';
import { noteLevel, quietLevels } from './levels';
import { liveText, type LiveText } from './liveText';
import { MicError, openMic, type OpenMic } from './mic';
import { isComposerShown, prepareVoice } from './prepare';
import { stopReadAloud } from './readAloud';
import { noteVoice, useVoiceNote, type NoteWhy } from './voiceTrouble';
import { useVoice } from './voiceState';
import { spokenLanguage } from './voiceStatus';

/** The longest speech, whose rest the backend drops, and the longest wait for the first word: nobody's microphone stays open for hours. */
const LONGEST_MS = 5 * 60_000;
const WARN_MS = 15_000;
const TICK_MS = 250;

interface Run {
  /** A draft may become a thread meanwhile. */
  key: string;
  /** What the user writes for (`writesFor`) when they begin to speak. */
  card: string | null;
  session: number | null;
  mic: OpenMic | null;
  /** When the microphone was there, and when the first word came. */
  began: number;
  spoke: number | null;
  /** The words in the field while they are said. */
  words: LiveText;
  timer?: ReturnType<typeof setInterval>;
  /** What ended it before the user did. */
  fault: NoteWhy | null;
}
let run: Run | null = null;

/** Ends everything of a dictation but its text. */
function end(mine: Run): void {
  clearInterval(mine.timer);
  mine.mic?.close();
  if (mine.session !== null) void window.mc.voice.close(mine.session);
  mine.session = null;
  if (run !== mine) return;
  run = null;
  useVoice.setState({ dictation: null });
}

function tick(mine: Run): void {
  if (!isComposerShown(mine.key)) return void finishDictation(mine.key, 'write');
  const now = performance.now();
  const left = LONGEST_MS - (now - (mine.spoke ?? mine.began));
  if (left <= 0) return void finishDictation(mine.key, 'write');
  useDictation.setState({ seconds: Math.floor((now - mine.began) / 1000), secondsLeft: left <= WARN_MS ? Math.ceil(left / 1000) : null });
}

/** The window is hidden: nothing is heard any more, but the backend still has the text of what was said before. */
function onHidden(mine: Run): void {
  mine.mic?.close();
  if (useDictation.getState().phase === 'writing') {
    // The last sound was refused a moment before we heard why.
    if (mine.fault === 'gone') mine.fault = 'hidden';
    return;
  }
  mine.fault = 'hidden';
  void finishDictation(mine.key, 'write');
}

/** The first message of a draft went out while its user dictates, by a click on an example: they go on in the thread it became. */
function onThread(key: string, threadId: string): void {
  if (run?.key !== key) return;
  run.key = threadId;
  useVoice.setState({ dictation: threadId });
}

/** What ends without us: the window is hidden, or the engine is gone. */
let isListening = false;
function listen(): void {
  if (isListening) return;
  isListening = true;
  onBegun(onThread);
  window.mc.on('voice:ended', (session, why) => {
    const mine = run;
    if (!mine || mine.session !== session) return;
    if (why === 'hidden') return onHidden(mine);
    mine.session = null;
    end(mine);
    noteVoice({ key: mine.key, why });
  });
}

/** The engine ends every guess like a sentence, also in the middle of one. */
const unfinished = (words: string): string => words.trim().replace(/[.,;:!?\u2026]+$/, '');

function onHeard(mine: Run, { speechMs, live }: Heard): void {
  if (speechMs > 0) mine.spoke ??= performance.now() - speechMs;
  // The last ones may come after the text that counts was asked for.
  if (live !== undefined && run === mine && useDictation.getState().phase === 'recording') mine.words.show(unfinished(live));
}

function onLevel(rms: number): void {
  noteLevel(rms);
  // Somebody turned the microphone on after all.
  if (rms > 0.001 && useVoiceNote.getState().note?.why === 'micSilent') noteVoice(null);
}

function onFault(mine: Run, why: MicFault | VoiceFault): void {
  if (run !== mine || !mine.mic) return;
  if (why === 'micSilent') return noteVoice({ key: mine.key, why, name: mine.mic.label });
  mine.fault ??= why;
  void finishDictation(mine.key, 'write');
}

async function begin(key: string): Promise<void> {
  if (isTaken(key)) return;
  // The microphone would hear it.
  await stopReadAloud();
  if (!await prepareVoice('dictation', key) || isTaken(key)) return;
  listen();
  const card = writesFor(key);
  const mine: Run = { key, card, session: null, mic: null, began: 0, spoke: null, words: liveText(() => mine.key, card), fault: null };
  quietLevels();
  run = mine;
  useDictation.setState(NO_DICTATION, true);
  useVoice.setState({ dictation: key });
  // The button that was pressed is gone; Enter and Esc belong to the field.
  composerFieldOf(key)?.focus();
  const opened = await window.mc.voice.open('dictation', spokenLanguage()).catch(() => ({ ok: false, fault: 'engine' }) as const);
  if (!opened.ok) {
    if (run !== mine) return;
    end(mine);
    // Only a window that is hidden by now gets no session.
    return noteVoice({ key: mine.key, why: opened.fault === 'gone' ? 'hidden' : opened.fault });
  }
  mine.session = opened.session;
  if (run !== mine) return end(mine);
  try {
    mine.mic = await openMic(opened.session, { level: onLevel, heard: (heard) => onHeard(mine, heard), fault: (why) => onFault(mine, why) });
  } catch (error) {
    const isWanted = run === mine;
    end(mine);
    if (isWanted) noteVoice({ key: mine.key, why: error instanceof MicError ? error.why : 'engine' });
    return;
  }
  if (run !== mine) return end(mine);
  mine.began = performance.now();
  mine.timer = setInterval(() => tick(mine), TICK_MS);
  useDictation.setState({ phase: 'recording' });
}

/** Whether the voice is in use, and says so. */
function isTaken(key: string): boolean {
  const { talk, dictation } = useVoice.getState();
  if (talk !== null) toast(tr('Najpierw zakończ rozmowę głosową.'));
  else if (dictation !== null && dictation !== key) toast(tr('Najpierw zakończ dyktowanie.'));
  return talk !== null || dictation !== null;
}

export function startDictation(key: string): void {
  void begin(key);
}

/** A permission, a plan or the form of a program waits for the user: what they said is written and goes nowhere by itself. */
function isDecisionOpen(key: string): boolean {
  const card = fieldCard(key);
  if (card && (card.kind === 'permission' || card.isForm)) return true;
  return !isDraftKey(key) && [...chatWire().store(key).get().entries.values()].some((entry) => entry.kind === 'approval' && entry.outcome === null);
}

/** Before the microphone is there nothing was said. */
function endUnheard(mine: Run, how: 'write' | 'send'): void {
  const { key, fault } = mine;
  const now = contentOf(key);
  // Enter in an empty field has nothing to send, and the user still wants to speak.
  if (how === 'send' && !now.text.trim() && now.attachments.length === 0 && !isAdding(now)) return;
  cancelDictation(key);
  if (fault) noteVoice({ key, why: fault });
  else if (how === 'send') changeContent(key, { goes: true });
}

/** `write`: the text goes to the caret. `send`: the message goes out too. */
export async function finishDictation(begunIn: string, how: 'write' | 'send'): Promise<void> {
  const mine = run;
  if (!mine || mine.key !== begunIn || useDictation.getState().phase === 'writing') return;
  const { mic, session } = mine;
  if (!mic || session === null) return endUnheard(mine, how);
  clearInterval(mine.timer);
  useDictation.setState({ phase: 'writing', secondsLeft: null });
  await mic.drain();
  mic.close();
  const hear = () => window.mc.voice.hear(session, spokenLanguage()).catch(() => ({ ok: false, fault: 'engine' }) as const);
  let heard = await hear();
  if (!heard.ok && heard.fault === 'engine') {
    // It starts again and may still have what was said last.
    mine.fault ??= 'engine';
    heard = await hear();
  }
  if (run !== mine) return;
  const { key } = mine;
  if (!heard.ok) mine.fault ??= heard.fault;
  const text = heard.ok ? heard.text.trim() : '';
  const isDoubtful = heard.ok && heard.isDoubtful === true;
  const isShown = isComposerShown(key);
  const goes = how === 'send' && text !== '' && !isDoubtful && mine.fault === null && isShown && !isDecisionOpen(key);
  // Behind another page the caret stays where the user is now.
  if (text && (isShown || mine.words.isThere())) mine.words.finish(text);
  else if (text) writing(mine.card, () => appendToComposer(key, text));
  // Without the text that counts, the words that are there are still better than none.
  else if (heard.ok) mine.words.drop();
  end(mine);
  // The button that ended it is gone.
  if (isShown) composerFieldOf(key)?.focus();
  if (mine.fault) noteVoice({ key, why: mine.fault });
  else if (!text || isDoubtful) noteVoice({ key, why: text ? 'doubtful' : 'noWords' });
  else if (useVoiceNote.getState().note?.key === key) noteVoice(null);
  if (goes) changeContent(key, { goes: true });
}

export function cancelDictation(key: string): void {
  if (run?.key !== key) return;
  noteVoice(null);
  run.words.drop();
  end(run);
}
