import { describe, expect, it } from 'vitest';
import {
  canStop, lifeOf, MAX_TALK_MS, phaseOf, secondsLeft, startOfTalk, step, type Ask, type TalkEffect, type TalkEvent, type TalkPhase, type TalkState,
} from '../src/shared/voiceTalk';
import type { TalkMode } from '../src/shared/voice';

const DECIDE: Ask = { kind: 'decide', id: 'r1' };
const QUESTION: Ask = { kind: 'answer', id: 'q1' };
const heard = (speechMs: number, silenceMs = 0): TalkEvent => ({ type: 'heard', heard: { speechMs, silenceMs } });
const reading = (isReading = true): TalkEvent => ({ type: 'reading', isReading });
const work = (isWorking = true): TalkEvent => ({ type: 'work', isWorking });
const ask = (now: Ask | null): TalkEvent => ({ type: 'ask', ask: now });
const DOWN: TalkEvent = { type: 'down' };
const UP: TalkEvent = { type: 'up', ms: 900 };
const SOUND: TalkEvent = { type: 'sound' };

/** Plays events; `now`: the turn that runs, for the late answers of the engine. */
function play(mode: TalkMode, events: (TalkEvent | ((turn: number) => TalkEvent))[], from: TalkState = step(startOfTalk(mode, 1200), { type: 'opened' })[0]) {
  let s = from;
  let effects: readonly TalkEffect[] = [];
  const phases: TalkPhase[] = [];
  const all: TalkEffect[] = [];
  for (const event of events) {
    [s, effects] = step(s, typeof event === 'function' ? event(s.turn) : event);
    phases.push(phaseOf(s));
    all.push(...effects);
  }
  return { s, phases, last: effects.map(name), all: all.map(name) };
}
const name = (e: TalkEffect): string => (e.do === 'mic' ? `mic ${e.how}` : e.do === 'send' || e.do === 'keep' ? `${e.do} ${e.text}` : e.do === 'tell' ? `tell ${e.ask.id}` : e.do);
const tail = (turn: number): TalkEvent => ({ type: 'tail', turn });
const words = (text: string, read: string[] = []) => (turn: number): TalkEvent => ({ type: 'text', turn, text, read });

describe('words that may have been heard wrong', () => {
  const doubtful = (text: string, read: string[] = []) => (turn: number): TalkEvent => ({ type: 'text', turn, text, read, isDoubtful: true });

  it('go into the field and never out, and the conversation goes on', () => {
    const { s, last } = play('free', [SOUND, heard(500), heard(500, 1300), doubtful('Ха купса')]);
    expect([last, s.hint, s.fault, phaseOf(s)]).toEqual([['forget', 'keep Ха купса', 'goOn'], 'doubtful', null, 'ready']);
    // It stays until the next words, and is gone with them.
    const next = play('free', [SOUND, heard(500), heard(500, 1300), words('Kup klej')], s);
    expect([next.last.includes('send Kup klej'), next.s.hint]).toEqual([true, null]);
    // Or once the user corrected and sent them.
    expect(play('free', [work()], s).s.hint).toBe(null);
  });

  it('leave what is read alone, and are nothing when they are its echo', () => {
    const over = [reading(), SOUND, heard(900), heard(900, 1300)];
    const { s, all } = play('free', [...over, doubtful('Ха купса')]);
    expect([s.isReading, all.includes('drop'), all.at(-1)]).toEqual([true, false, 'goOn']);
    expect(play('free', [...over, doubtful('Wszystko działa', ['Wszystko działa.'])]).all.some((what) => what.startsWith('keep'))).toBe(false);
  });
});

describe('a conversation in which a key is held', () => {
  it('goes from the press to the answer', () => {
    const { phases, all, s } = play('hold', [DOWN, SOUND, heard(500), UP, tail, words('Popraw testy'), work(), reading(), reading(false), work(false)]);
    expect(phases).toEqual(['hearing', 'hearing', 'hearing', 'hearing', 'writing', 'ready', 'thinking', 'speaking', 'thinking', 'ready']);
    expect(all).toEqual(['hold', 'begin', 'mic on', 'tail', 'hear', 'mic warm', 'drop', 'forget', 'send Popraw testy', 'goOn']);
    expect(s.turn).toBe(1);
  });

  it('takes a short press, and one without a sound, for none', () => {
    for (const events of [[DOWN, SOUND, { type: 'up', ms: 200 } as const], [DOWN, UP]]) {
      const { phases, last, s } = play('hold', events);
      expect(phases.at(-1)).toBe('ready');
      expect(last).toEqual(['forget', 'mic warm', 'goOn']);
      expect(s.hint).toBeNull();
    }
  });

  it('holds the reading during a press, and goes on without words', () => {
    const { phases, all, s } = play('hold', [work(), reading(), DOWN, SOUND, UP, tail, words(' ')]);
    expect(phases.at(-1)).toBe('speaking');
    expect(all).not.toContain('drop');
    expect([all[0], all.at(-1)]).toEqual(['hold', 'goOn']);
    expect(s.hint).toBe('noWords');
    expect(play('hold', [DOWN], s).s.hint).toBeNull();
  });

  it('takes what was read right before the press for an echo, and says so', () => {
    const { s, last } = play('hold', [reading(), DOWN, SOUND, UP, tail, words('stary plik', ['Usunąć stary plik?'])]);
    expect([last, s.hint]).toEqual([['forget', 'goOn'], 'noWords']);
    // Nothing of it was near: the same words are those of the user.
    expect(play('hold', [reading(), DOWN, SOUND, UP, tail, words('stary plik')]).last).toContain('send stary plik');
  });

  it('drops what comes late for an earlier turn', () => {
    const { s } = play('hold', [DOWN, SOUND, UP, tail]);
    for (const late of [words('stare')(s.turn - 1), tail(s.turn), { type: 'unheard', turn: s.turn - 1, fault: 'engine' } as const]) expect(step(s, late)).toEqual([s, []]);
    // The next press while the words are written down: one text comes of both.
    const more = play('hold', [DOWN, words('pół')(s.turn), { type: 'up', ms: 100 }, tail], s);
    expect(more.phases).toEqual(['hearing', 'hearing', 'hearing', 'writing']);
    expect(more.all).not.toContain('forget');
    expect(play('hold', [words('pół i reszta')], more.s).last).toContain('send pół i reszta');
  });

  it('takes a key that is let go for a moment only for one speech', () => {
    const { s, phases, all } = play('hold', [DOWN, SOUND, heard(500), UP, DOWN, tail(1), heard(1400)]);
    expect(phases.at(-1)).toBe('hearing');
    expect(all).toEqual(['hold', 'begin', 'mic on', 'tail']);
    expect([s.isLive, s.speechMs]).toEqual([true, 1400]);
    // However short the second press is.
    expect(play('hold', [{ type: 'up', ms: 100 }, tail, words('pół i reszta')], s).last).toContain('send pół i reszta');
  });

  it('hears nothing while the key is up', () => {
    const { s } = play('hold', []);
    expect(step(s, heard(900))).toEqual([s, []]);
    expect(step(s, UP)).toEqual([s, []]);
  });
});

describe('a conversation that listens all the time', () => {
  const SPOKEN = [heard(200), heard(900), heard(900, 1200)];
  it('sends after a pause and listens on', () => {
    expect(step(startOfTalk('free', 1200), { type: 'opened' })[1]).toEqual([{ do: 'mic', how: 'on' }]);
    const { phases, all } = play('free', [...SPOKEN, words('Popraw testy'), work()]);
    expect(phases).toEqual(['hearing', 'hearing', 'writing', 'ready', 'thinking']);
    expect(all).toEqual(['hold', 'begin', 'hear', 'drop', 'forget', 'send Popraw testy', 'goOn']);
  });

  it('is not startled by its own old sound or a noise', () => {
    const { s } = play('free', []);
    // An answer to a chunk from before the last `forget`.
    expect(play('free', [heard(900, 1300)]).phases).toEqual(['ready']);
    expect(step(s, heard(0, 0))).toEqual([s, []]);
    const over = play('free', [reading(), heard(200), heard(200, 600)]);
    expect(over.phases).toEqual(['speaking', 'speaking', 'speaking']);
    expect(over.last).toEqual(['forget']);
  });

  it('takes 400 ms of speech over the reading for the user, and goes on after an echo', () => {
    const said = ['Usunąłem stary plik z projektu.'];
    const over = play('free', [work(), reading(), heard(300), heard(400), heard(800, 1200)]);
    expect(over.phases).toEqual(['thinking', 'speaking', 'speaking', 'hearing', 'writing']);
    expect(over.all).toEqual(['hold', 'begin', 'hear']);
    for (const none of [words('usunąłem stary plik', said), words('')]) {
      const { phases, last, s } = play('free', [none], over.s);
      expect(phases).toEqual(['speaking']);
      expect(last).toEqual(['forget', 'goOn']);
      expect(s.hint).toBeNull();
    }
    expect(play('free', [words('nie, zostaw go', said)], over.s).last).toEqual(['drop', 'forget', 'send nie, zostaw go', 'goOn']);
    // The echo of the end of a reading may be told only when the reading is over.
    expect(play('free', [...SPOKEN, words('stary plik', said)]).last).toEqual(['forget', 'goOn']);
    expect(play('free', [...SPOKEN, words('stary plik')]).last).toContain('send stary plik');
  });

  it('takes a speech that goes on after the pause as one', () => {
    const { phases, all, s } = play('free', [...SPOKEN, heard(2300), words('Popraw')(1)]);
    expect(phases).toEqual(['hearing', 'hearing', 'writing', 'hearing', 'hearing']);
    expect(all).not.toContain('forget');
    expect(play('free', [heard(2300, 1200), words('Popraw testy')], s).last).toContain('send Popraw testy');
  });

  it('can be muted, which drops a speech', () => {
    const { phases, last, s } = play('free', [heard(500), { type: 'mute', isMuted: true }]);
    expect(phases.at(-1)).toBe('ready');
    expect(last).toEqual(['forget', 'mic warm', 'goOn']);
    expect(step(s, heard(900))).toEqual([s, []]);
    expect(play('free', [{ type: 'mute', isMuted: false }], s).last).toEqual(['mic on']);
  });

  it('ends a speech after five minutes, and says so before', () => {
    const { s } = play('free', [heard(MAX_TALK_MS - 14_500)]);
    expect(secondsLeft(s)).toBe(15);
    expect(secondsLeft(play('free', [heard(9000)]).s)).toBeNull();
    expect(play('free', [heard(MAX_TALK_MS)], s).phases).toEqual(['writing']);
  });
});

describe('what waits for the user on the screen', () => {
  it.each(['hold', 'free'] as const)('closes the microphone and is said, whatever goes on (%s)', (mode) => {
    const before: TalkEvent[][] = [[], [work()], [work(), reading()]];
    for (const events of before) {
      const { phases, last, s } = play(mode, [...events, ask(DECIDE)]);
      expect(phases.at(-1)).toBe('needsYou');
      expect(last).toEqual(['drop', 'tell r1', 'mic off']);
      for (const nothing of [DOWN, heard(900)]) expect(step(s, nothing)).toEqual([s, []]);
      const after = play(mode, [ask(null)], s);
      expect(after.phases).toEqual([events.length > 0 ? events.length > 1 ? 'speaking' : 'thinking' : 'ready']);
      expect(after.last).toEqual(mode === 'free' ? ['mic on'] : []);
    }
  });

  it('gets no half sentence: that stands in the field', () => {
    const cut = play('hold', [DOWN, SOUND, heard(700), ask(DECIDE)]);
    expect(cut.phases.at(-1)).toBe('writing');
    expect(cut.last).toEqual(['drop', 'tell r1', 'hear', 'mic off']);
    const { phases, last } = play('hold', [words('tak')], cut.s);
    expect(phases).toEqual(['needsYou']);
    expect(last).toEqual(['forget', 'keep tak', 'goOn']);
    expect(play('hold', [words('tak')], cut.s).s.hint).toBe('notSent');
    // A press without a word yet leaves nothing.
    expect(play('hold', [DOWN, ask(DECIDE)]).phases.at(-1)).toBe('needsYou');
  });

  it('may be a question that is answered by speaking', () => {
    const { phases, last, s } = play('free', [work(), ask(QUESTION)]);
    expect(phases.at(-1)).toBe('thinking');
    expect(last).toEqual(['tell q1']);
    expect(play('free', [heard(500), heard(500, 1200), words('druga')], s).last).toContain('send druga');
    // It came up during a speech: the user hears of it afterwards.
    expect(play('free', [heard(500), ask(QUESTION), heard(500, 1200), words('jeszcze testy')]).last).toEqual(['drop', 'forget', 'send jeszcze testy', 'tell q1', 'goOn']);
    // Away from its chat nobody can answer it, and back there it is read.
    const away = play('free', [ask({ kind: 'elsewhere', id: 'q1' })], s);
    expect(away.phases).toEqual(['needsYou']);
    expect(play('free', [ask(QUESTION)], away.s).last).toEqual(['tell q1', 'mic on']);
    expect(step(s, ask({ ...QUESTION }))).toEqual([s, []]);
  });
});

describe('the buttons', () => {
  it('stop the reading first, then the work', () => {
    const { s } = play('hold', [work(), reading()]);
    expect(play('hold', [{ type: 'stop' }], s).last).toEqual(['quiet']);
    const silent = play('hold', [reading(false)], s).s;
    expect(play('hold', [{ type: 'stop' }], silent).last).toEqual(['interrupt']);
    const idle = play('hold', [work(false)], silent).s;
    expect([canStop(s), canStop(silent), canStop(idle)]).toEqual([true, true, false]);
    expect(play('hold', [{ type: 'stop' }], idle).last).toEqual([]);
  });

  it('stop waiting for the words, whatever the engine does', () => {
    const { s } = play('free', [work(), SOUND, heard(900), heard(900, 1300)]);
    expect([phaseOf(s), canStop(s)]).toEqual(['writing', true]);
    const { s: after, last } = play('free', [{ type: 'stop' }], s);
    expect([phaseOf(after), last]).toEqual(['thinking', ['forget', 'goOn']]);
    expect(play('free', [{ type: 'text', turn: s.turn, text: 'too late', read: [] }], after).last).toEqual([]);
  });

  it.each<TalkEvent>([{ type: 'mode', mode: 'free' }, { type: 'broken', fault: 'engine' }, { type: 'mic', why: 'micGone' }, ask(DECIDE)])('close a microphone that is still warm: $type', (event) => {
    const { s, last } = play('hold', [DOWN, SOUND, UP, tail, words('Popraw testy')]);
    expect(last).not.toContain('mic off');
    const { last: after } = play('hold', [event], s);
    expect(after.filter((what) => what.startsWith('mic'))).toEqual(['mic off']);
  });

  it('change the way of speaking with another session, and go on reading', () => {
    const { phases, last, s } = play('free', [reading(), heard(500), { type: 'mode', mode: 'hold' }]);
    expect(phases.at(-1)).toBe('opening');
    expect(last).toEqual(['reopen', 'mic off', 'goOn']);
    expect(play('hold', [{ type: 'opened' }], s).phases).toEqual(['speaking']);
  });
});

describe('what goes wrong', () => {
  it('stops with a microphone that is gone, and keeps the words that were heard', () => {
    const gone = play('hold', [DOWN, SOUND, heard(800), { type: 'mic', why: 'micGone' }]);
    expect(gone.phases.at(-1)).toBe('stopped');
    expect(gone.last).toEqual(['hear', 'mic off']);
    expect(play('hold', [words('popraw')], gone.s).last).toContain('keep popraw');
    const again = play('hold', [{ type: 'retry' }, { type: 'opened' }], gone.s);
    expect(again.phases).toEqual(['opening', 'ready']);
    expect(again.all).toContain('reopen');
  });

  it('only says that the microphone is silent', () => {
    const { phases, s, last } = play('free', [{ type: 'mic', why: 'micSilent' }]);
    expect([phases, s.hint, last]).toEqual([['ready'], 'micSilent', []]);
  });

  it('goes on after the engine broke down once, and stops at the second time in a row', () => {
    const breaks = (turn: number): TalkEvent => ({ type: 'unheard', turn, fault: 'engine' });
    const once = play('free', [heard(500), heard(500, 1200), breaks]);
    expect([once.phases.at(-1), once.s.hint]).toEqual(['ready', 'engine']);
    expect(play('free', [heard(500), heard(500, 1200), breaks], once.s).phases.at(-1)).toBe('stopped');
    const well = play('free', [heard(500), heard(500, 1200), words('dobrze')], once.s);
    expect(play('free', [heard(500), heard(500, 1200), breaks], well.s).phases.at(-1)).toBe('ready');
    // The feed of the microphone broke down: it is opened again.
    expect(play('free', [{ type: 'mic', why: 'engine' }]).last).toEqual(['forget', 'mic off', 'mic on']);
    for (const fault of ['engine', 'gone'] as const) expect(play('hold', [reading(), { type: 'broken', fault }])).toMatchObject({ phases: ['speaking', 'stopped'], last: ['drop', 'mic off'] });
  });
});

describe('what the face does in a conversation', () => {
  it('listens, thinks, speaks and waits, and does what the chat says where the conversation has nothing to say', () => {
    const open = step(startOfTalk('free', 1200), { type: 'opened' })[0];
    const after = (...events: TalkEvent[]) => events.reduce((state, event) => step(state, event)[0], open);
    expect([open, after(heard(500)), after(work()), after(work(), reading()), after(ask(DECIDE)), after(work(), reading(), ask(QUESTION))].map(lifeOf))
      .toEqual(['listening', 'listening', 'thinking', 'speaking', 'waiting', 'speaking']);
    expect([lifeOf({ ...open, ear: 'writing' }), lifeOf({ ...open, isOpen: false }), lifeOf({ ...open, fault: 'engine' })]).toEqual(['thinking', null, null]);
  });
});
