// @vitest-environment jsdom
// The page of the update window (resources/update-splash/splash.js). The window can be there before the check has anything to
// say, so what it says while the page still asks for its texts must not be lost.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

const dir = join(__dirname, '../resources/update-splash');
const html = readFileSync(join(dir, 'index.html'), 'utf8');
const script = readFileSync(join(dir, 'splash.js'), 'utf8');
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
  new Function(script)();
});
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
