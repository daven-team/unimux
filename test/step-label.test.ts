import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ChatItem, ItemBody, ThreadEvent } from '../src/shared/chatEvents';
import { translate, type MessageKey } from '../src/shared/i18n';
import { pastLabel, stepLabel } from '../src/shared/stepLabel';

const said = (body: ItemBody): string | null => {
  const label = stepLabel({ id: 'i', turnId: 't', startedAt: 1, endedAt: null, ...body } as ChatItem);
  return label && ('text' in label ? label.text : translate('en', label.key, label.params));
};
const command = (line: string) => said({ kind: 'command', command: line, cwd: '', exitCode: null, outputTail: '', durationMs: null });
const tool = (name: string, inputSummary = '', server: string | null = null) => said({ kind: 'toolCall', server, name, inputSummary, resultSummary: null, isError: false });

describe('the label of a step', () => {
  it.each([
    'npm test', 'npm run test:unit -- --watch', 'npx vitest run test/a.test.ts', 'pnpm exec vitest', 'npm run cargo -- test -p app', 'cargo test --workspace',
    'cargo nextest run', 'python -m pytest -q', 'uv run pytest', 'go test ./...', 'node --test', 'CI=1 sudo npm t test', './gradlew test',
    'bash -lc "cd app && npm test"', "/bin/zsh -lc 'npm test'", '"C:\\Program Files\\Git\\bin\\bash.exe" -lc "npm test"', 'cmd.exe /c npm test',
    'powershell.exe -NoProfile -Command "Set-Location app; npm test"', 'pwsh -c "$env:CI = \'1\'; & npm test"', '"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command \'npm test\'',
  ])('names tests in any shell: %s', (line) => expect(command(line)).toBe('Running tests'));

  it.each(['npm ci', 'npm install left-pad', 'pip install -r a.txt', 'python3 -m pip install x', 'sudo apt-get install -y jq', 'brew install jq', 'yarn', 'bash -lc "pnpm i"'])(
    'names installs: %s', (line) => expect(command(line)).toBe('Installing packages'));

  it('names only the program of other commands, never its arguments', () => {
    expect(command('curl -u me:hunter2 https://x.test')).toBe('Running curl');
    expect(command('C:\\tools\\MyTool.EXE --key abc')).toBe('Running mytool');
    expect(command('cd app && git commit -m "fix tests"')).toBe('Running git');
    expect(command('git log --grep test | head')).toBe('Running git');
    expect(command('TOKEN=abc deploy')).toBe('Running deploy');
    expect(command('')).toBe('Running a command');
    expect(command('$(cat secret.txt)')).toBe('Running a command');
    expect(command('ghp_abcdefghijklmnop0123')).toBe('Running a command');
  });

  it.each([
    "# don't run all\nnpm test", '(cd app && npm test)', 'timeout 60 npm test', 'timeout -k 5 2m npm test', 'if (Test-Path x) { npm test }', 'if [ -f a ]; then npm test; fi',
    'foreach ($a in $all) { npm test }', 'cat <<EOF > a\nx\nEOF\nnpm test', '@"\nit\'s\n"@ | Set-Content a\nnpm test', 'npm --prefix app test', 'pnpm --filter app run test:unit',
    'yarn workspace app test', 'yarn vitest', 'mvn -q clean test', 'cd "${APP}" && go test ./...',
  ])('finds the tests in a script: %s', (line) => expect(command(line)).toBe('Running tests'));

  it.each([
    ['cat <<EOF > a.md\nnpm install\nEOF', 'cat'], ["cat <<-'END' > a\nnpm test\n\tEND", 'cat'], ['cat <<EOF > a\nnpm test', 'cat'], ['bash -lc "cat <<EOF > a\nnpm test\nEOF"', 'cat'],
    ['npm run lint tests', 'npm'], ['yarn eslint src test', 'yarn'], ['npm view test', 'npm'], ['npm create vite test', 'npm'],
    ['npm run build --workspace test', 'npm'], ['node build.js test', 'node'], ['for i in 1 2 3; do curl x; done', 'curl'], ['while true; do deploy; done', 'deploy'],
    ['foreach ($f in $files) { git add $f }', 'git'], ['if (Test-Path x) { git status }', 'git'], ['if [ -f a ]; then git status; fi', 'git'],
  ])('does not say what does not happen: %s', (line, name) => expect(command(line)).toBe(`Running ${name}`));

  it('names no word of the shell as a program', () => {
    for (const line of ['for i in 1 2 3', 'if (Test-Path x)', 'function build', 'foreach ($a in $b) {', 'while true', "@'\nnpm test\n'@ > a"]) expect(command(line)).toBe('Running a command');
  });

  it('says what the calls of an ACP agent do, whose names are whole phrases', () => {
    const calls = (name: string) => (JSON.parse(readFileSync(join(__dirname, `fixtures/acp/spec/${name}.events.json`), 'utf8')) as ThreadEvent[])
      .flatMap((e) => (e.type === 'itemStarted' && e.item.kind === 'toolCall' ? [said(e.item)] : []));
    expect(calls('tool-calls')).toEqual(['Reading README.md']);
    expect(calls('file-edit')).toEqual(['Changing hello.txt']);
    expect(calls('interrupt')).toEqual(['Changing story.md']);
    const phrase = (name: string, kind: string, path?: string) => said({ kind: 'toolCall', server: null, name, inputSummary: '', resultSummary: null, isError: false, action: { kind, ...(path && { path }) } });
    expect(phrase("Search 'hunter2' in src", 'search', 'src')).toBe('Searching the files');
    expect(phrase('Read three files', 'read')).toBe('Read three files');
    expect(phrase('Move a to b', 'move')).toBe('Changing files');
    expect(phrase('Deploy with --token abc', 'other')).toBe('Deploy with --token ***');
    expect(phrase('', 'other')).toBe('Using other');
  });

  it('names files, tools, searches and subagents', () => {
    const change = (path: string) => ({ path, kind: 'modified', unifiedDiff: '', stats: { added: 1, removed: 0 }, truncated: false }) as never;
    expect(said({ kind: 'fileChange', changes: [change('C:\\p\\src\\chat.ts')] })).toBe('Changing chat.ts');
    expect(said({ kind: 'fileChange', changes: [change('a'), change('b')] })).toBe('Changing files: 2');
    expect(tool('Read', '{"file_path":"/home/me/app/chat.ts","limit":')).toBe('Reading chat.ts');
    expect(tool('Read', '{"file_path":"C:\\\\p\\\\chat.ts"}')).toBe('Reading chat.ts');
    expect(tool('Read', '{"file_path":"/home/me/cu')).toBe('Using Read');
    expect(tool('view_image', '/p/shot.png')).toBe('Reading shot.png');
    expect(tool('Grep', '{"pattern":"password"}')).toBe('Searching the files');
    expect(tool('read', '{"path":"x"}', 'files')).toBe('Using files/read');
    expect(tool('Task_xyz')).toBe('Using Task_xyz');
    expect(said({ kind: 'webSearch', query: 'my secret', results: null })).toBe('Searching the web');
    expect(said({ kind: 'subagent', name: 'Reviewer', description: '', status: 'running' })).toBe('Waiting for the subagent: Reviewer');
    expect(said({ kind: 'reasoning', text: 'x' })).toBeNull();
  });

  it('speaks in the past of a step that is over, and does not claim what did not happen', () => {
    const over = (key: string, isUndone = false) => { const label = pastLabel({ key, params: { name: 'a.ts', count: '2' } } as never, isUndone) as { key: MessageKey; params: Record<string, string> }; return translate('en', label.key, label.params); };
    expect(['Zmienia {name}', 'Uruchamia testy', 'Czyta {name}', 'Szuka w plikach'].map((key) => over(key))).toEqual(['Changed a.ts', 'Ran the tests', 'Read a.ts', 'Searched the files']);
    expect(['Zmienia {name}', 'Uruchamia testy', 'Czyta {name}', 'Szuka w plikach'].map((key) => over(key, true))).toEqual(['a.ts was not changed', 'The command was not run', 'a.ts was not read', 'Searched the files']);
    expect(pastLabel({ text: 'Read three files' })).toEqual({ text: 'Read three files' });
  });

  it('masks a name before it cuts it', () => {
    const name = tool(`tool ${'x'.repeat(60)} token=abcdefghijklmnopqrstuvwxyz0123456789`)!;
    expect(name).not.toContain('abcdef');
    expect(name.length).toBeLessThanOrEqual('Using '.length + 80);
  });
});
