// @vitest-environment jsdom
/** A call of the tool that asks the user, in the steps of a turn: the questions and answers, no JSON. */
import { beforeAll, expect, it } from 'vitest';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const file = '../src/renderer/src/agent/cards/AnsweredQuestions';
let questionsOfCall: any;
beforeAll(async () => {
  Object.assign(window, { mc: { platform: 'win32', on: () => () => undefined } });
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

it('leaves any other call and a cut input as they are', () => {
  for (const other of [{ name: 'Read' }, { server: 'mine' }, { inputSummary: '{"questions":[{"quest...' }, { inputSummary: 'null' }, { inputSummary: '{"questions":[]}' }]) expect(questionsOfCall(call(other))).toBeNull();
});
