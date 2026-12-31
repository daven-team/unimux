// @vitest-environment jsdom
// The page of the update window (resources/update-splash/splash.js). The window can be there before the check has anything to
// say, so what it says while the page still asks for its texts must not be lost.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const dir = join(__dirname, '../resources/update-splash');
const html = readFileSync(join(dir, 'index.html'), 'utf8');
const script = readFileSync(join(dir, 'splash.js'), 'utf8');
const faces = readFileSync(join(dir, 'splash-faces.js'), 'utf8');
const checking = { stage: 'checking', percent: 0, message: '', title: 'Checking', versions: '1.2.8', hint: '', closable: true };
const ask = { stage: 'ask', percent: 0, message: 'Install it now?', title: 'Version 1.3.0', versions: '1.2.8 → 1.3.0', hint: 'Later', closable: true, primary: 'Install', secondary: 'Later' };

let answer: (info: object) => void;
let say: (state: object) => void;
const text = (id: string) => document.getElementById(id)!.textContent;

beforeEach(() => {
  document.documentElement.innerHTML = html.replace(/<script[^>]*>[\s\S]*?<\/script>/g, '');
  const listeners: Array<(state: object) => void> = [];
  say = (state) => listeners.forEach((listener) => listener(state));
  (window as any).updateSplash = { init: () => new Promise((resolve) => { answer = resolve; }), onState: (cb: (state: object) => void) => listeners.push(cb), close: () => undefined, open: () => undefined };
  // Another system lets things move; here nothing does unless a test says so.
  delete (window as any).matchMedia;
  new Function(faces)();
  new Function(script)();
});
afterEach(() => { vi.useRealTimers(); });
/** The page once it has its texts. */
async function start() {
  answer({ ...info, title: 'Updating to version 1.3.0', state: undefined });
  await Promise.resolve(); await Promise.resolve();
}
const info = { title: 'Checking', hint: '', fromVersion: '1.2.8', version: '', state: checking, open: '', close: 'Close' };

describe('the page of the update window', () => {
  it('shows the question that came while it asked for its texts', async () => {
    say(ask);
    answer(info);
    await Promise.resolve(); await Promise.resolve();
    expect([text('title'), text('open'), document.getElementById('actions')!.hidden]).toEqual(['Version 1.3.0', 'Install', false]);
  });

  it('starts with what it is told and follows what comes later', async () => {
    answer(info);
    await Promise.resolve(); await Promise.resolve();
    expect([text('title'), document.getElementById('actions')!.hidden]).toEqual(['Checking', true]);
    say(ask);
    expect([text('title'), text('close'), document.getElementById('actions')!.hidden]).toEqual(['Version 1.3.0', 'Later', false]);
  });
});

const at = (stage: string, percent: number, more: object = {}) => ({ stage, percent, message: stage, title: 'Updating', versions: '1.2.8 → 1.3.0', hint: 'Stay', ...more });
const el = (id: string) => document.getElementById(id)!;
/** Where the parts of the new logo are: not here yet, carried by a face or in their place. And whether the old logo still stands. */
const parts = () => [...el('parts').children].map((part) => (part.classList.contains('is-placed') ? 'placed' : part.classList.contains('is-held') ? 'held' : 'away')).join(' ');
const isOld = () => !document.querySelector('.old')!.classList.contains('is-gone');
const eyes = () => [...document.querySelectorAll('.eyes path')].map((path) => {
  const looks: Record<string, [number, string]> = Object.assign({}, ...(window as any).splashFaces.map((face: any, i: number) => Object.fromEntries(Object.entries(face.looks).map(([look, means]) => [`${i} ${look}`, means]))));
  return Object.entries(looks).find(([, [, outline]]) => outline === path.getAttribute('d'))?.[0].split(' ')[1];
});

describe('the scene of the update window', () => {
  it('tells the update: the parts come, the old logo goes when unimux has closed, the new one is put together', async () => {
    await start();
    const told = ([['checking', 0], ['downloading', 10], ['downloading', 65], ['downloading', 100], ['preparing', 4], ['closing', 12], ['installing', 20], ['installing', 50], ['installing', 80], ['launching', 92], ['done', 100]] as const)
      .map(([stage, percent]) => { say(at(stage, percent)); return `${stage} ${percent}: ${isOld() ? 'old, ' : ''}${parts()}`; });
    expect(told).toEqual([
      'checking 0: old, away away away', 'downloading 10: old, away away away', 'downloading 65: old, held held away', 'downloading 100: old, held held held',
      'preparing 4: old, held held held', 'closing 12: held held held', 'installing 20: held held held', 'installing 50: placed held held', 'installing 80: placed held placed',
      'launching 92: placed placed placed', 'done 100: placed placed placed',
    ]);
  });

  it('leaves the parts where an error found them, and offers a way on', async () => {
    await start();
    say(at('installing', 50));
    say(at('error', 50, { message: 'Failed', detail: 'Start it yourself' }));
    expect([parts(), eyes(), el('actions').hidden, text('hint')]).toEqual(['placed held held', ['sad', 'sad', 'sad'], false, 'Start it yourself']);
  });

  it('shows in the faces how it goes, also where nothing may move', async () => {
    await start();
    const looks = ['checking', 'ask', 'installing', 'launching', 'done', 'failed'].map((stage) => { say(at(stage, 50)); return `${stage} ${eyes().join(' ')}`; });
    expect(looks).toEqual(['checking open open open', 'ask wide wide wide', 'installing open open open', 'launching wide wide wide', 'done happy happy happy', 'failed sad sad sad']);
  });

  it('counts only the download: what the installer does is an estimate', async () => {
    await start();
    say(at('downloading', 42.4));
    expect([el('percent').hidden, text('percent'), el('meter').getAttribute('aria-valuenow')]).toEqual([false, '42%', '42']);
    say(at('downloading', 100, { closable: false }));
    expect([el('percent').hidden, el('meter').hasAttribute('aria-valuenow'), el('dismiss').hidden]).toEqual([true, false, true]);
    say(at('installing', 50));
    expect([el('percent').hidden, el('meter').hasAttribute('aria-valuenow'), el('fill').style.transform]).toEqual([true, false, 'translateX(-50%)']);
  });

  it('says that the line is slow once no news of the download comes, and takes it back with the next', async () => {
    await start();
    vi.useFakeTimers();
    say(at('downloading', 42, { hint: 'On the way', slow: 'Slow' }));
    vi.advanceTimersByTime(11_000);
    expect(text('hint')).toBe('On the way');
    vi.advanceTimersByTime(2000);
    expect(text('hint')).toBe('Slow');
    say(at('downloading', 43, { hint: 'On the way', slow: 'Slow' }));
    expect(text('hint')).toBe('On the way');
    say(at('downloading', 100, { closable: false }));
    vi.advanceTimersByTime(20_000);
    expect(text('hint')).toBe('Stay');
  });

  it('says the words to a screen reader once, not at every push', async () => {
    await start();
    say(at('installing', 50));
    const changes = vi.fn();
    const watch = new MutationObserver(changes);
    watch.observe(el('status'), { childList: true, characterData: true, subtree: true });
    say(at('installing', 51));
    await Promise.resolve();
    expect(changes).not.toHaveBeenCalled();
    expect(el('status').getAttribute('aria-live')).toBe('polite');
    expect(el('scene').getAttribute('aria-hidden')).toBe('true');
    watch.disconnect();
  });
});

describe('the pictures of the faces', () => {
  it('come after the window has opened, and no eyes are there without a body', () => {
    const pictures = [...document.querySelectorAll<HTMLImageElement>('.face img')];
    expect(pictures).toHaveLength(3);
    const seats = () => document.querySelectorAll('.face.is-here').length;
    expect(seats()).toBe(0);
    pictures[0].dispatchEvent(new Event('load'));
    expect(seats()).toBe(1);
    // Asked for at the load of the page, which is what brings the window up.
    Object.defineProperty(document, 'readyState', { configurable: true, value: 'interactive' });
    document.getElementById('scene')!.querySelectorAll('.face').forEach((seat) => seat.remove());
    new Function(script)();
    const asked = () => [...document.querySelectorAll<HTMLImageElement>('.face img')].filter((picture) => picture.src !== '').length;
    expect(asked()).toBe(0);
    window.dispatchEvent(new Event('load'));
    expect(asked()).toBe(3);
    delete (document as any).readyState;
  });
});

describe('the faces at rest', () => {
  const timers = () => vi.getTimerCount();
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    (window as any).matchMedia = () => ({ matches: false });
    await start();
  });

  it('go on while something happens and stand still where nothing does', () => {
    say(at('installing', 50));
    vi.advanceTimersByTime(20_000);
    expect(timers()).toBe(1);
    for (const stage of ['checking', 'ask', 'error']) {
      say(at(stage, 0));
      expect(timers(), stage).toBe(1);
      vi.advanceTimersByTime(20_000);
      expect(timers(), stage).toBe(0);
    }
  });

  it('do nothing where less motion is asked for', () => {
    (window as any).matchMedia = () => ({ matches: true });
    vi.advanceTimersByTime(1000);
    say(at('installing', 50));
    expect(timers()).toBe(0);
  });

  it('stop when the user sends the window away, until it comes back with an error', () => {
    say(at('installing', 50));
    say(at('installing', 50, { closable: false }));
    vi.advanceTimersByTime(1000);
    say(at('installing', 60));
    say(at('launching', 92));
    expect(timers()).toBe(0);
    say(at('error', 92));
    expect(timers()).toBe(1);
  });

  it('get tired of a long wait, all but one', () => {
    say(at('installing', 50));
    vi.advanceTimersByTime(45_000);
    expect(eyes()).toEqual(['shut', 'open', 'open']);
    vi.advanceTimersByTime(300_000);
    expect(eyes()).toEqual(['shut', 'shut', 'open']);
    say(at('launching', 92));
    expect(eyes()).toEqual(['wide', 'wide', 'wide']);
  });
});
