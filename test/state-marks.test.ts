// @vitest-environment jsdom
// One word and one mark for each state (shared/stateMarks.ts), and the one drawing of them (components/StatusMark.tsx).
import { readFileSync, readdirSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { translate } from '../src/shared/i18n';
import { APP_STATES, MARK_COLORS, MARK_PARTS, markOf, wordOf, type MarkKind } from '../src/shared/stateMarks';
import { stateMessages } from '../src/shared/stateMessages';
import { cellMark, cellSays, type StatusDetailKind } from '../src/shared/statusDetail';
import { ATTENTION_KINDS, waitState } from '../src/shared/waiting';

vi.stubGlobal('mc', { platform: 'win32', on: () => () => undefined });
// By a name TypeScript does not follow: these tests are checked without JSX.
const drawing = '../src/renderer/src/components/StatusMark';
const { StatusMark } = await import(/* @vite-ignore */ drawing);
const threadMarks = '../src/renderer/src/agent/threadMarks';
const { StatusMark: ThreadMark } = await import(/* @vite-ignore */ threadMarks);

describe('the language of states', () => {
  it('has the marks of the table, in every place', () => {
    const marks = (place: Parameters<typeof markOf>[1]) => Object.fromEntries(APP_STATES.map((state) => [state, markOf(state, place)]));
    const table = { working: 'working', question: 'ask', permission: 'ask', missed: 'ask', done: 'done', failed: 'error', limit: 'limit', cutOff: 'ask', rest: null };
    expect(marks('cell')).toEqual(table);
    expect(marks('chat')).toEqual({ ...table, done: 'count' });
    expect(marks('desk')).toEqual({ ...table, done: 'count', working: 'pulse' });
  });

  it('has a word for each state but rest, with its detail', () => {
    expect(APP_STATES.filter((state) => wordOf(state) === null)).toEqual(['rest']);
    expect(wordOf('permission', { what: 'npm test' })).toEqual({ key: 'Czeka na zgodę: {what}', params: { what: 'npm test' } });
    // A cell knows the tool only: nobody has to know its name.
    expect(['Bash', 'Edit', 'WebFetch', 'Read', 'ExitPlanMode'].map((what) => wordOf('permission', { what })!.key))
      .toEqual(['polecenie', 'zmiana pliku', 'internet', 'odczyt pliku', 'plan'].map((word) => `Czeka na zgodę: ${word}`));
    expect(wordOf('permission', { what: 'mcp__github__create_issue' })!.params).toEqual({ what: 'create issue' });
    expect(wordOf('missed', { what: 'Bash' })).toEqual({ key: 'Nie doczekał się zgody: {what}', params: { what: 'Bash' } });
    expect(wordOf('limit', { time: '14:30' })).toEqual({ key: 'Limit do {time}', params: { time: '14:30' } });
    for (const state of APP_STATES) {
      const word = wordOf(state, { what: 'x', time: '1' });
      if (word) expect(Object.keys(stateMessages)).toContain(word.key);
    }
  });

  it('defines its words in one table only', () => {
    const dir = 'src/shared';
    const others = readdirSync(dir).filter((f) => f.endsWith('essages.ts') && f !== 'stateMessages.ts' && f !== 'messages.ts');
    const twice = others.flatMap((file) => {
      const text = readFileSync(`${dir}/${file}`, 'utf8');
      return Object.keys(stateMessages).filter((key) => text.includes(`\n  '${key}': [`)).map((key) => `${file}: ${key}`);
    });
    expect(twice).toEqual([]);
  });

  it('draws every mark in one piece of code, each in its own shape and with the colour of its token', () => {
    const kinds = Object.keys(MARK_PARTS) as MarkKind[];
    expect(new Set(kinds.map((kind) => JSON.stringify(MARK_PARTS[kind]))).size).toBe(kinds.length);
    const css = readFileSync('src/renderer/src/components/statusStyles.css', 'utf8');
    for (const kind of kinds) {
      const html = renderToStaticMarkup(createElement(StatusMark, { kind }));
      for (const { d } of MARK_PARTS[kind]) expect(html).toContain(d);
      const rule = [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].find(([, selector, body]) => new RegExp(`\\.smark\\.${kind}(?![\\w-])[^>]*$`).test(selector.trim()) && body.includes('color: var('));
      expect(rule?.[2], kind).toContain(`color: var(${MARK_COLORS[kind]})`);
    }
    // Nobody has to do anything about work or a limit: neither is a warning.
    expect([MARK_COLORS.working, MARK_COLORS.limit].filter((token) => token.startsWith('--status'))).toEqual([]);
  });

  it('is an image with a name where no text stands beside it, else decoration', () => {
    expect(renderToStaticMarkup(createElement(StatusMark, { kind: 'ask', label: 'Has a question' }))).toMatch(/role="img" aria-label="Has a question"/);
    expect(renderToStaticMarkup(createElement(StatusMark, { kind: 'ask' }))).toContain('aria-hidden="true"');
  });

  it('shows a cell whose turn ended on a limit with the clock, not as an error', () => {
    expect(cellMark(cellSays('waiting', { failure: 'usage-limit' }))).toBe('limit');
    expect(cellMark(cellSays('waiting', { failure: 'server_error' }))).toBe('error');
    expect(cellMark(cellSays('working', { failure: 'usage-limit' }))).toBe('working');
  });

  it('gives every wait of a cell the mark of its state, on the cell and in the lists', () => {
    // Codex asks for an approval as `input`.
    for (const kind of ATTENTION_KINDS) expect([cellMark(cellSays('waiting', { detail: { kind: kind as StatusDetailKind } })), markOf(waitState(kind), 'cell')], kind).toEqual(['ask', 'ask']);
    expect(cellMark(cellSays('waiting', { mark: { kind: 'done', since: 1 } }))).toBe('done');
    expect((['limit', 'error', 'failed', 'done'] as const).map((kind) => markOf(waitState(kind), 'cell'))).toEqual(['limit', 'error', 'error', 'done']);
    expect(waitState('interrupted')).toBe('rest');
  });

  it('takes the mark and the word of a chat from the same table', () => {
    const states = { working: 'working', error: 'failed', cutOff: 'cutOff', limit: 'limit' } as const;
    for (const [status, state] of Object.entries(states)) {
      const html = renderToStaticMarkup(createElement(ThreadMark, { status }));
      expect(html).toContain(`data-state="${markOf(state, 'chat')}"`);
      expect(html).toContain(`aria-label="${translate('en', wordOf(state)!.key)}"`);
    }
    expect(renderToStaticMarkup(createElement(ThreadMark, { status: 'idle' }))).toBe('');
    const asks = (thread: object) => renderToStaticMarkup(createElement(ThreadMark, { status: 'needsYou', threads: [thread] }));
    expect(asks({ status: 'idle', openQuestions: 1 })).toContain('aria-label="Has a question"');
    // It does not say yet what the request of its running session is.
    expect(asks({ status: 'needsYou', openQuestions: 1 })).toContain('aria-label="Waiting for you"');
  });
});
