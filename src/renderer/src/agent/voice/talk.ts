/** The spoken conversation with the agent of a chat: runs what `voiceTalk.ts` decides. One at a time in the whole window. */
import { resolveVoice, type ResolvedVoice } from '../../../../shared/voice';
import { startOfTalk, step, TAIL_MS, WARM_MS, type TalkEffect, type TalkEvent, type TalkFault } from '../../../../shared/voiceTalk';
import { translate } from '../../../../shared/i18n';
import { chosenLanguage, errorText, loadLanguage, tr } from '../../i18n';
import { getS, toast, useStore } from '../../store';
import { onWindowShown, isWindowShown } from '../../windowShown';
import { useRightPanel } from '../../shell/rightPanelStore';
import { isThreadInFront, useAgentUi } from '../agentUi';
import { chatError } from '../chatCall';
import { isDraftKey } from '../composerContent';
import { insertInto } from '../composerInsert';
import { useFirstSendCards } from '../firstSendCards';
import { onFieldCards, takeText } from '../questionAnswer';
import { sendFromVoice } from '../sendMessage';
import { forgetStop, noteStop } from '../stopping';
import { getThread, whenThread } from '../threadIndex';
import type { ThreadModel } from '../threadModel';
import { chatWire } from '../wire';
import { createAnswerFeed } from './answerFeed';
import type { Mic } from './io';
import { openMic } from './mic';
import { openPlayer } from './player';
import { createReader } from './reader';
import { prepareVoice, useVoice } from './start';
import { askOf, questionCardOf, wordsOfAsk } from './talkAsk';
import { NO_TALK, noteLevel, quietLevels, useTalk } from './talkState';
import { faultKey } from './talkWords';

/** A microphone that can hand over what was said until now, before it goes quiet (`mic.ts`). */
type HearingMic = Mic & { drain?(): Promise<void> };

/** A message that went out begins a turn within this time, or it began none. */
const TURN_COMES_MS = 30_000;

/** So long the card of a question on the screen may be away. */
const CARD_COMES_MS = 1000;

const BROKEN = { ok: false, fault: 'engine' } as const;
const settingsNow = (): ResolvedVoice => resolveVoice(getS().settings.voice);

export interface Conversation {
  dispatch(event: TalkEvent): void;
  /** The key or the button. */
  press(isDown: boolean): void;
  /** Another chat, page or window may be on the screen. */
  look(): void;
  /** Whether a message is on its way, and with it perhaps a chat that begins. */
  isSending(): boolean;
  end(): void;
}

let now: Conversation | null = null;
export const conversation = (): Conversation | null => now;

export function startTalk(key: string): void {
  void begin(key);
}

/** Why no conversation can begin now. */
function isTaken(): boolean {
  const { dictation, talk } = useVoice.getState();
  if (dictation === null && talk === null) return false;
  toast(tr(talk === null ? 'Najpierw zakończ dyktowanie.' : 'Najpierw zakończ rozmowę głosową.'));
  return true;
}

async function begin(key: string): Promise<void> {
  // In a group nobody knows whose answer to read.
  if (isTaken() || getThread(key)?.channelId !== undefined) return;
  if (await prepareVoice('talk', key) && !isTaken()) now = converse(key);
}

export function endTalk(): void {
  now?.end();
}

function converse(first: string): Conversation {
  /** The key of the chat: that of a draft until its first message made it a thread. */
  let key = first;
  let settings = settingsNow();
  let state = startOfTalk(settings.mode, settings.pauseMs);
  let isOver = false;
  const stops: (() => void)[] = [];
  let leaveThread = (): void => undefined;

  const modelNow = (): ThreadModel | null => (isDraftKey(key) ? null : chatWire().store(key).get());

  // ── the session ─────────────────────────────────────────────────────────────

  let session: number | null = null;
  let opens = 0;
  let opening: Promise<void> = Promise.resolve();

  /** Ends the session that runs and opens another one; one after the other, and of several only the last. */
  function open(): void {
    const mine = ++opens;
    const before = session;
    session = null;
    opening = opening.then(async () => {
      if (before !== null) await window.mc.voice.close(before).catch(() => undefined);
      if (isOver || mine !== opens) return;
      const answer = await window.mc.voice.open('talk').catch(() => BROKEN);
      if (isOver || mine !== opens) {
        if (answer.ok) await window.mc.voice.close(answer.session).catch(() => undefined);
      } else if (answer.ok) {
        ({ session } = answer);
        useTalk.setState({ hotkey: answer.key });
        dispatch({ type: 'opened' });
      } else failed(answer.fault);
    });
  }

  function failed(fault: TalkFault): void {
    // Another model was chosen meanwhile, which is not on the disk yet: it is loaded as at the first time.
    if (fault === 'missing') {
      end();
      return startTalk(key);
    }
    if (state.turn > 0 || opens > 1) return dispatch({ type: 'broken', fault: fault as 'engine' });
    end();
    toast(tr(faultKey(fault)), 'error');
  }

  // ── the microphone ──────────────────────────────────────────────────────────

  let mic: HearingMic | null = null;
  let isMicComing = false;
  let micRun = 0;
  let micWants: 'on' | 'warm' | 'off' = 'off';
  let cooling: ReturnType<typeof setTimeout> | undefined;
  /** What was said a moment ago is on its way to the engine. */
  let draining: Promise<void> = Promise.resolve();

  function setMic(how: 'on' | 'warm' | 'off'): void {
    micWants = how;
    clearTimeout(cooling);
    if (how === 'on') {
      mic?.setMuted(false);
      if (!mic && !isMicComing) void bringMic();
      return;
    }
    if (how === 'warm') {
      void draining.then(() => { if (micWants === 'warm') mic?.setMuted(true); });
      cooling = setTimeout(() => setMic('off'), WARM_MS);
    } else {
      micRun++;
      isMicComing = false;
      mic?.close();
      mic = null;
    }
    quietLevels();
  }

  async function bringMic(): Promise<void> {
    if (session === null) return;
    const mine = ++micRun;
    isMicComing = true;
    const isMine = (): boolean => mine === micRun && !isOver;
    try {
      const opened = await openMic(session, {
        level(rms) {
          if (!isMine() || micWants !== 'on') return;
          noteLevel(rms);
          dispatch({ type: 'sound' });
        },
        heard(heard) { if (isMine()) dispatch({ type: 'heard', heard }); },
        fault(why) {
          if (!isMine()) return;
          if (why === 'micSilent') return dispatch({ type: 'mic', why });
          // It has closed itself.
          micRun++;
          isMicComing = false;
          mic = null;
          dispatch({ type: 'mic', why });
        },
      });
      if (!isMine()) return opened.close();
      isMicComing = false;
      mic = opened;
      useTalk.setState({ microphone: opened.label });
      if (micWants === 'warm') opened.setMuted(true);
    } catch {
      // `fault` has told why.
      if (!isMine()) return;
      isMicComing = false;
      dispatch({ type: 'mic', why: 'micNone' });
    }
  }

  async function hear(turn: number): Promise<void> {
    draining = mic?.drain?.().catch(() => undefined) ?? Promise.resolve();
    await draining;
    const answer = session === null ? { ok: false, fault: 'cancelled' } as const : await window.mc.voice.hear(session).catch(() => BROKEN);
    dispatch(answer.ok ? { type: 'text', turn, text: answer.text, read: reader.recent() } : { type: 'unheard', turn, fault: answer.fault });
  }

  // ── the answer ──────────────────────────────────────────────────────────────

  const player = openPlayer();
  const feed = createAnswerFeed(modelNow, chosenLanguage);
  const reader = createReader({
    player,
    next: (isFirst) => feed.next(isFirst),
    async wordsOf(part) {
      if ('text' in part) return part.text;
      await loadLanguage(part.language).catch(() => undefined);
      return translate(part.language, part.key);
    },
    async say(text, { language }, isFirst) {
      await opening;
      return session === null ? { ok: false, fault: 'cancelled' } : window.mc.voice.say(session, { text, language, isFirst }).catch(() => BROKEN);
    },
    onReading: (isReading) => dispatch({ type: 'reading', isReading }),
    onFault: (fault) => dispatch({ type: 'broken', fault }),
  });

  function drop(): void {
    reader.drop();
    if (session !== null) void window.mc.voice.hush(session).catch(() => undefined);
  }

  // ── what the user said ──────────────────────────────────────────────────────

  let onTheWay = 0;
  /** When the last message went out whose turn has not begun yet. */
  let sentAt: number | null = null;
  let line: Promise<void> = Promise.resolve();
  /** The question on the screen when the user began to speak. */
  let spokenTo: string | null = null;

  /** One after another: the first message of a draft makes the chat the next one is for. */
  function out(text: string, card: string | null): void {
    onTheWay++;
    feed.begin();
    line = line.then(() => deliver(text, card)).catch(() => undefined).then(() => {
      onTheWay--;
      look();
    });
    look();
  }

  async function deliver(text: string, card: string | null): Promise<void> {
    if (card !== null) {
      // Settled meanwhile, or not on the screen any more: nothing said to a question becomes a message.
      if (questionCardOf(key) === card && await takeText(key, text) === 'sent') return;
      return keep(text, card);
    }
    sentAt = Date.now();
    if (await sendFromVoice(key, text, follow)) return;
    sentAt = null;
    dispatch({ type: 'notSent' });
  }

  const keep = (text: string, card: string | null): void => insertInto(key, text, card);

  async function interrupt(): Promise<void> {
    const threadId = key;
    if (isDraftKey(threadId)) return;
    noteStop(threadId);
    const error = await chatError(() => window.mc.chat.interrupt(threadId));
    if (error === null) return;
    forgetStop(threadId);
    toast(tr('Nie udało się zatrzymać agenta: {error}', { error: errorText(error) }), 'error');
  }

  // ── the chat ────────────────────────────────────────────────────────────────

  function isWorking(model: ThreadModel | null): boolean {
    const works = model !== null && (model.working || model.starting !== null);
    if (sentAt !== null && model) {
      const last = model.entries.get(model.order[model.order.length - 1]);
      const isDone = last?.kind === 'turnEnd' && (last.at ?? 0) >= sentAt;
      if (works || isDone || Date.now() - sentAt > TURN_COMES_MS) sentAt = null;
    }
    return works || onTheWay > 0 || sentAt !== null;
  }

  /** Until when a question without its card is none yet. */
  let settling: number | undefined;
  let settled: ReturnType<typeof setTimeout> | undefined;

  function look(): void {
    if (isOver) return;
    const model = modelNow();
    dispatch({ type: 'work', isWorking: isWorking(model) });
    const ask = askOf(key, model);
    // The card of a question comes a moment after it, and goes a moment before it: nothing to send the user to the chat for.
    if (ask?.kind !== 'elsewhere' || !isThreadInFront(key)) settling = undefined;
    else settling ??= Date.now() + CARD_COMES_MS;
    clearTimeout(settled);
    if (settling === undefined || Date.now() >= settling) dispatch({ type: 'ask', ask });
    else settled = setTimeout(look, settling - Date.now());
    reader.look();
  }

  /** The conversation belongs to this thread now. */
  function follow(threadId: string): void {
    leaveThread();
    key = threadId;
    if (isOver) return;
    useVoice.setState({ talk: key });
    useTalk.setState({ key });
    if (isDraftKey(key)) return;
    leaveThread = chatWire().store(key).subscribe(look);
    const isGone = (): Promise<void> => whenThread(key, (thread) => !thread || thread.archived);
    // A chat that has just begun may not be in the list yet.
    void whenThread(key, (thread) => thread !== undefined).then(isGone).then(() => { if (key === threadId) end(); });
    look();
  }

  // ── events and what they do ─────────────────────────────────────────────────

  const waiting: TalkEvent[] = [];
  let isBusy = false;

  function dispatch(event: TalkEvent): void {
    waiting.push(event);
    if (isBusy) return;
    isBusy = true;
    try {
      for (let next = waiting.shift(); next && !isOver; next = waiting.shift()) {
        const [after, effects] = step(state, next);
        if (after !== state) {
          state = after;
          useTalk.setState({ state });
        }
        effects.forEach(run);
      }
    } finally {
      isBusy = false;
    }
  }

  function run(effect: TalkEffect): void {
    if (isOver) return;
    switch (effect.do) {
      case 'mic': return setMic(effect.how);
      case 'hold': return player.pause();
      case 'goOn': return player.resume();
      case 'drop':
        feed.skip();
        return drop();
      case 'quiet':
        feed.silence();
        return drop();
      case 'forget': return session === null ? undefined : void window.mc.voice.forget(session).catch(() => undefined);
      case 'tail': return void setTimeout(() => dispatch(effect.turn === state.turn ? { type: 'tail', turn: effect.turn } : { type: 'tail', turn: -1 }), TAIL_MS);
      case 'hear': return void hear(effect.turn);
      case 'begin':
        spokenTo = questionCardOf(key);
        return undefined;
      case 'send': return out(effect.text, spokenTo);
      case 'keep': return keep(effect.text, null);
      case 'tell': return reader.tell(wordsOfAsk(effect.ask, modelNow(), feed.language()));
      case 'interrupt': return void interrupt();
      case 'reopen': return open();
    }
  }

  let downAt = 0;
  function press(isDown: boolean): void {
    if (isDown) downAt = performance.now();
    dispatch(isDown ? { type: 'down' } : { type: 'up', ms: performance.now() - downAt });
  }

  function followSettings(): void {
    const before = settings;
    settings = settingsNow();
    if (settings.pauseMs !== before.pauseMs) dispatch({ type: 'pause', pauseMs: settings.pauseMs });
    const isOther = settings.mode !== before.mode || settings.microphone?.id !== before.microphone?.id || settings.mode === 'hold' && settings.talkKey !== before.talkKey;
    if (isOther) dispatch({ type: 'mode', mode: settings.mode });
  }

  function end(): void {
    if (isOver) return;
    isOver = true;
    opens++;
    for (const stop of stops) stop();
    leaveThread();
    clearTimeout(settled);
    setMic('off');
    reader.close();
    player.close();
    if (session !== null) void window.mc.voice.close(session).catch(() => undefined);
    session = null;
    now = null;
    useVoice.setState({ talk: null });
    useTalk.setState(NO_TALK);
  }

  stops.push(
    useStore.subscribe((st, before) => {
      if (st.s.settings.voice !== before.s.settings.voice) followSettings();
      // The settings may lie over the chat, and with it over its card.
      else if (st.ui.settingsActive !== before.ui.settingsActive) look();
    }),
    useRightPanel.subscribe(look),
    onFieldCards(look),
    useFirstSendCards.subscribe(look),
    useAgentUi.subscribe(look),
    window.mc.on('voice:key', press),
    window.mc.on('voice:ended', (ended, why) => {
      if (ended !== session) return;
      session = null;
      if (why === 'engine') return dispatch({ type: 'broken', fault: 'engine' });
      end();
      whenSeen(() => toast(tr('Rozmowa skończyła się, bo okno jest ukryte.')));
    }),
  );
  const agentRef = getThread(key)?.agentRef ?? useAgentUi.getState().draft?.agentRef ?? '';
  useTalk.setState({ ...NO_TALK, key, agentRef, projectId: useAgentUi.getState().draft?.projectId, state });
  follow(key);
  open();
  return { dispatch, press, look, isSending: () => onTheWay > 0, end };
}

/** Says it to somebody who can see it. */
function whenSeen(say: () => void): void {
  if (isWindowShown()) return say();
  const off = onWindowShown((isShown) => {
    if (!isShown) return;
    off();
    say();
  });
}
