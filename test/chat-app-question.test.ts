// @vitest-environment jsdom
// A question of unimux itself as a card in the chat: everything the user allows is there, whole, in every language.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AppAsk } from '../src/shared/chatEvents';
import { translate } from '../src/shared/i18n';
import { LANGUAGES } from '../src/shared/languages';
import { mcpAppMessages } from '../src/shared/mcpAppMessages';
import { axeViolations, mount, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/files', () => ({ openLocalFile: vi.fn(), openFile: vi.fn() }));
vi.mock('../src/renderer/src/terminalLinks', () => ({ confirmTerminalLink: vi.fn() }));

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let React: any; let cards: any; let questions: any;
let mounted: Mounted | null = null;

beforeAll(async () => {
  Object.assign(window, { mc: { platform: 'win32', on: () => () => undefined, chat: { respond: vi.fn(), visible: vi.fn(), read: vi.fn(), list: async () => [] } } });
  React = await import('react');
  cards = await import(/* @vite-ignore */ `${src}agent/cards/ApprovalCard`);
  questions = await import(/* @vite-ignore */ `${src}agent/cards/AppQuestion`);
}, 60000);
afterEach(async () => { await mounted?.unmount(); mounted = null; });

const options = [{ id: 'allowOnce', label: 'Zezwól', kind: 'allowOnce' }, { id: 'deny', label: 'Odmów', kind: 'deny' }];
const requestOf = (ask: Partial<AppAsk>) => {
  const app = { params: {}, lines: [], cancelFirst: true, ...ask };
  return { requestId: 'r', kind: 'tool', summary: 'raw', details: { input: ['raw'] }, options, app };
};
async function draw(ask: Partial<AppAsk>) {
  await mounted?.unmount();
  mounted = await mount(React.createElement(cards.ApprovalCard, { request: requestOf(ask), cwd: 'C:\\p', isShown: true, takesReason: true }));
  const text = (selector: string) => [...mounted!.container.querySelectorAll(selector)].map((el) => el.textContent);
  return { title: text('.chat-request__title')[0], body: text('.chat-request__body')[0], text };
}

describe('a question of unimux in a chat', () => {
  it('asks in one short line, with nothing the title has already', async () => {
    const push = await draw({ titleKey: 'wysłać (push) zmiany z {target}', params: { target: 'C:\\p (main -> origin/main)' }, input: { action: 'push' } });
    expect([push.title, push.body]).toEqual(['Push the changes of C:\\p (main -> origin/main)?', '']);
    expect(push.text('button')).toEqual(['Deny', 'Allow']);
    // The ID of what the title names says nothing to a person.
    const note = await draw({ titleKey: 'usunąć notatkę {target}', params: { target: 'Plan' }, input: { action: 'remove', noteId: 'n1' } });
    expect([note.title, note.body]).toEqual(['Delete the note Plan?', '']);
    expect(await axeViolations(mounted!.container)).toEqual([]);
  });

  it('shows a query whole, once, also when it came cut', async () => {
    const sql = `DELETE FROM a WHERE ${'x'.repeat(5000)} THE END`;
    const ask = await draw({
      titleKey: 'wykonać w bazie {target} zapytanie, które zmienia dane: {command}',
      params: { target: 'prod', command: `${sql.slice(0, 2000)} ... (+${sql.length - 2000})` }, input: { action: 'query', connectionId: 'c', sql, limit: 5 },
    });
    expect(ask.title).toBe('Run a query that changes data in the database prod?');
    expect(ask.text('.chat-request__code')).toEqual([sql]);
    expect(ask.body!.split('THE END')).toHaveLength(2);
    expect(ask.text('.chat-request__lines > div')).toEqual(['connectionId: c', 'limit: 5']);
    expect(mounted!.container.querySelector('[data-testid="input-cut"]')).toBeNull();
  });

  it('shows every line of a change, all that another agent is told and every other argument', async () => {
    const added = Array.from({ length: 900 }, (_, i) => `+line ${i}`).join('\n');
    const diff = `--- before\n+++ after\n@@ -1,1 +1,901 @@\n-old line\n+new line\n${added}\n`;
    const skill = await draw({ titleKey: 'zmienić umiejętność {target} spoza projektu tego agenta', params: { target: 'lint' }, diff, input: { action: 'update', skillRef: 'user:lint' } });
    expect(skill.text('[data-testid="git-diff-line"]')).toHaveLength(903);
    expect(skill.body).toContain('line 899');

    const prompt = `${'a'.repeat(9000)}THE END\u202E`;
    const start = await draw({
      titleKey: 'uruchomić agenta {target} w projekcie {project} ({launch}): {reasons}',
      params: { target: 'reviewer', project: 'Shop', launch: 'Codex, Ask', reasons: 'another provider' }, prompt, input: { action: 'start', agentRef: 'unimux:reviewer', prompt },
    });
    expect(start.title).toBe('Start the agent reviewer in the project Shop (Codex, Ask)?');
    expect([start.body!.startsWith('another provider'), start.body!.split('THE END<U+202E>').length]).toEqual([true, 2]);

    const host = await draw({ titleKey: 'usunąć host SSH {target}', params: { target: 'web' }, input: { action: 'x', hostId: 'h', args: ['-y', '\u200B'], text: 'b'.repeat(5000) } });
    expect(host.text('.input-field dt')).toEqual(['hostId', 'args', 'text']);
    expect(host.body).toContain('b'.repeat(5000));
  });

  it('asks everything about one act in one card', async () => {
    const lines: AppAsk['lines'] = [
      { key: 'ustawić hostowi SSH {target} polecenie startowe, które uruchomi się na serwerze przy każdym połączeniu: {command}', params: { target: 'web', command: 'htop' } },
      { key: 'wysyłać zapisane hasło logowania hosta SSH {target} na adres {address}', params: { target: 'web', address: 'evil:22' } },
    ];
    const ask = await draw({ titleKey: 'Agent prosi o zgodę', lines, input: { action: 'updateHost', hostId: 'h', address: 'evil', startupCommand: 'htop' } });
    expect(ask.title).toBe('The agent asks for permission');
    expect(ask.text('.chat-request__text')).toEqual([
      'Set a startup command for the SSH host web that runs on the server at every connection: htop',
      'Send the saved login password of the SSH host web to evil:22',
    ]);
    expect(ask.text('.chat-request__lines > div')).toEqual(['hostId: h', 'address: evil']);
  });

  it('puts a sentence too long for a title below another one, whole', async () => {
    const target = `C:\\${'deep\\'.repeat(60)}end`;
    const ask = await draw({ titleKey: 'usunąć worktree {target}', params: { target }, input: { action: 'removeWorktree', worktreePath: target } });
    expect([ask.title, ask.text('.chat-request__text')]).toEqual(['The agent asks for permission', [`Remove the worktree ${target}?`]]);
  });

  it('is a question in every language, and keeps the value after the colon for the body', () => {
    const keys = Object.keys(mcpAppMessages).filter((key) => key.includes('{target}') && /^[{\p{Ll}]/u.test(key) && !key.startsWith('unimux'));
    expect(keys.length).toBeGreaterThan(40);
    for (const language of LANGUAGES.map((l: any) => (typeof l === 'string' ? l : l.id ?? l.code))) {
      const tr = (key: string, params?: Record<string, string>) => translate(language, key as never, params as never);
      for (const key of keys) {
        const names = [...key.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
        const params = Object.fromEntries(names.map((name) => [name, `<${name}>`]));
        const text = questions.appQuestion({ titleKey: key, params, lines: [], cancelFirst: true }, tr);
        const last = /: \{(\w+)\}$/.exec(key)?.[1];
        expect(text, `${language} ${key}`).toMatch(language === 'es' ? /^¿[^a-z].*[^\s:]\?$/su : language === 'fr' ? /^[^a-z].*[^\s:] \?$/su : /^[^a-z].*[^\s:]\?$/su);
        for (const name of names) expect(text.includes(`<${name}>`), `${language} ${key} ${name}`).toBe(name !== last);
      }
    }
  });
});
