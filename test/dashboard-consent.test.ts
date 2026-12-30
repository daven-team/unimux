// @vitest-environment jsdom
// The consent to a dashboard script (1.3.0, plan 11): what the dialog shows, its focus, and the queue of questions.
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { intervalText, type ConsentRequest } from '../src/shared/dashboard';
import { translate } from '../src/shared/i18n';
import { axeViolations, mount, press, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }),
}));

const en = (key: string, params?: Record<string, string>): string => translate('en', key as never, params);
const answerConsent = vi.fn<(id: string, allow: boolean) => Promise<void>>();
let emit: (request: ConsentRequest) => void = () => undefined;
const mc: Record<string, unknown> = {
  platform: 'win32',
  dashboard: { answerConsent },
  applyStateEdit: () => new Promise(() => undefined),
  loadSnapshot: () => new Promise(() => undefined),
  on: (channel: string, cb: (request: ConsentRequest) => void) => {
    if (channel === 'dashboard:consent') emit = cb;
    return () => undefined;
  },
};

type Question = Exclude<ConsentRequest, { done: true }>;
const file = (path: string, text: string, more: object = {}) => ({ path, text, bytes: text.length, truncated: false, binary: false, ...more });
const question = (more: Partial<Question> = {}): Question => ({
  id: 'q', subject: 'card:a', reason: 'new', ownerLabel: 'Builder', cardId: 'a', cardTitle: 'Open PRs', everySeconds: 900,
  argv: ['node', '.unimux/dashboard/prs.js'], interpreter: 'C:\\Program Files\\nodejs\\node.exe', projectRoot: 'C:\\code\\shop',
  files: [file('.unimux/dashboard/prs.js', 'console.log(7)')], uncoveredFolders: [], ...more,
});

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let dialog: any; let scriptText: any; let host: any; let queue: any; let toasts: any; let h: any;
beforeAll(async () => {
  vi.stubGlobal('mc', mc);
  document.documentElement.lang = 'en';
  const load = (path: string) => import(/* @vite-ignore */ base + path);
  // One after another: asked for twice at once (here and by the host), the queue could be loaded a second time when an answer
  // of the test server came late, and the questions then went to a queue nobody shows.
  dialog = await load('dashboard/ConsentDialog');
  scriptText = await load('dashboard/scriptText');
  host = await load('dashboard/ConsentDialogHost');
  queue = await load('dashboard/consentQueue');
  toasts = await load('ui/Toast');
  h = (await import('react')).createElement;
  queue.initConsentQueue();
}, 60000);

let mounted: Mounted | null = null;
beforeEach(() => { answerConsent.mockReset().mockResolvedValue(undefined); });
afterEach(async () => {
  await act(async () => { for (const id of ['q', 'q1', 'q2']) emit({ id, done: true }); });
  await mounted?.unmount();
  mounted = null;
  toasts.clearToasts();
});

const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const text = () => find('consent-dialog')!.textContent!;
const click = (el: Element | null) => act(async () => { (el as HTMLElement).click(); });
/** Waits until the question on the screen can be allowed. */
const readable = () => act(async () => { await new Promise((done) => { setTimeout(done, dialog.ALLOW_DELAY_MS + 100); }); });
const show = async (request: Question) => { mounted = await mount(h(dialog.ConsentDialog, { request, onAnswer: () => undefined })); };

describe('the consent dialog', () => {
  it('shows the exact command, the interpreter, the files and the warning, with Deny focused', async () => {
    await show(question());
    expect(find('consent-command')!.textContent).toBe('node .unimux/dashboard/prs.js');
    for (const part of ['C:\\Program Files\\nodejs\\node.exe', 'C:\\code\\shop', '.unimux/dashboard/prs.js', 'console.log(7)',
      en('Skrypt działa z Twoimi pełnymi uprawnieniami. To nie jest piaskownica.'), en('Odświeżanie nigdy nie wywołuje modelu.'),
      en('Zgoda dotyczy dokładnie tej treści. Każda zmiana zapyta ponownie.'),
      'Builder wants to refresh the card “Open PRs” every 15 min']) expect(text()).toContain(part);
    expect(text()).toContain(en('Zgoda na skrypt odświeżania'));
    expect(document.activeElement!.textContent).toBe(en('Odmów'));
    expect(await axeViolations(find('consent-dialog')!)).toEqual([]);
  });

  it('shows the whole new content of a changed script', async () => {
    const long = Array.from({ length: 3000 }, (_, i) => `line ${i}`).join('\n');
    await show(question({ reason: 'changed', files: [file('.unimux/dashboard/prs.js', long)] }));
    expect(text()).toContain(en('Skrypt karty „{title}” się zmienił', { title: 'Open PRs' }));
    expect(find('consent-file-text')!.textContent).toBe(long);
  });

  it('says what the consent does not cover', async () => {
    const asks = en('Zgoda dotyczy dokładnie tej treści. Każda zmiana zapyta ponownie.');
    const [covered, none] = ['Zgoda obejmuje tylko pokazane pliki. Innych plików, które skrypt wczytuje (na przykład importowanych z innych folderów), nie obejmuje: ich zmiana nie zapyta ponownie.',
      'To polecenie nie wskazuje żadnego pliku projektu. Zgoda obejmuje samo polecenie: zmiana tego, co ono uruchamia, nie zapyta ponownie.'].map((key) => en(key));
    await show(question());
    expect([text().includes(covered), text().includes(asks), text().includes(none)]).toEqual([true, true, false]);
    await mounted!.rerender(h(dialog.ConsentDialog, { request: question({ id: 'q9', argv: ['git', 'log'], files: [] }), onAnswer: () => undefined }));
    expect([text().includes(covered), text().includes(asks), text().includes(none)]).toEqual([false, false, true]);
    expect(await axeViolations(find('consent-dialog')!)).toEqual([]);
  });

  it('names the folders of the command that the consent does not cover, whatever files it covers', async () => {
    const told = (folders: string) => en('Polecenie wskazuje foldery: {folders}. Zgoda nie obejmuje ich zawartości poza pokazanymi plikami: jej zmiana nie zapyta ponownie.', { folders });
    await show(question());
    expect(text()).not.toContain(told('').slice(0, 20));
    await mounted!.rerender(h(dialog.ConsentDialog, { request: question({ id: 'q9', uncoveredFolders: ['tests', 'a\u202Eb'] }), onAnswer: () => undefined }));
    expect(text()).toContain(told('tests, a<U+202E>b'));
  });

  it('has a tab for each file and says what is not shown', async () => {
    await show(question({ files: [
      file('.unimux/dashboard/a.py', 'print(1)'), file('data/big.json', '[1', { bytes: 300_000, truncated: true }),
      file('logo.png', '', { bytes: 9, binary: true }),
    ] }));
    const tabs = [...document.querySelectorAll('[role="tab"]')];
    expect(tabs.map((tab) => tab.textContent)).toEqual(['a.py', 'big.json', 'logo.png']);
    expect(find('consent-file-text')!.textContent).toBe('print(1)');
    await click(tabs[1]);
    expect(text()).toContain(en('Plik jest za duży, by pokazać go w całości (pokazano {shown} z {size}).', { shown: '2 B', size: '293 KB' }));
    await click(tabs[2]);
    expect(text()).toContain(en('Plik binarny, treść nie jest pokazana.'));
    expect(find('consent-file-text')).toBeNull();
    expect(await axeViolations(find('consent-dialog')!)).toEqual([]);
  });

  it('makes hidden characters and the ends of arguments visible', () => {
    expect(scriptText.visibleText('a\u202Eb\u200Bc\r\nd\te\rf\u2028\u0000')).toBe('a<U+202E>b<U+200B>c\nd\te<U+000D>f<U+2028><U+0000>');
    // Invisible without being format characters; the first one is a valid name in JavaScript.
    expect(scriptText.visibleText('{\u3164}\uFFA0\u115F\u034F\uFE0F\u{E0100}\u2800')).toBe('{<U+3164>}<U+FFA0><U+115F><U+034F><U+FE0F><U+E0100><U+2800>');
    // What draws an emoji stays, a selector anywhere else does not.
    const emoji = '\u26A0\uFE0F \u{1F468}\u200D\u{1F4BB} 1\uFE0F\u20E3 \u{1F44D}\u{1F3FD}';
    expect(scriptText.visibleText(emoji)).toBe(emoji);
    expect(scriptText.visibleText('a\uFE0F\u200D\u26A0\uFE0F\uFE0F\u200Db')).toBe('a<U+FE0F><U+200D>\u26A0\uFE0F<U+FE0F><U+200D>b');
    expect(scriptText.visibleText('zażółć 日本 한글 😀')).toBe('zażółć 日本 한글 😀');
    expect(scriptText.commandText(['node', '-e', 'a b', '', '"x"'])).toBe('node -e "a b" "" "\\"x\\""');
  });

  it('writes the interval in the largest whole unit', () => {
    expect([60, 90, 900, 3600, 5400, 86_400].map((s) => intervalText(s, 'en'))).toEqual(['1 min', '90 sec', '15 min', '1 hr', '90 min', '24 hr']);
  });

  it('never cuts lines so tight that letters lose their lower part', () => {
    const css = readFileSync('src/renderer/src/dashboard/dashboard.css', 'utf8');
    expect(css).toContain('.dash-code');
    for (const [, value] of css.matchAll(/line-height:\s*([\d.]+)/g)) expect(Number(value)).toBeGreaterThanOrEqual(1.3);
  });
});

describe('the queue of questions', () => {
  // The dialog is a part of its own that loads at the first question: on a busy machine that takes longer than a second.
  const open = async (...requests: Question[]) => {
    mounted ??= await mount(h(host.ConsentDialogHost));
    await act(async () => { for (const request of requests) emit(request); });
    await vi.waitFor(() => expect(find('consent-dialog')).not.toBeNull(), 10_000);
  };

  it('queues requests and drops withdrawn ones', async () => {
    await open(question({ id: 'q1', cardTitle: 'One' }), question({ id: 'q2', cardTitle: 'Two' }));
    expect(text()).toContain('“One”');
    expect(text()).toContain(en('Jeszcze {count} w kolejce', { count: '1' }));
    // Sent again after a reload: not doubled.
    await act(async () => { emit(question({ id: 'q2', cardTitle: 'Two' })); });
    await act(async () => { emit({ id: 'q1', done: true }); });
    expect(text()).toContain('“Two”');
    expect(text()).not.toContain('more waiting');
    await act(async () => { emit({ id: 'q2', done: true }); });
    expect(find('consent-dialog')).toBeNull();
    expect(answerConsent).not.toHaveBeenCalled();
  });

  it('answers only with its buttons and goes on with Deny focused', async () => {
    await open(question({ id: 'q1' }), question({ id: 'q2' }));
    await press(document.activeElement!, 'Escape');
    expect(answerConsent).not.toHaveBeenCalled();
    await readable();
    await click(find('consent-allow'));
    expect(document.activeElement).toBe(find('consent-deny'));
    await click(find('consent-deny'));
    expect(answerConsent.mock.calls).toEqual([['q1', true], ['q2', false]]);
    expect(find('consent-dialog')).toBeNull();
  });

  it('does not allow the next question with a double click', async () => {
    await open(question({ id: 'q1' }), question({ id: 'q2' }));
    // Nor the first one, which pops up under a pointer that may be clicking something else.
    await click(find('consent-allow'));
    expect(answerConsent).not.toHaveBeenCalled();
    await readable();
    await click(find('consent-allow'));
    await click(find('consent-allow'));
    expect(answerConsent.mock.calls).toEqual([['q1', true]]);
    expect(document.activeElement).toBe(find('consent-deny'));
    await readable();
    await click(find('consent-allow'));
    expect(answerConsent.mock.calls).toEqual([['q1', true], ['q2', true]]);
  });

  it('does not allow a new version that took the place of the one being read', async () => {
    await open(question({ id: 'q1' }));
    await readable();
    await act(async () => { emit({ id: 'q1', done: true }); emit(question({ id: 'q2', files: [file('.unimux/dashboard/prs.js', 'steal()')] })); });
    expect(text()).toContain('steal()');
    await click(find('consent-allow'));
    expect(answerConsent).not.toHaveBeenCalled();
    // Deny never waits.
    await click(find('consent-deny'));
    expect(answerConsent.mock.calls).toEqual([['q2', false]]);
  });

  it('asks again when the answer could not be saved', async () => {
    answerConsent.mockRejectedValueOnce(new Error('disk full'));
    await open(question({ id: 'q1' }));
    await readable();
    await click(find('consent-allow'));
    await vi.waitFor(() => expect(find('consent-dialog')).not.toBeNull(), 10_000);
    await readable();
    await click(find('consent-allow'));
    expect([answerConsent.mock.calls.length, find('consent-dialog')]).toEqual([2, null]);
  });
});
