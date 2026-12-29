// @vitest-environment jsdom
/** A call of the tool that asks the user, in the steps of a turn: the questions and answers, no JSON. */
import { beforeAll, expect, it } from 'vitest';
import { mount } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const file = '../src/renderer/src/agent/cards/AnsweredQuestions';
const storeFile = '../src/renderer/src/store';
const toolCard = '../src/renderer/src/agent/cards/ToolCallCard';
let questionsOfCall: any;
beforeAll(async () => {
  Object.assign(window, { mc: { platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined) } });
  ({ questionsOfCall } = await import(/* @vite-ignore */ file));
});

const call = (more: object = {}) => ({
  server: null, name: 'AskUserQuestion', inputSummary: JSON.stringify({ questions: [{ question: 'Which "one"?', options: [] }, { question: 'Where?' }] }), resultSummary: null, ...more,
});

it('reads the questions and the answers of the user', () => {
  const answered = 'User has answered your questions: "Which "one"?"="a, "b" or c", "Where?"="here". You can now continue with the user\'s answers in mind.';
  expect(questionsOfCall(call({ resultSummary: answered }))).toEqual({ questions: [{ text: 'Which "one"?', answer: 'a, "b" or c' }, { text: 'Where?', answer: 'here' }], isWhole: true });
  expect(questionsOfCall(call({ resultSummary: '"Which "one"?"="a", "Where?"="b"' })).questions.map((q: any) => q.answer)).toEqual(['a', 'b']);
});

it('has the questions alone while there is no answer', () => {
  for (const resultSummary of [null, 'The user denied this.']) {
    expect(questionsOfCall(call({ resultSummary }))).toEqual({ questions: [{ text: 'Which "one"?', answer: undefined }, { text: 'Where?', answer: undefined }], isWhole: false });
  }
});

it('leaves any other call as it is', () => {
  for (const other of [{ name: 'Read' }, { server: 'mine' }]) expect(questionsOfCall(call(other))).toBeNull();
});

it('shows the result and no JSON for a call of an older log whose input was cut', async () => {
  const React = await import('react');
  const { ToolCallCard } = await import(/* @vite-ignore */ toolCard);
  const { update } = await import(/* @vite-ignore */ storeFile);
  update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en' } }));
  for (const inputSummary of ['{"questions":[{"quest...', 'null', '{"questions":[]}']) {
    const item = { kind: 'toolCall', id: 'c', turnId: 't:1', startedAt: 1, endedAt: 2, isError: false, ...call({ inputSummary, resultSummary: 'You said: here' }) };
    const mounted = await mount(React.createElement(ToolCallCard, { entry: { kind: 'item', item, streaming: false } }));
    expect(mounted.container.textContent).toBe('Agent questionYou said: here');
    await mounted.unmount();
  }
});

it('shows the question and the answer of one that was asked in the chat, and says when there was none', async () => {
  const React = await import('react');
  const card = '../src/renderer/src/agent/cards/ApprovalCard';
  const { QuestionRow } = await import(/* @vite-ignore */ card);
  const { update } = await import(/* @vite-ignore */ storeFile);
  update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en' } }));
  const item = { id: 'i', turnId: 't', startedAt: 1, endedAt: 2, kind: 'question', questions: [{ id: '1', text: 'Which base?', choices: ['SQLite', 'Postgres'] }, { id: '2', text: 'Why?' }] };
  const view = await mount(React.createElement('div', null,
    React.createElement(QuestionRow, { item: { ...item, state: 'answered', answers: { 1: 'Postgres', 2: 'It is there' } } }),
    React.createElement(QuestionRow, { item: { ...item, state: 'closed' } }),
    React.createElement(QuestionRow, { item: { ...item, state: 'answered', answers: { 1: 'Postgres' } } })));
  const [answered, closed, skipped] = view.container.querySelectorAll('.chat-outcome');
  expect(answered!.textContent).toMatch(/^AnsweredWhich base\?\s*PostgresWhy\?\s*It is there$/);
  expect(closed!.textContent).toMatch(/Which base\? Why\?$/);
  expect(skipped!.textContent).toMatch(/Why\? \(skipped\)$/);
  await view.unmount();
});
