/** The spoken conversation with the agent of a chat: runs what `voiceTalk.ts` decides. One at a time in the whole window. */
import { agentModeSettingsOf } from '../../../../shared/chat';
import { resolveVoice, type Heard, type ResolvedVoice } from '../../../../shared/voice';
import { secondsLeft, startOfTalk, step, TAIL_MS, WARM_MS, type TalkEffect, type TalkEvent, type TalkFault, type TalkState } from '../../../../shared/voiceTalk';
import { translate } from '../../../../shared/i18n';
import { chosenLanguage, errorText, loadLanguage, tr } from '../../i18n';
import { getS, toast, useStore } from '../../store';
import { onWindowShown, isWindowShown } from '../../windowShown';
import { useRightPanel } from '../../shell/rightPanelStore';
import { isThreadInFront, useAgentUi } from '../agentUi';
import { chatError } from '../chatCall';
import { appendToComposer, contentOf, draftKey, isDraftKey, useContents } from '../composerContent';
import { insertInto } from '../composerInsert';
import { useFirstSendCards } from '../firstSendCards';
import { onFieldCards, takeText, writing } from '../questionAnswer';
import { onBegun, sendFromVoice } from '../sendMessage';
import { forgetStop, noteStop } from '../stopping';
import { getThread, whenThread } from '../threadIndex';
import type { ThreadModel } from '../threadModel';
import { chatWire } from '../wire';
import { createAnswerFeed } from './answerFeed';
import type { Mic } from './io';
import { noteLevel, quietLevels } from './levels';
import { openMic } from './mic';
import { openPlayer } from './player';
import { createReader } from './reader';
import { prepareVoice, useVoice } from './start';
import { askOf, choiceNamed, questionCardOf, wordsOfAsk } from './talkAsk';
import { NO_TALK, useTalk } from './talkState';
import { faultKey } from './talkWords';
import { spokenLanguage } from './voiceStatus';

/** A microphone that can hand over what was said until now, before it goes quiet (`mic.ts`). */
type HearingMic = Mic & { drain?(): Promise<void> };

/** A message that went out begins a turn within this time, or it began none. */
const TURN_COMES_MS = 30_000;

/** So long the card of a question on the screen may be away. */
const CARD_COMES_MS = 1000;

const BROKEN = { ok: false, fault: 'engine' } as const;
const settingsNow = (): ResolvedVoice => resolveVoice(getS().settings.voice);

/** Whether the bar has to be drawn again. How long the speech is changes with every piece of sound, and only its last seconds are told. */
const looksOther = (before: TalkState, now: TalkState): boolean =>
  secondsLeft(before) !== secondsLeft(now) || (Object.keys(now) as (keyof TalkState)[]).some((part) => part !== 'speechMs' && now[part] !== before[part]);

export interface Conversation {
  dispatch(event: TalkEvent): void;
  /** The key or the button. */
  press(isDown: boolean): void;
  /** Another chat, page or window may be on the screen. */
  look(): void;
  /** The first message of an empty chat made it a thread. */
  began(draft: string, threadId: string): void;
  end(): void;
}

let now: Conversation | null = null;
export const conversation = (): Conversation | null => now;
onBegun((draft, threadId) => now?.began(draft, threadId));

/** Why no conversation can begin now. */
function isTaken(): boolean {
  const { dictation, talk } = useVoice.getState();
  if (dictation === null && talk === null) return false;
  toast(tr(talk === null ? 'Najpierw zakończ dyktowanie.' : 'Najpierw zakończ rozmowę głosową.'));
  return true;
}

export async function begin(key: string): Promise<void> {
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
    noteSpeech({ speechMs: 0, silenceMs: 0 });
    opening = opening.then(async () => {
      if (before !== null) await window.mc.voice.close(before).catch(() => undefined);
      if (isOver || mine !== opens) return;
      const answer = await window.mc.voice.open('talk', spokenLanguage()).catch(() => BROKEN);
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
      return void begin(key);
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
        heard(heard) {
          if (!isMine()) return;
          noteSpeech(heard);
          dispatch({ type: 'heard', heard });
        },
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
    const answer = session === null ? { ok: false, fault: 'cancelled' } as const : await window.mc.voice.hear(session, spokenLanguage()).catch(() => BROKEN);
    if (!answer.ok) return dispatch({ type: 'unheard', turn, fault: answer.fault });
    const text = choiceNamed(spokenTo, modelNow(), answer.text) ?? answer.text;
    dispatch({ type: 'text', turn, text, read: spokenMs > 0 ? [...overheard] : readBefore, ...answer.isDoubtful && { isDoubtful: true } });
  }

  // ── the answer ──────────────────────────────────────────────────────────────

  const player = openPlayer();
  /** Of an answer that does not tell its own: the one the user speaks, for the app may well be in another one. */
  const feed = createAnswerFeed(modelNow, () => {
    const spoken = spokenLanguage();
    return spoken === 'auto' ? chosenLanguage() : spoken;
  });
  const reader = createReader({
    player,
    next: (isFirst) => feed.next(isFirst),
    async wordsOf(part) {
      if ('text' in part) return part.text;
      await loadLanguage(part.language).catch(() => undefined);
      return translate(part.language, part.key);
    },
    async say(text, { language }) {
      await opening;
      if (session === null) return { ok: false, fault: 'cancelled' };
      const speaker = agentModeSettingsOf(getS().settings).agents?.[useTalk.getState().agentRef]?.speaker;
      return window.mc.voice.say(session, { text, language, ...speaker && { speaker } }).catch(() => BROKEN);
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
  /** What our own voice may have put into the speech that runs. The choices of a question are read aloud, so an answer has only words
   *  of ours: nothing else tells it from the echo of its own choice. */
  let overheard: ReadonlySet<string> = new Set();
  let spokenMs = 0;
  /** The same for a speech whose begin nobody told. */
  let readBefore: readonly string[] = [];

  function noteSpeech({ speechMs, silenceMs }: Heard): void {
    // Another speech, or none.
    if (speechMs < spokenMs) overheard = new Set();
    spokenMs = speechMs;
    if (speechMs > 0) overheard = new Set([...overheard, ...reader.overheard(Date.now() - speechMs - silenceMs)]);
  }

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
      keep(text, card);
      return dispatch({ type: 'notSent' });
    }
    sentAt = Date.now();
    if (await sendFromVoice(key, text)) return;
    sentAt = null;
    dispatch({ type: 'notSent' });
  }

  /** Into the field. What the user has begun to write there stays whole: the words come in a line of their own. */
  function keep(text: string, card: string | null): void {
    const { text: written, starting, due } = contentOf(key);
    if (written.trim() === '' || starting || due) insertInto(key, text, card);
    else writing(card, () => appendToComposer(key, text));
  }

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
    // Whoever changes the chat on the screen may do it in several steps.
    if (isDraftKey(key)) queueMicrotask(followDraft);
  }

  /** An empty chat may go to another agent, model or project, and it is over when the user leaves it before its first message. One
   *  whose message is on its way becomes a thread, wherever the user is by then. */
  function followDraft(): void {
    if (isOver || !isDraftKey(key) || onTheWay > 0 || contentOf(key).starting) return;
    const { draft } = useAgentUi.getState();
    if (!draft) return end();
    if (draftKey(draft) !== key) follow(draftKey(draft));
  }

  function began(draft: string, threadId: string): void {
    if (draft !== key || isOver) return;
    // Typed or picked: all of the new chat is an answer to it.
    if (onTheWay === 0) feed.begin(0);
    follow(threadId);
  }

  /** The conversation belongs to this chat now. */
  function follow(threadId: string): void {
    leaveThread();
    leaveThread = () => undefined;
    key = threadId;
    useVoice.setState({ talk: key });
    const { draft } = useAgentUi.getState();
    useTalk.setState(isDraftKey(key) && draft ? { key, agentRef: draft.agentRef, projectId: draft.projectId } : { key });
    if (isDraftKey(key)) return look();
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
          const isSeen = looksOther(state, after);
          state = after;
          if (isSeen) useTalk.setState({ state });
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
      case 'hold': return reader.hold();
      case 'goOn': return reader.goOn();
      case 'drop':
        feed.skip();
        return drop();
      case 'quiet':
        feed.silence();
        return drop();
      case 'forget':
        noteSpeech({ speechMs: 0, silenceMs: 0 });
        return session === null ? undefined : void window.mc.voice.forget(session).catch(() => undefined);
      case 'tail': return void setTimeout(() => dispatch(effect.turn === state.turn ? { type: 'tail', turn: effect.turn } : { type: 'tail', turn: -1 }), TAIL_MS);
      case 'hear': return void hear(effect.turn);
      case 'begin':
        spokenTo = questionCardOf(key);
        readBefore = reader.overheard(Date.now());
        return undefined;
      case 'send': return out(effect.text, spokenTo);
      case 'keep': return keep(effect.text, effect.isReply ? spokenTo : null);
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
    // The bar goes from where it stands.
    useTalk.setState(NO_TALK);
    useVoice.setState({ talk: null });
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
    useContents.subscribe((all, before) => { if (isDraftKey(key) && all[key]?.starting !== before[key]?.starting) look(); }),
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
  return { dispatch, press, look, began, end };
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
