/**
 * Dictation into the field of a chat. `key`: the key of its composer, a thread or a draft. One at a time, and the text always goes
 * where it was begun: whoever leaves the chat ends it, and finds the text there.
 */
import type { Heard, VoiceFault } from '../../../../shared/voice';
import { tr } from '../../i18n';
import { toast } from '../../store';
import { appendToComposer, changeContent, isDraftKey } from '../composerContent';
import { composerFieldOf } from '../composerField';
import { insertInto } from '../composerInsert';
import { fieldCard, writesFor, writing } from '../questionAnswer';
import { chatWire } from '../wire';
import { BARS, levelOf, NO_DICTATION, useDictation } from './dictationState';
import type { MicFault } from './io';
import { MicError, openMic, type OpenMic } from './mic';
import { isComposerShown, prepareVoice } from './prepare';
import { noteVoice, useVoiceNote } from './voiceTrouble';
import { useVoice } from './voiceState';

/** The longest speech; the backend drops what comes after it. */
const LONGEST_MS = 5 * 60_000;
const WARN_MS = 15_000;
const TICK_MS = 250;

interface Run {
  key: string;
  /** What the user writes for (`writesFor`) when they begin to speak. */
  card: string | null;
  session: number | null;
  mic: OpenMic | null;
  /** When the microphone was there, and when the first word came. */
  began: number;
  spoke: number | null;
  timer?: ReturnType<typeof setInterval>;
  /** What ended it before the user did. */
  fault: MicFault | VoiceFault | null;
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
  const left = mine.spoke === null ? LONGEST_MS : LONGEST_MS - (now - mine.spoke);
  if (left <= 0) return void finishDictation(mine.key, 'write');
  useDictation.setState({ seconds: Math.floor((now - mine.began) / 1000), secondsLeft: left <= WARN_MS ? Math.ceil(left / 1000) : null });
}

/** A session that ended without us: its window was hidden, or the engine is gone. */
let isListening = false;
function listen(): void {
  if (isListening) return;
  isListening = true;
  window.mc.on('voice:ended', (session, why) => {
    const mine = run;
    if (!mine || mine.session !== session) return;
    mine.session = null;
    end(mine);
    noteVoice({ key: mine.key, why });
  });
}

function onHeard(mine: Run, { speechMs }: Heard): void {
  if (speechMs > 0) mine.spoke ??= performance.now() - speechMs;
}

function onLevel(rms: number): void {
  useDictation.setState(({ levels }) => ({ levels: [...levels.slice(1 - BARS), levelOf(rms)] }));
  // Somebody turned the microphone on after all.
  if (rms > 0.001 && useVoiceNote.getState().note?.why === 'micSilent') noteVoice(null);
}

function onFault(mine: Run, why: MicFault | VoiceFault): void {
  if (run !== mine || !mine.mic) return;
  if (why === 'micSilent') return noteVoice({ key: mine.key, why, name: mine.mic.label });
  mine.fault = why;
  void finishDictation(mine.key, 'write');
}

async function begin(key: string): Promise<void> {
  if (isTaken(key) || !await prepareVoice('dictation', key) || isTaken(key)) return;
  listen();
  const mine: Run = { key, card: writesFor(key), session: null, mic: null, began: 0, spoke: null, fault: null };
  run = mine;
  useDictation.setState(NO_DICTATION, true);
  useVoice.setState({ dictation: key });
  // The button that was pressed is gone; Enter and Esc belong to the field.
  composerFieldOf(key)?.focus();
  const opened = await window.mc.voice.open('dictation').catch(() => ({ ok: false, fault: 'engine' }) as const);
  if (!opened.ok) {
    if (run !== mine) return;
    end(mine);
    return noteVoice({ key, why: opened.fault });
  }
  mine.session = opened.session;
  if (run !== mine) return end(mine);
  try {
    mine.mic = await openMic(opened.session, { level: onLevel, heard: (heard) => onHeard(mine, heard), fault: (why) => onFault(mine, why) });
  } catch (error) {
    const isWanted = run === mine;
    end(mine);
    if (isWanted) noteVoice({ key, why: error instanceof MicError ? error.why : 'engine' });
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

/** `write`: the text goes to the caret. `send`: the message goes out too. */
export async function finishDictation(key: string, how: 'write' | 'send'): Promise<void> {
  const mine = run;
  if (!mine || mine.key !== key || useDictation.getState().phase === 'writing') return;
  const { mic, session } = mine;
  // Nothing was said before the microphone was there.
  if (!mic || session === null) return cancelDictation(key);
  clearInterval(mine.timer);
  useDictation.setState({ phase: 'writing', secondsLeft: null });
  await mic.drain();
  mic.close();
  const hear = () => window.mc.voice.hear(session).catch(() => ({ ok: false, fault: 'engine' }) as const);
  let heard = await hear();
  if (!heard.ok && heard.fault === 'engine') {
    // It starts again and may still have what was said last.
    mine.fault ??= 'engine';
    heard = await hear();
  }
  if (run !== mine) return;
  if (!heard.ok) mine.fault ??= heard.fault;
  const text = heard.ok ? heard.text.trim() : '';
  const isShown = isComposerShown(key);
  const goes = how === 'send' && text !== '' && mine.fault === null && isShown && !isDecisionOpen(key);
  // Behind another page the caret stays where the user is now.
  if (text && isShown) insertInto(key, text, mine.card);
  else if (text) writing(mine.card, () => appendToComposer(key, text));
  end(mine);
  // The button that ended it is gone.
  if (!text && isShown) composerFieldOf(key)?.focus();
  if (mine.fault) noteVoice({ key, why: mine.fault });
  else if (!text) noteVoice({ key, why: 'noWords' });
  else if (useVoiceNote.getState().note?.key === key) noteVoice(null);
  if (goes) changeContent(key, { goes: true });
}

export function cancelDictation(key: string): void {
  if (run?.key !== key) return;
  noteVoice(null);
  end(run);
}
