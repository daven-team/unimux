// @vitest-environment jsdom
// The words of a dictation in the field while they are said, and how loud it is beside them.
import { createElement } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from './helpers/dom';

// Computed paths keep tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let live: any; let levels: any; let content: any; let place: any; let meter: any;
let field: HTMLTextAreaElement;
let key = '';
let count = 0;
const text = () => content.contentOf(key).text;
/** As React does: the value of the field follows the content, and the caret goes to the end. */
let off = () => {};
const type = (now: string, caret = now.length) => { content.changeContent(key, { text: now }); field.setSelectionRange(caret, caret); };
const caret = () => [field.selectionStart, field.selectionEnd];

beforeAll(async () => {
  Object.assign(window, { mc: { platform: 'win32', on: () => () => {}, applyStateEdit: () => new Promise(() => {}), chat: { visible: vi.fn(), read: vi.fn(), list: async () => [] } } });
  const load = (path: string) => import(/* @vite-ignore */ src + path);
  live = await load('agent/voice/liveText');
  levels = await load('agent/voice/levels');
  content = await load('agent/composerContent');
  place = await load('agent/composerField');
  meter = await load('agent/voice/LevelMeter');
}, 60_000);
beforeEach(() => {
  key = `live${++count}`;
  field = document.body.appendChild(document.createElement('textarea'));
  place.setComposerField(field, key);
  off = content.useContents.subscribe((all: any) => { if (all[key] && field.value !== all[key].text) field.value = all[key].text; });
});
afterEach(() => { off(); field.remove(); place.setComposerField(null, key); });
const begin = (card: string | null = null) => live.liveText(() => key, card);

describe('the words while they are said', () => {
  it('come where the caret is, replace the ones of before, and the text that counts replaces them', () => {
    type('please  now', 7);
    const words = begin();
    words.show('look');
    expect([text(), caret()]).toEqual(['please look now', [11, 11]]);
    words.show('look at his');
    words.finish('Look at this.');
    expect([text(), caret()]).toEqual(['please Look at this. now', [20, 20]]);
  });

  it('keep their distance from the words around them', () => {
    type('onetwo', 3);
    const words = begin();
    words.show('and');
    expect(text()).toBe('one and two');
  });

  it('leave the caret of a user who types elsewhere, and what they type', () => {
    type('first. ');
    const words = begin();
    words.show('second');
    type('My first. second', 3);
    words.show('second one');
    expect([text(), caret()]).toEqual(['My first. second one', [3, 3]]);
    type('My first. second one!', 21);
    words.show('second one more');
    expect([text(), caret()]).toEqual(['My first. second one more!', [26, 26]]);
  });

  it('belong to the user once they change one: only later words are added', () => {
    type('');
    const words = begin();
    words.show('call Tom now');
    type('call Thomas now');
    words.show('call Tom now and then');
    expect(text()).toBe('call Thomas now and then');
    words.finish('Call Tom now, and then go.');
    expect(text()).toBe('call Thomas now and then go.');
  });

  it('are gone when it is dropped, with what was selected back in its place', () => {
    type('keep this');
    field.setSelectionRange(5, 9);
    const words = begin();
    words.show('that');
    expect(text()).toBe('keep that');
    words.drop();
    expect([text(), caret(), words.isThere()]).toEqual(['keep this', [5, 9], false]);
  });

  it('are taken back and brought again in one step, unless the text was changed since', () => {
    type('one ');
    const words = begin();
    words.show('tw');
    words.show('two');
    words.finish('Two.');
    expect([live.stepDictation(key, false), text(), live.stepDictation(key, false)]).toEqual([true, 'one ', false]);
    expect([live.stepDictation(key, true), text(), caret()]).toEqual([true, 'one Two.', [8, 8]]);
    type('one Two. Three');
    expect([live.stepDictation(key, false), text()]).toEqual([false, 'one Two. Three']);
  });

  it('wait while the message of the field is on its way', () => {
    type('');
    const words = begin();
    content.changeContent(key, { starting: true });
    words.show('later');
    words.finish('Later.');
    expect([text(), content.contentOf(key).later]).toEqual(['', 'Later.']);
  });
});

it('finds where a text was changed', () => {
  expect(live.changeOf('abc def', 'abc xdef')).toEqual({ from: 4, to: 4, by: 1 });
  expect(live.changeOf('aaa', 'aa')).toEqual({ from: 2, to: 3, by: -1 });
  expect(live.changeOf('same', 'same')).toEqual({ from: 4, to: 4, by: 0 });
});

describe('how loud it is', () => {
  it('is drawn without React, and only while there is something to draw', async () => {
    const frames: ((now: number) => void)[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: (now: number) => void) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const pen = { setTransform: vi.fn(), clearRect: vi.fn(), beginPath: vi.fn(), roundRect: vi.fn(), fill: vi.fn(), fillStyle: '' };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(pen as never);
    const frame = (now: number) => { for (const draw of frames.splice(0)) draw(now); };
    levels.quietLevels();
    const view = await mount(createElement(meter.LevelMeter, { bars: 4, height: 20 }));
    frame(performance.now() + 1000);
    expect([pen.fill.mock.calls.length, frames.length]).toEqual([1, 0]);
    levels.noteLevel(1);
    const { at } = levels.levelsNow();
    frame(at + 50);
    const tall = () => pen.roundRect.mock.calls.at(-1)![3];
    const half = tall();
    frame(at + 100);
    expect([half > 2, tall() > half, tall(), frames.length]).toEqual([true, true, 20, 1]);
    for (let i = 0; i < 5; i++) levels.noteLevel(0);
    frame(performance.now() + 1000);
    expect(frames).toEqual([]);
    await view.unmount();
    levels.noteLevel(1);
    expect(frames).toEqual([]);
    // Whoever wants nothing to move gets words in its place.
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const still = await mount(createElement(meter.LevelMeter, { bars: 4 }));
    levels.noteLevel(1);
    expect(frames).toEqual([]);
    await still.unmount();
    vi.unstubAllGlobals();
  });
});
