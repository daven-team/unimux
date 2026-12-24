import { describe, expect, it } from 'vitest';
import type { ChatItem, ItemBody } from '../src/shared/chatEvents';
import { translate } from '../src/shared/i18n';
import { stepLabel } from '../src/shared/stepLabel';

const said = (body: ItemBody): string | null => {
  const label = stepLabel({ id: 'i', turnId: 't', startedAt: 1, endedAt: null, ...body } as ChatItem);
  return label && translate('en', label.key, label.params);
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
    expect(command('cat <<EOF > a\nnpm test\nEOF')).toBe('Running tests');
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

  it('masks a name before it cuts it', () => {
    const name = tool(`tool ${'x'.repeat(60)} token=abcdefghijklmnopqrstuvwxyz0123456789`)!;
    expect(name).not.toContain('abcdef');
    expect(name.length).toBeLessThanOrEqual('Using '.length + 80);
  });
});
