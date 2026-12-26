// The one button that brings a branch level with the server: what it does, what it says, and the question before every push.
import { describe, expect, it } from 'vitest';
import { changeStarts, pushQuestion, syncPlan, syncText } from '../src/shared/gitUi';
import { validateGitRequest } from '../src/shared/git';
import { translate } from '../src/shared/i18n';

const push = { remote: 'origin', branch: 'main', url: 'https://example.com/r.git', urlId: 'abcdef0123456789', setUpstream: false };
const state = (extra: object = {}) => ({ upstream: 'origin/main', ahead: 0, behind: 0, push, ...extra }) as Parameters<typeof syncPlan>[0];
const tr = ((key: never, params: never) => translate('pl', key, params)) as unknown as Parameters<typeof syncText>[0];

describe('Synchronizuj', () => {
  it('looks, pulls, pushes, or pulls and then pushes', () => {
    expect(syncPlan(state())).toEqual(['look']);
    expect(syncPlan(state({ behind: 2 }))).toEqual(['pull']);
    expect(syncPlan(state({ ahead: 1 }))).toEqual(['push']);
    expect(syncPlan(state({ behind: 2, ahead: 1 }))).toEqual(['pull', 'push']);
  });

  it('sends a branch the server does not have yet, and nothing where there is no place to send it to', () => {
    expect(syncPlan(state({ upstream: null, push: { ...push, setUpstream: true } }))).toEqual(['push']);
    expect(syncPlan(state({ push: null, ahead: 3 }))).toEqual(['look']);
    expect(syncPlan(state({ push: null, ahead: 3, behind: 1 }))).toEqual(['pull']);
    // Without a branch to follow there is nothing to pull.
    expect(syncPlan(state({ upstream: null, behind: 4 }))).toEqual(['look']);
  });

  it('says what it does now', () => {
    expect(syncText(tr, state())).toBeNull();
    expect(syncText(tr, state({ behind: 2, ahead: 1 }))).toBe('Pobierz 2, wyślij 1');
    expect(syncText(tr, state({ behind: 2 }))).toBe('Pobierz 2');
    expect(syncText(tr, state({ ahead: 5 }))).toBe('Wyślij 5');
    expect(syncText(tr, state({ upstream: null, push: { ...push, setUpstream: true } }))).toBe('Wyślij gałąź');
  });

  it('asks before a push with the number of commits, the branch and the place', () => {
    const titles = [1, 3, 5, 0].map((ahead) => pushQuestion(tr, { branch: 'nowa', ahead }, push).title);
    expect(titles).toEqual(['Wysłać 1 commit?', 'Wysłać 3 commity?', 'Wysłać 5 commitów?', 'Wysłać gałąź?']);
    expect(pushQuestion(tr, { branch: 'nowa', ahead: 1 }, push).body).toBe('Gałąź nowa trafi do origin/main (https://example.com/r.git).');
  });

  it('counts the commits of the user and names the one that a pull has just made', () => {
    const { title, body } = pushQuestion(tr, { branch: 'nowa', ahead: 4 }, push, true);
    expect(title).toBe('Wysłać 3 commity?');
    expect(body.split('\n')).toEqual(['Razem z nimi idzie nowy commit, który łączy obie strony.', 'Gałąź nowa trafi do origin/main (https://example.com/r.git).']);
  });

  it('joins two histories only when it is asked for', () => {
    const check = (channel: 'pull' | 'fetch', extra: object) => validateGitRequest(channel, { requestId: 'req-12345678', ...extra });
    expect(check('pull', { merge: true })).toEqual({ ok: true, value: { requestId: 'req-12345678', merge: true } });
    expect(check('pull', { merge: false })).toEqual({ ok: true, value: { requestId: 'req-12345678' } });
    expect(check('pull', { merge: 'yes' }).ok).toBe(false);
    expect(check('fetch', { merge: true })).toEqual({ ok: true, value: { requestId: 'req-12345678' } });
  });
});

it('finds where each change of a diff starts', () => {
  const lines = ['hunk', 'ctx', 'del', 'add', 'ctx', 'add', 'hunk', 'del'].map((kind) => ({ kind })) as Parameters<typeof changeStarts>[0];
  expect(changeStarts(lines)).toEqual([2, 5, 7]);
  expect(changeStarts([])).toEqual([]);
});
