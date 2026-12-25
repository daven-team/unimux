import { describe, expect, it } from 'vitest';
import type { GitOpSummary } from '../src/shared/git';
import { GIT_ERROR_CHARS, GIT_ERROR_LINES, gitDoneText, gitErrorText, shortGitError } from '../src/shared/gitSummary';
import { translate } from '../src/shared/i18n';

const say = (summary?: GitOpSummary, language: 'pl' | 'en' = 'pl') =>
  gitDoneText((key, params) => translate(language, key, params), 'Pull', { message: 'Updating files: 90% (2208/2453)', ...(summary ? { summary } : {}) });

describe('the sentence after a Git action', () => {
  it('says what a pull, a fetch, a push, a commit and a switch did', () => {
    expect(say({ kind: 'pulled', commits: 12, files: 2453 })).toBe('Pobrane commity: 12, zmienione pliki: 2453');
    expect(say({ kind: 'pulled', commits: 12, files: null })).toBe('Pobrane commity: 12');
    expect(say({ kind: 'pulled', commits: 0, files: 0 })).toBe('Wszystko aktualne.');
    expect(say({ kind: 'fetched', updated: true, behind: 3 })).toBe('Nowe commity: 3. Pobierzesz je przez Pull.');
    expect(say({ kind: 'fetched', updated: false, behind: 0 })).toBe('Nic nowego.');
    expect(say({ kind: 'fetched', updated: false, behind: null })).toBe('Nic nowego.');
    expect(say({ kind: 'fetched', updated: true, behind: 0 })).toContain('Twoja gałąź jest aktualna.');
    expect(say({ kind: 'fetched', updated: true, behind: null })).toBe('Pobrano nowości ze zdalnego repozytorium.');
    expect(say({ kind: 'pushed', target: 'origin/main', commits: 3, created: false })).toBe('Wysłane commity: 3, cel: origin/main');
    expect(say({ kind: 'pushed', target: 'origin/main', commits: 0, created: false })).toBe('Wszystko jest już na origin/main.');
    expect(say({ kind: 'pushed', target: 'origin/new', commits: 0, created: true })).toBe('Wysłano gałąź na origin/new.');
    expect(say({ kind: 'pushed', target: 'origin/main', commits: null, created: false })).toBe('Wysłano gałąź na origin/main.');
    expect(say({ kind: 'committed', hash: 'abc1234', subject: 'Fix {it}' })).toBe('Commit abc1234: Fix {it}');
    expect(say({ kind: 'switched', branch: 'feature/x' })).toBe('Bieżąca gałąź: feature/x');
    expect(say({ kind: 'pulled', commits: 12, files: 2453 }, 'en')).toBe('Commits pulled: 12, files changed: 2453');
  });
  it('never falls back to the words of git', () => {
    expect(say()).toBe('Pull: gotowe');
  });
});

describe('a git error', () => {
  it('keeps the reason and drops what git says about its way', () => {
    const push = "To https://github.com/a/b.git\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs to 'https://github.com/a/b.git'";
    expect(shortGitError(push)).toEqual({ text: "! [rejected]        main -> main (fetch first)\nerror: failed to push some refs to 'https://github.com/a/b.git'", cut: false });
    const pull = 'From https://github.com/a/b\n   abc1234..def5678  main       -> origin/main\n * [new branch]      x          -> origin/x\n * [new tag]         v1         -> v1\nfatal: Not possible to fast-forward, aborting.';
    expect(gitErrorText(pull)).toBe('fatal: Not possible to fast-forward, aborting.');
    expect(gitErrorText("Cloning into '.'...\nremote: Repository not found.\nfatal: repository 'x' not found")).toBe("remote: Repository not found.\nfatal: repository 'x' not found");
    expect(gitErrorText('warning: only this')).toBe('warning: only this');
  });
  it('is short in a toast and says when there is more', () => {
    const many = shortGitError(Array.from({ length: 30 }, (_, i) => `lint: problem ${i}`).join('\n'));
    expect(many.text.split('\n')).toHaveLength(GIT_ERROR_LINES);
    expect([many.text.endsWith('problem 29'), many.cut]).toEqual([true, true]);
    const wide = shortGitError('x'.repeat(600));
    expect([wide.text.length, wide.cut]).toEqual([GIT_ERROR_CHARS, true]);
    const wideLines = shortGitError(['a'.repeat(200), 'b'.repeat(200)].join('\n'));
    expect(wideLines).toEqual({ text: 'b'.repeat(200), cut: true });
  });
});
