// The spoken conversation as a state machine: what each event makes of it, and what has to be done then. Pure, no I/O; the page
// runs it (`agent/voice/conversation.ts`).
//
// Every speech of the user has a number (`turn`). What comes late for an earlier one is dropped.
import type { Life } from './agentFaces';
import { isEcho, saysSomething } from './spokenText';
import type { Heard, TalkMode, VoiceFault } from './voice';

/** What waits for the user. `decide`: a permission, a plan, the trust in a folder or the form of a program, which no spoken word
 *  answers. `elsewhere`: a question whose card is not on the screen, or that is answered in another way. `answer`: a question on the
 *  screen, whose answer may be spoken. `told`: a question the agent does not wait for. */
export type AskKind = 'decide' | 'elsewhere' | 'answer' | 'told';
/** `id`: another one is another question. */
export interface Ask { kind: AskKind; id: string }

/** `hearing`: the user speaks. `closing`: they let the key go a moment ago. `writing`: the words are being recognised. */
export type Ear = 'off' | 'hearing' | 'closing' | 'writing';

/** What ends the microphone. */
export type MicEnd = 'micDenied' | 'micNone' | 'micBusy' | 'micGone';
export type TalkFault = MicEnd | VoiceFault;
/** `noWords`: nothing was understood. `micSilent`: the microphone gives no sound. `engine`: the voice broke down once and goes on.
 *  `notSent`: the message did not go out and stands in its field. `doubtful`: so does what may have been heard wrong. */
export type TalkHint = 'noWords' | 'micSilent' | 'engine' | 'notSent' | 'doubtful';

export interface TalkState {
  mode: TalkMode;
  pauseMs: number;
  /** There is a session. */
  isOpen: boolean;
  turn: number;
  ear: Ear;
  /** The microphone gave sound for this speech: only then the user is told to speak. */
  isLive: boolean;
  /** The speech holds what was said before, too: letting the key go at once does not throw it away. */
  hasSound: boolean;
  /** Something came up in the middle of the speech: its words go into the field, not to the agent. */
  isCut: boolean;
  speechMs: number;
  isMuted: boolean;
  /** Something is read, or held while the user speaks. */
  isReading: boolean;
  isWorking: boolean;
  ask: Ask | null;
  /** What waits came up while the user spoke, and they did not hear of it. */
  isAskNew: boolean;
  hint: TalkHint | null;
  /** The conversation stopped; the user can begin again. */
  fault: TalkFault | null;
  /** How often in a row the engine broke down. */
  breaks: number;
}

export type TalkEvent =
  | { type: 'opened' }
  /** The button or the key. `ms`: how long it was held. */
  | { type: 'down' }
  | { type: 'up'; ms: number }
  /** A moment after `up`. */
  | { type: 'tail'; turn: number }
  /** The first sound since the microphone opened. */
  | { type: 'sound' }
  | { type: 'heard'; heard: Heard }
  /** The words of a speech; `read`: what was read aloud over it or right before it, and so may be what the microphone heard.
   *  `isDoubtful`: they may well be wrong. */
  | { type: 'text'; turn: number; text: string; read: readonly string[]; isDoubtful?: true }
  | { type: 'unheard'; turn: number; fault: VoiceFault }
  | { type: 'mic'; why: MicEnd | 'micSilent' | VoiceFault }
  /** The voice that reads broke down, also at its second try, or the session is gone. */
  | { type: 'broken'; fault: VoiceFault }
  | { type: 'reading'; isReading: boolean }
  | { type: 'work'; isWorking: boolean }
  | { type: 'ask'; ask: Ask | null }
  | { type: 'notSent' }
  | { type: 'stop' }
  | { type: 'mute'; isMuted: boolean }
  /** Another way of speaking, key or microphone. */
  | { type: 'mode'; mode: TalkMode }
  | { type: 'pause'; pauseMs: number }
  | { type: 'retry' };

export type TalkEffect =
  /** `warm`: nothing is heard, but the next press loses no word. */
  | { do: 'mic'; how: 'on' | 'warm' | 'off' }
  /** `drop`: nothing of before is read any more. `quiet`: nothing at all until the user has spoken again. */
  | { do: 'hold' | 'goOn' | 'drop' | 'quiet' }
  | { do: 'forget' }
  | { do: 'tail'; turn: number }
  | { do: 'hear'; turn: number }
  /** To the agent, or to the question the user spoke to. */
  | { do: 'send'; text: string }
  /** Into the field. `isReply`: still for the question the user spoke to, once they send it. */
  | { do: 'keep'; text: string; isReply?: true }
  | { do: 'begin' }
  /** Says what waits for the user. */
  | { do: 'tell'; ask: Ask }
  | { do: 'interrupt' }
  /** Another session: the key and the microphone belong to it. */
  | { do: 'reopen' };

/** `ready` in a conversation in which a key is held is the button. */
export type TalkPhase = 'opening' | 'ready' | 'hearing' | 'writing' | 'thinking' | 'speaking' | 'needsYou' | 'stopped';

/** A shorter press is none. */
export const MIN_HOLD_MS = 300;
/** The microphone hears a little longer than the key is held. */
export const TAIL_MS = 200;
/** The microphone stays open this long after a speech. */
export const WARM_MS = 20_000;
/** Speech over the reading has to last this long. */
export const OVER_MS = 400;
/** A noise over the reading is over after this silence. */
const BLIP_MS = 500;
/** Longest speech of one turn. */
export const MAX_TALK_MS = 300_000;
/** From here on the user hears about the end. */
export const NEAR_END_MS = 15_000;

export const startOfTalk = (mode: TalkMode, pauseMs: number): TalkState => ({
  mode, pauseMs, isOpen: false, turn: 0, ear: 'off', isLive: false, hasSound: false, isCut: false, speechMs: 0, isMuted: false, isReading: false, isWorking: false,
  ask: null, isAskNew: false, hint: null, fault: null, breaks: 0,
});

/** Whether the user has to do something on the screen first: until then nobody listens. */
export const isBlocked = ({ ask }: TalkState): boolean => ask?.kind === 'decide' || ask?.kind === 'elsewhere';

export function phaseOf(s: TalkState): TalkPhase {
  if (s.fault) return 'stopped';
  if (!s.isOpen) return 'opening';
  if (s.ear === 'hearing' || s.ear === 'closing') return 'hearing';
  if (s.ear === 'writing') return 'writing';
  if (isBlocked(s)) return 'needsYou';
  if (s.isReading) return 'speaking';
  return s.isWorking ? 'thinking' : 'ready';
}

/** What the face of the agent does meanwhile; null: nothing of the conversation, so what the chat says counts. */
export function lifeOf(state: TalkState): Life | null {
  switch (phaseOf(state)) {
    case 'ready': case 'hearing': return 'listening';
    case 'writing': case 'thinking': return 'thinking';
    case 'speaking': return 'speaking';
    case 'needsYou': return 'waiting';
    case 'opening': case 'stopped': return null;
  }
}

/** The seconds that are left, once they are few. */
export function secondsLeft({ ear, speechMs }: TalkState): number | null {
  const left = MAX_TALK_MS - speechMs;
  return ear === 'hearing' && left <= NEAR_END_MS ? Math.max(0, Math.ceil(left / 1000)) : null;
}

/** Whether the button that stops has something to stop. */
export const canStop = (s: TalkState): boolean => s.isReading || s.ear !== 'off' || s.isWorking && s.fault === null;

const isHearing = ({ ear }: TalkState): boolean => ear === 'hearing' || ear === 'closing';
/** No microphone is open, not even a warm one: it belongs to a session, and would feed one that is gone. */
const isShut = (s: TalkState): boolean => !s.isOpen || s.fault !== null || isBlocked(s);
const wantsMic = (s: TalkState): boolean =>
  !isShut(s) && (s.mode === 'free' ? !s.isMuted : isHearing(s));

const NO_SPEECH = { ear: 'off', isLive: false, hasSound: false, isCut: false, speechMs: 0 } as const;
const speaks = (s: TalkState): TalkState => ({ ...s, turn: s.turn + 1, ear: 'hearing', isCut: false, hint: null });

type Step = readonly [TalkState, readonly TalkEffect[]];
const FORGET: TalkEffect = { do: 'forget' };

const writes = (s: TalkState, change: Partial<TalkState> = {}): Step => [{ ...s, ...change, ear: 'writing' }, [{ do: 'hear', turn: s.turn }]];
const drops = (s: TalkState, change: Partial<TalkState> = {}, more: readonly TalkEffect[] = []): Step => [{ ...s, ...NO_SPEECH, ...change }, [FORGET, ...more]];
/** The speech ends here, whatever the user still wanted to say. */
const cuts = (s: TalkState): Step => {
  if (!isHearing(s)) return [s, []];
  return s.speechMs > 0 || s.hasSound ? writes(s, { isCut: true }) : drops(s);
};

function heard(s: TalkState, { speechMs, silenceMs }: Heard): Step {
  if (isHearing(s)) {
    const now = { ...s, speechMs };
    if (speechMs >= MAX_TALK_MS) return writes(now);
    return s.mode === 'free' && speechMs > 0 && silenceMs >= s.pauseMs ? writes(now) : [now, []];
  }
  if (s.mode === 'hold' || !wantsMic(s)) return [s, []];
  // Speech that runs now: an answer from before the last `forget` tells of silence.
  const isRunning = speechMs > 0 && silenceMs < Math.min(BLIP_MS, s.pauseMs);
  // The user goes on after a pause: the words of before are recognised once more, with the new ones.
  if (s.ear === 'writing') return isRunning && speechMs > s.speechMs ? [{ ...speaks(s), speechMs, hasSound: true }, []] : [s, []];
  if (isRunning) return speechMs >= (s.isReading ? OVER_MS : 1) ? [{ ...speaks(s), isLive: true, speechMs }, []] : [s, []];
  return [s, speechMs > 0 ? [FORGET] : []];
}

function text(s: TalkState, words: string, read: readonly string[], isDoubtful: boolean): Step {
  // Also when nothing was read any more as it began: the end of a reading comes back a moment later.
  const isOwn = isEcho(words, read);
  if (!saysSomething(words) || isOwn) {
    // Whoever held the key, or gave an answer in the words of the question, hears that it did not count.
    const isTold = s.mode === 'hold' || isOwn && s.ask?.kind === 'answer';
    return drops(s, { breaks: 0, hint: isTold ? 'noWords' : s.hint });
  }
  const tell: TalkEffect[] = s.ask && s.isAskNew ? [{ do: 'tell', ask: s.ask }] : [];
  // Nothing that may be wrong goes out by itself. The agent heard no new word, so what is read goes on.
  if (isDoubtful) return [{ ...s, ...NO_SPEECH, breaks: 0, hint: 'doubtful', isAskNew: false }, [FORGET, { do: 'keep', text: words, ...!s.isCut && { isReply: true } }, ...tell]];
  return [
    { ...s, ...NO_SPEECH, breaks: 0, hint: s.isCut ? 'notSent' : null, isAskNew: false },
    // What waits for the user on the screen is said, whatever they said meanwhile.
    [...isBlocked(s) ? [] : [{ do: 'drop' } as const], FORGET, { do: s.isCut ? 'keep' : 'send', text: words }, ...tell],
  ];
}

/** The engine starts again by itself; twice in a row is too often. */
function breaksDown(s: TalkState, fault: VoiceFault): Step {
  const breaks = s.breaks + 1;
  if (fault !== 'engine' || breaks > 1) return [{ ...s, ...NO_SPEECH, breaks, fault: fault === 'gone' ? 'engine' : fault }, [{ do: 'drop' }]];
  return [{ ...s, ...NO_SPEECH, breaks, hint: 'engine' }, [FORGET]];
}

/** Words that stand in the field are still there in the next session. */
const keptHint = ({ hint }: TalkState): TalkHint | null => (hint === 'notSent' || hint === 'doubtful' ? hint : null);

function reduce(s: TalkState, e: TalkEvent): Step {
  switch (e.type) {
    case 'opened': return [{ ...s, ...NO_SPEECH, isOpen: true, fault: null, hint: keptHint(s) }, []];
    case 'down': {
      if (s.mode !== 'hold' || isShut(s) || s.ear === 'hearing') return [s, []];
      // Let go for a moment only: the microphone still hears, and the speech goes on.
      if (s.ear === 'closing') return [{ ...speaks(s), hasSound: true }, []];
      const isMore = s.ear === 'writing';
      return [{ ...speaks(s), isLive: false, hasSound: isMore, speechMs: isMore ? s.speechMs : 0 }, isMore ? [] : [{ do: 'begin' }]];
    }
    case 'up':
      if (s.mode !== 'hold' || s.ear !== 'hearing') return [s, []];
      if (!s.hasSound && (e.ms < MIN_HOLD_MS || !s.isLive)) return drops(s);
      return [{ ...s, ear: 'closing' }, [{ do: 'tail', turn: s.turn }]];
    case 'tail': return e.turn === s.turn && s.ear === 'closing' ? writes(s) : [s, []];
    case 'sound': return [isHearing(s) && !s.isLive ? { ...s, isLive: true } : s, []];
    case 'heard': {
      const [next, effects] = heard(s, e.heard);
      return [next, next.mode === 'free' && next.ear === 'hearing' && s.ear === 'off' ? [{ do: 'begin' }, ...effects] : effects];
    }
    case 'text': return e.turn === s.turn && s.ear === 'writing' ? text(s, e.text, e.read, e.isDoubtful === true) : [s, []];
    case 'unheard':
      if (e.turn !== s.turn || s.ear !== 'writing') return [s, []];
      return e.fault === 'cancelled' ? drops(s) : breaksDown(s, e.fault);
    case 'mic': {
      if (e.why === 'micSilent') return [{ ...s, hint: 'micSilent' }, []];
      if (!e.why.startsWith('mic')) return breaksDown(s, e.why as VoiceFault);
      const [next, effects] = cuts(s);
      return [{ ...next, fault: e.why }, effects];
    }
    case 'broken': return breaksDown({ ...s, breaks: 1 }, e.fault);
    case 'reading': return [e.isReading === s.isReading ? s : { ...s, isReading: e.isReading }, []];
    // It begins with a message, so what stood in the field has gone out.
    case 'work': return [e.isWorking === s.isWorking ? s : { ...s, isWorking: e.isWorking, hint: e.isWorking && keptHint(s) ? null : s.hint }, []];
    case 'ask': {
      if (e.ask?.id === s.ask?.id && e.ask?.kind === s.ask?.kind) return [s, []];
      const now = { ...s, ask: e.ask, isAskNew: false };
      if (!e.ask) return [now, []];
      const tell: TalkEffect = { do: 'tell', ask: e.ask };
      if (!isBlocked(now)) return s.ear === 'off' ? [now, [tell]] : [{ ...now, isAskNew: true }, []];
      const [next, effects] = cuts(now);
      return [next, [{ do: 'drop' }, tell, ...effects]];
    }
    case 'notSent': return [{ ...s, hint: 'notSent' }, []];
    case 'stop':
      // Also while the engine is still busy with the words, or loads: whoever waits for them may stop waiting.
      if (s.ear !== 'off') return drops(s, {}, s.isReading ? [{ do: 'quiet' }] : []);
      return [s, s.isReading ? [{ do: 'quiet' }] : canStop(s) ? [{ do: 'interrupt' }] : []];
    case 'mute': return e.isMuted && s.ear !== 'off' ? drops(s, { isMuted: true }) : [{ ...s, isMuted: e.isMuted }, []];
    case 'mode': return [{ ...s, ...NO_SPEECH, mode: e.mode, isMuted: false, fault: null, isOpen: false, hint: keptHint(s) }, [{ do: 'reopen' }]];
    case 'pause': return [{ ...s, pauseMs: e.pauseMs }, []];
    case 'retry': return s.fault === null ? [s, []] : [{ ...s, ...NO_SPEECH, isOpen: false, isMuted: false, fault: null, hint: keptHint(s), breaks: 0 }, [{ do: 'reopen' }]];
  }
}

/** The next state, and what has to be done in this order. The microphone follows the state, and nothing is read while the user speaks. */
export function step(s: TalkState, e: TalkEvent): Step {
  const [next, effects] = reduce(s, e);
  const all = [...effects];
  const [had, wants] = [wantsMic(s), wantsMic(next)];
  if (isShut(next) && !isShut(s)) all.push({ do: 'mic', how: 'off' });
  else if (had && !wants) all.push({ do: 'mic', how: 'warm' });
  else if (!had && wants) all.push({ do: 'mic', how: 'on' });
  // A microphone whose feed broke down has closed itself.
  else if (wants && e.type === 'mic' && e.why !== 'micSilent') all.push({ do: 'mic', how: 'off' }, { do: 'mic', how: 'on' });
  if (s.ear === 'off' && next.ear !== 'off') all.unshift({ do: 'hold' });
  else if (s.ear !== 'off' && next.ear === 'off') all.push({ do: 'goOn' });
  return next === s && all.length === 0 ? [s, []] : [next, all];
}
