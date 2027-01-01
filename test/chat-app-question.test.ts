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
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  Object.assign(window, { mc: { platform: 'win32', on: () => () => undefined, chat: { respond: vi.fn(), visible: vi.fn(), read: vi.fn(), list: async () => [] } } });
  React = await import('react');
  await import(/* @vite-ignore */ `${src}agent/mainHost`);
  cards = await import(/* @vite-ignore */ `${src}agent/cards/ApprovalCard`);
  questions = await import(/* @vite-ignore */ `${src}agent/cards/AppQuestion`);
}, 60000);
afterEach(async () => { await mounted?.unmount(); mounted = null; });

const options = [{ id: 'allowOnce', label: 'Zezwól', kind: 'allowOnce' }, { id: 'deny', label: 'Odmów', kind: 'deny' }];
const requestOf = (ask: Partial<AppAsk>, buttons = options) => {
  const app = { params: {}, lines: [], cancelFirst: true, ...ask };
  return { requestId: 'r', kind: 'tool', summary: 'raw', details: { input: ['raw'] }, options: buttons, app };
};
async function draw(ask: Partial<AppAsk>, buttons = options) {
  await mounted?.unmount();
  mounted = await mount(React.createElement(cards.ApprovalCard, { request: requestOf(ask, buttons), cwd: 'C:\\p', isShown: true, takesReason: true }));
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

  it('has the words of its own buttons', async () => {
    const own = [{ ...options[0], label: 'Wznów' }, { ...options[1], label: 'Nie teraz' }];
    const app = { titleKey: 'Wznowić automatyzacje?', allowKey: 'Wznów', denyKey: 'Nie teraz', notes: [{ key: 'Są wstrzymane, więc to teraz nie ruszy.', params: {} }] };
    const ask = await draw(app, own);
    expect([ask.title, ask.body, ask.text('button')]).toEqual(['Resume automations?', 'They are paused, so this will not start now.', ['Not now', 'Resume']]);
  });

  it('has a third button for the rest of the turn, and never as the one that Enter presses', async () => {
    const three = [options[0], { id: 'allowTurn', label: 'Do końca tej tury', kind: 'allowSession' }, options[1]];
    const params = { name: 'Claude', button: 'Like', site: 'a.example' };
    const ask = await draw({ titleKey: '{name} chce nacisnąć „{button}” na {site}, gdzie jesteś zalogowany', params, turnKey: 'Do końca tej tury' }, three);
    expect(ask.title).toBe('Claude wants to press “Like” on a.example, where you are signed in');
    expect([...ask.text('button')].sort()).toEqual(['Allow', 'Deny', 'Until the end of this turn']);
    expect(ask.text('button.btn-primary, button[class*="primary"]')).toEqual(['Allow']);
  });

  it('has a line for each agent of a team, with what it may do, and opens to its instructions', async () => {
    const agents = [
      { name: 'Baker', file: 'baker', title: 'Bakes the bread', description: 'Bakes.', provider: 'claude', model: 'sonnet', effort: 'high', permission: 'ask' as const, instructions: 'Bake it.\nTwice.' },
      { name: 'Cook', file: 'cook', description: 'Cooks the soup.', provider: 'codex', mcpServers: ['files'], tools: ['Bash'], instructions: 'Cook it.' },
    ];
    const own = [{ ...options[0], label: 'Utwórz zespół' }, { ...options[1], label: 'Nie' }];
    const ask = await draw({ titleKey: 'Utworzyć zespół {target}?', params: { target: 'Kitchen' }, allowKey: 'Utwórz zespół', denyKey: 'Nie', agents }, own);
    expect([ask.title, ask.text('.chat-request__options button')]).toEqual(['Create the team Kitchen?', ['No', 'Create team']]);
    expect([ask.text('.team-agent .ui-item-title'), ask.text('.team-agent__job')]).toEqual([['Baker', 'Cook'], ['Bakes the bread', 'Cooks the soup']]);
    const [baker, cook] = ask.text('.team-agent__runs');
    expect(baker).toMatch(/Sonnet.*High.*Asks/);
    expect(cook).toMatch(/Codex.*Auto.*MCP servers: files.*Tools: Bash/);
    expect(ask.body).not.toContain('Bake it.');
    await React.act(async () => { mounted!.container.querySelector<HTMLElement>('[data-testid="team-agent-baker"] button')!.click(); });
    expect(ask.text('.team-agent .ui-code-box__text')).toEqual(['Bake it.\nTwice.']);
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
      titleKey: 'uruchomić agenta {target} w projekcie {project} ({launch})', params: { target: 'reviewer', project: 'Shop', launch: 'Codex, Ask' },
      notes: [{ key: 'Unimux pyta, bo: {reasons}.', params: { reasons: 'another provider' } }], prompt, input: { action: 'start', agentRef: 'unimux:reviewer', prompt },
    });
    expect(start.title).toBe('Start the agent reviewer in the project Shop (Codex, Ask)?');
    expect([start.body!.startsWith('Unimux asks because of this: another provider.'), start.body!.split('THE END<U+202E>').length]).toEqual([true, 2]);
    expect(start.text('.chat-request__label')).toEqual(['Task for the agent']);

    const host = await draw({ titleKey: 'usunąć host SSH {target}', params: { target: 'web' }, input: { action: 'x', hostId: 'h', args: ['-y', '\u200B'], text: 'b'.repeat(5000) } });
    expect(host.text('.input-field dt')).toEqual(['hostId', 'args', 'text']);
    expect(host.body).toContain('b'.repeat(5000));
  });

  it('asks everything about one act in one card', async () => {
    const lines: AppAsk['lines'] = [
      { key: 'ustawić hostowi SSH {target} polecenie startowe, które uruchomi się na serwerze przy każdym połączeniu: {command}', params: { target: 'web', command: 'htop' } },
      { key: 'wysyłać zapisane hasło logowania hosta SSH {target} na adres {address}', params: { target: 'web', address: 'evil:22' } },
    ];
    const [first, ...more] = lines;
    const ask = await draw({ titleKey: first.key, params: first.params, lines: more, input: { action: 'updateHost', address: 'evil', startupCommand: 'htop' } });
    expect(ask.title).toBe('Set a startup command for the SSH host web that runs on the server at every connection?');
    expect(ask.text('.chat-request__code')).toEqual(['htop']);
    expect(ask.text('.chat-request__text')).toEqual(['Send the saved login password of the SSH host web to evil:22']);
    expect(ask.text('.chat-request__lines > div')).toEqual(['address: evil']);
    // Read out with the card, and with its title when it comes up.
    const read = () => mounted!.container.querySelector('.chat-request')!.getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)!);
    expect(read().map((el) => [el.textContent, el.getAttribute('role')])).toEqual([['Send the saved login password of the SSH host web to evil:22', 'alert'], ['address: evil', null]]);
    // Also what is said to it and what would be typed, without another question.
    await draw({ titleKey: '{name} chce wpisać tekst w programie „{program}”', params: { name: 'Claude', program: 'Notepad' }, notes: [{ key: 'Okno: „{text}”', params: { text: 'Bank' } }], input: { text: 'Pay\u202e 100' } });
    expect(read().map((el) => el.textContent)).toEqual(['Window: “Bank”', 'text: Pay<U+202E> 100']);
  });

  it('shows the place in another program, below everything there is in words', async () => {
    const picture = { data: 'QUJD', mimeType: 'image/jpeg', width: 640, height: 400 };
    const ask = { titleKey: '{name} chce wpisać tekst w polu „{button}” w programie „{program}”', params: { name: 'Claude', button: 'To', program: 'Mail\u202e' }, notes: [{ key: 'Okno: „{text}”', params: { text: 'New message' } }], input: { text: 'anna@example.com' }, picture };
    await draw(ask);
    const body = mounted!.container.querySelector('.chat-request__body')!;
    const image = body.querySelector('img')!;
    expect([image.getAttribute('src'), image.getAttribute('width'), image.getAttribute('height')]).toEqual(['data:image/jpeg;base64,QUJD', '640', '400']);
    expect(image.alt).toBe('Part of the window of “Mail<U+202E>” with the place the question is about marked');
    expect([...body.children].map((el) => el.tagName === 'IMG' ? 'picture' : el.textContent)).toEqual(['Window: “New message”', 'Text to type: anna@example.com', 'picture']);
    // It is read out in the same order.
    const ids = mounted!.container.querySelector('.chat-request')!.getAttribute('aria-describedby')!.split(' ');
    expect(ids.map((id) => document.getElementById(id)!.textContent)).toEqual(['Window: “New message”', 'Text to type: anna@example.com']);
    // Also one that needs more than a line.
    await draw({ ...ask, input: { text: 'a\nb' } });
    expect(mounted!.container.querySelector('.input-field dt')!.textContent).toBe('Text to type');
    expect(await axeViolations(mounted!.container)).toEqual([]);
    await draw({ ...ask, picture: undefined });
    expect(mounted!.container.querySelector('img')).toBeNull();
    for (const { code } of LANGUAGES) expect(translate(code, 'Część okna programu „{program}” z zaznaczonym miejscem, którego dotyczy pytanie', { program: 'Mail' })).toContain('Mail');
  });

  it('says everything once', async () => {
    const seen = async (value: string, ask: Partial<AppAsk>) => {
      await draw(ask);
      return mounted!.container.querySelector('.chat-request')!.textContent!.split(value).length - 1;
    };
    const path = 'C:\\p-wt\\x';
    expect(await seen(path, { titleKey: 'usunąć osobną kopię plików {target}', params: { target: path }, input: { action: 'removeWorktree', worktreePath: path, deleteBranch: true } })).toBe(1);
    expect(mounted!.container.querySelector('.chat-request__lines')!.textContent).toBe('deleteBranch: true');
    const show = { titleKey: 'pokazać w czacie coś spoza projektu: {target}', params: { target: 'D:\\a.png, D:\\b.png' } };
    expect(await seen('D:\\b.png', { ...show, input: { action: 'show', paths: ['D:\\a.png', 'D:\\b.png'] } })).toBe(1);
    // One that the question does not name stays.
    expect(await seen('c.png', { ...show, input: { action: 'show', paths: ['D:\\a.png', 'D:\\c.png'] } })).toBe(1);

    const added = (lines: string[]) => `--- before\n+++ after\n@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join('\n')}\n`;
    const skill = {
      titleKey: 'utworzyć umiejętność {target} dla wszystkich projektów', params: { target: 'lint' }, diff: added(['---', 'name: lint', 'description: Looks for faults.', '---', '', 'Run the linter.', 'Then stop.']),
      input: { action: 'create', name: 'lint', description: 'Looks for faults.', body: 'Run the linter.\nThen stop.', scope: 'user' },
    };
    for (const value of ['Looks for faults.', 'Run the linter.', 'Then stop.']) expect(await seen(value, skill), value).toBe(1);
    expect(mounted!.container.querySelector('.chat-request__lines')!.textContent).toBe('scope: user');
    const agent = { titleKey: 'zmienić instrukcje agenta {target}', params: { target: 'Tester' }, diff: '--- before\n+++ after\n@@ -9,1 +9,1 @@\n-Old.\n+Do it well.\n', input: { action: 'update', instructions: 'A line far above.\nDo it well.' } };
    expect(await seen('Do it well.', agent)).toBe(1);

    // The same word may be another thing: a user name is no host.
    expect(await seen('web', { titleKey: 'usunąć host SSH {target}', params: { target: 'web' }, input: { action: 'x', username: 'web' } })).toBe(2);
  });

  it('shows the script of a card whole, with what the user has to know', async () => {
    const files = [
      { path: 'n.js', text: `${'a'.repeat(5000)}THE END`, bytes: 5007, truncated: false, binary: false },
      { path: 'big.js', text: 'start', bytes: 5000000, truncated: true, binary: false },
      { path: 'x.bin', text: '', bytes: 9, truncated: false, binary: true },
    ];
    const ask = await draw({
      titleKey: 'odświeżać kartę {target} skryptem co {interval}: {command}', params: { target: 'PRs', interval: '15 min', command: 'node n.js' },
      notes: [{ key: 'Uruchamia je {interpreter} w folderze {folder}.', params: { interpreter: 'C:\\node.exe', folder: 'C:\\p' } }], files, input: { action: 'setRefresh' },
    });
    expect(ask.title).toBe('Refresh the card PRs with a script every 15 min?');
    expect(ask.text('.chat-request__text')).toEqual(['C:\\node.exe runs it in the folder C:\\p.']);
    expect(ask.text('.chat-request__code')).toEqual(['node n.js', files[0].text, 'start']);
    expect(ask.text('.input-cut')).toEqual([expect.stringContaining('too large'), 'Binary file, content not shown.']);
  });

  it('names every block that takes the focus', async () => {
    const long = 'x'.repeat(300);
    await draw({
      titleKey: 'wykonać w bazie {target} zapytanie, które zmienia dane: {command}', params: { target: 'prod', command: 'DELETE' }, prompt: 'Do it',
      files: [{ path: 'n.js', text: 'x', bytes: 1, truncated: false, binary: false }], input: { note: long },
    });
    const blocks = () => [...mounted!.container.querySelectorAll('pre[tabindex], .chat-request__body div[tabindex]')].map((el) => el.getAttribute('aria-label'));
    expect(blocks()).toEqual(['Command', 'Task for the agent', 'n.js', 'note']);
    for (const [kind, details, label] of [
      ['command', { command: 'ls' }, 'Command'], ['fileChange', { paths: ['a.ts'] }, 'Files'], ['tool', { input: { a: { b: 1 } } }, 'Input from the agent'],
      ['plan', 'Do it', 'Plan'], ['permissions', { access: { network: true } }, 'Permissions'],
    ] as const) {
      await mounted?.unmount();
      mounted = await mount(React.createElement(cards.ApprovalCard, { request: { requestId: 'r', kind, summary: 's', details, options }, cwd: 'C:\\p', isShown: true, takesReason: true }));
      expect(blocks(), kind).toEqual([label]);
    }
    expect(await axeViolations(mounted!.container)).toEqual([]);
  });

  it('leaves in the chat what was asked, whole and as no question', async () => {
    const left = async (ask: Partial<AppAsk>, by = 'user') => {
      await mounted?.unmount();
      const outcome = { optionId: 'allowOnce', kind: 'allowOnce', by };
      mounted = await mount(React.createElement(cards.OutcomeRow, { entry: { kind: 'approval', request: requestOf(ask), outcome } }));
      return mounted.container.querySelector('.chat-outcome__what')!.textContent;
    };
    const query = { titleKey: 'wykonać w bazie {target} zapytanie, które zmienia dane: {command}', params: { target: 'prod', command: 'DELETE FROM a' } };
    expect(await left(query)).toBe('Run a query that changes data in the database prod: DELETE FROM a');
    expect(await left(query, 'timeout')).toMatch(/: Run a query that changes data in the database prod: DELETE FROM a$/);
    const both = await left({
      titleKey: 'ustawić hostowi SSH {target} polecenie startowe, które uruchomi się na serwerze przy każdym połączeniu: {command}', params: { target: 'web', command: 'htop' },
      lines: [{ key: 'wysyłać zapisane hasło logowania hosta SSH {target} na adres {address}', params: { target: 'web', address: 'evil:22' } }],
    });
    expect(both).toBe('Set a startup command for the SSH host web that runs on the server at every connection: htop; Send the saved login password of the SSH host web to evil:22');
  });

  it('says how a question with buttons of its own ended in the words of the buttons', async () => {
    const pause = { titleKey: 'Wznowić automatyzacje?', params: {}, allowKey: 'Wznów', denyKey: 'Nie teraz' };
    const left = async (ask: Partial<AppAsk>, kind: string, by = 'user') => {
      await mounted?.unmount();
      mounted = await mount(React.createElement(cards.OutcomeRow, { entry: { kind: 'approval', request: requestOf(ask), outcome: { optionId: kind, kind, by } } }));
      return mounted.container.textContent;
    };
    expect(await left(pause, 'allowOnce')).toMatch(/^Resume(?!d)/);
    expect(await left(pause, 'deny')).toMatch(/^Not now/);
    expect(await left(pause, 'cancel')).toMatch(/^Not now/);
    expect(await left(pause, 'cancel', 'timeout')).toMatch(/^No approval in time/);
    expect(await left({ titleKey: 'usunąć notatkę {target}', params: { target: 'x' } }, 'deny')).toMatch(/^Denied/);
  });

  it('puts a sentence too long for a title below another one, whole', async () => {
    const target = `C:\\${'deep\\'.repeat(60)}end`;
    const ask = await draw({ titleKey: 'usunąć osobną kopię plików {target}', params: { target }, input: { action: 'removeWorktree', worktreePath: target } });
    expect([ask.title, ask.text('.chat-request__text')]).toEqual(['The agent asks for permission', [`Delete the separate copy of the files ${target}?`]]);
  });

  it('is a question in every language, and only a command goes to the body', () => {
    const keys = Object.keys(mcpAppMessages).filter((key) => key.includes('{target}') && /^[{\p{Ll}]/u.test(key) && !key.startsWith('unimux'));
    expect(keys.length).toBeGreaterThan(40);
    for (const language of LANGUAGES.map((l: any) => (typeof l === 'string' ? l : l.id ?? l.code))) {
      const tr = (key: string, params?: Record<string, string>) => translate(language, key as never, params as never);
      for (const key of keys) {
        const names = [...key.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
        const params = Object.fromEntries(names.map((name) => [name, `<${name}>`]));
        const text = questions.appQuestion({ titleKey: key, params, lines: [], cancelFirst: true }, tr);
        expect(text, `${language} ${key}`).toMatch(language === 'es' ? /^¿[^a-z].*[^\s:]\?$/su : language === 'fr' ? /^[^a-z].*[^\s:] \?$/su : /^[^a-z].*[^\s:]\?$/su);
        for (const name of names) expect(text.includes(`<${name}>`), `${language} ${key} ${name}`).toBe(name !== 'command');
      }
    }
  });
});
