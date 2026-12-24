/**
 * What a step of an agent is called in one short line: "Runs tests", "Reads chat.ts". Of a command only its class or its
 * program is told, never its arguments: those stand in the open step.
 */
import type { ChatItem } from './chatEvents';
import type { MessageKey } from './i18n';
import { maskSecrets, shortText } from './secretMask';

export interface StepLabel {
  key: MessageKey;
  params?: Record<string, string>;
}

/** The longest name or text in the line. */
export const LABEL_CHARS = 80;

const SHELLS = ['bash', 'sh', 'zsh', 'dash', 'fish', 'cmd', 'powershell', 'pwsh'];
/** What stands before the command that counts, or does nothing by itself. */
const QUIET = ['cd', 'pushd', 'popd', 'set', 'set-location', 'export', 'source', '.', 'echo', 'write-host', 'write-output', 'true', 'chcp', 'mkdir'];
const PREFIXES = ['sudo', 'time', 'env', 'nohup', 'command', 'exec', 'npx', 'pnpx', 'bunx', 'uvx', '&'];
const TEST_PROGRAMS = ['vitest', 'jest', 'mocha', 'ava', 'pytest', 'unittest', 'tox', 'nox', 'phpunit', 'rspec', 'ctest', 'nextest'];
/** Programs that also do other things: they test when the first word that names a task says so. */
const TASK_RUNNERS = [
  'npm', 'pnpm', 'yarn', 'bun', 'cargo', 'go', 'dotnet', 'mvn', 'mvnw', 'gradle', 'gradlew', 'make', 'just', 'deno', 'swift', 'mix', 'rake', 'node',
  'flutter', 'dart', 'playwright', 'cypress', 'php',
];
const INSTALLERS: Record<string, readonly string[]> = {
  npm: ['install', 'i', 'ci', 'add'], pnpm: ['install', 'i', 'add'], yarn: ['install', 'add'], bun: ['install', 'i', 'add'],
  pip: ['install'], pip3: ['install'], uv: ['add', 'sync'], poetry: ['install', 'add'], conda: ['install'], cargo: ['add', 'install', 'fetch'],
  go: ['get', 'install'], dotnet: ['restore', 'add'], gem: ['install'], bundle: ['install'], composer: ['install', 'require'], brew: ['install'],
  apt: ['install'], 'apt-get': ['install'], dnf: ['install'], yum: ['install'], apk: ['add'], winget: ['install'], choco: ['install'], scoop: ['install'],
};

/** The commands of a shell line as their words, without the quotes. */
function commandsOf(line: string): string[][] {
  const commands: string[][] = [];
  let words: string[] = [];
  let word: string | null = null;
  let quote = '';
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === '\\' && quote === '"' && line[i + 1] === '"') word += line[++i];
      else if (c === quote) quote = '';
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      word ??= '';
    } else if (c === ';' || c === '|' || c === '\n' || c === '&' && (line[i + 1] === '&' || words.length > 0 || word !== null)) {
      endWord();
      commands.push(words);
      words = [];
    } else if (/\s/.test(c)) endWord();
    else word = (word ?? '') + c;
  }
  endWord();
  commands.push(words);
  return commands.filter((command) => command.length > 0);
}

/** The name of a program without its folder and ending. */
const programOf = (word: string): string => word.split(/[\\/]/).pop()!.toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/, '');

const isAssignment = (word: string): boolean => /^(?:\$env:)?[A-Za-z_][A-Za-z0-9_]*=/.test(word);

/** The words from the program on: without variables, `sudo`, `npx`, `python -m` and the like. */
function bare(words: readonly string[]): readonly string[] {
  let at = 0;
  for (;;) {
    const word = words[at];
    if (word === undefined) return [];
    // `$env:NAME = "value"`
    if (/^\$/.test(word) && words[at + 1] === '=') return [];
    const program = programOf(word);
    if (isAssignment(word) || PREFIXES.includes(program)) at++;
    else if (at > 0 && word.startsWith('-')) at++;
    else if (/^(?:python[\d.]*|py)$/.test(program) && words[at + 1] === '-m') at += 2;
    else if ((program === 'uv' || program === 'poetry') && words[at + 1] === 'run') at += 2;
    else if ((program === 'npm' || program === 'pnpm' || program === 'yarn') && (words[at + 1] === 'exec' || words[at + 1] === 'dlx')) at += 2;
    else return words.slice(at);
  }
}

/** The line a shell was given: `bash -lc "npm test"`, `powershell -Command npm test`, `cmd /c npm test`. */
function inShell(words: readonly string[]): string | null {
  if (!SHELLS.includes(programOf(words[0]))) return null;
  const at = words.findIndex((word, i) => i > 0 && /^(?:-[a-z]*c|-command|\/[ck])$/i.test(word));
  if (at < 0 || at + 1 >= words.length) return null;
  return at + 2 === words.length ? words[at + 1] : words.slice(at + 1).join(' ');
}

const isTestWord = (word: string): boolean => /^--?test$|^(?:unit|e2e)?-?tests?$|^nextest$|^test[:_-]/i.test(word);

type CommandClass = { kind: 'tests' | 'install' } | { kind: 'program'; name: string };

function classOf(line: string, depth = 0): CommandClass | null {
  let first: CommandClass | null = null;
  for (const words of commandsOf(line)) {
    const command = bare(words);
    if (command.length === 0) continue;
    const inner = depth < 3 ? inShell(command) : null;
    if (inner !== null) {
      const found = classOf(inner, depth + 1);
      if (found && found.kind !== 'program') return found;
      first ??= found;
      continue;
    }
    const [name, ...rest] = [programOf(command[0]), ...command.slice(1)];
    // `npm run cargo -- test`: also a program behind another one.
    const task = rest.filter((word) => !word.startsWith('-') || /^--?test$/.test(word)).slice(0, 3);
    if (INSTALLERS[name]?.includes(task[0]) || name === 'yarn' && rest.length === 0) return { kind: 'install' };
    if (TEST_PROGRAMS.includes(name) || TASK_RUNNERS.includes(name) && task.some(isTestWord)) return { kind: 'tests' };
    if (!QUIET.includes(name)) first ??= { kind: 'program', name };
  }
  return first;
}

/** What tells the class stands at the start of a line; a whole script may be behind it. */
const READ_CHARS = 4000;

function commandLabel(command: string): StepLabel {
  const found = classOf(command.slice(0, READ_CHARS));
  if (found?.kind === 'tests') return { key: 'Uruchamia testy' };
  if (found?.kind === 'install') return { key: 'Instaluje pakiety' };
  // What is not surely the name of a program may be a part of an argument.
  const name = found?.kind === 'program' ? found.name : '';
  return /^[a-z0-9][a-z0-9.+_-]{0,39}$/.test(name) && maskSecrets(name) === name ? { key: 'Uruchamia {name}', params: { name } } : { key: 'Uruchamia polecenie' };
}

const fileName = (path: string): string => shortText(path.split(/[\\/]/).pop() || path, LABEL_CHARS);

const READERS = ['read', 'read_file', 'readfile', 'view', 'view_image', 'notebookread'];
const SEARCHERS = ['grep', 'glob', 'find', 'ls', 'search_files', 'list_directory'];

/** The file in the input of a tool: a path alone, or a field of its JSON, which may be cut. */
function pathIn(input: string): string | null {
  if (!input.trimStart().startsWith('{')) return input.trim() || null;
  const found = /"(?:file_path|filePath|path|absolute_path|notebook_path)"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(input);
  try {
    return found && String(JSON.parse(found[1])) || null;
  } catch {
    return null;
  }
}

/** The label of an item that is a step of the work; `null` for what the agent says, plans and shows. */
export function stepLabel(item: ChatItem): StepLabel | null {
  switch (item.kind) {
    case 'command': return commandLabel(item.command);
    case 'fileChange':
      if (item.changes.length === 1) return { key: 'Zmienia {name}', params: { name: fileName(item.changes[0].path) } };
      return item.changes.length === 0 ? { key: 'Zmienia pliki' } : { key: 'Zmienia pliki: {count}', params: { count: String(item.changes.length) } };
    case 'toolCall': {
      const name = item.name.toLowerCase();
      const path = !item.server && READERS.includes(name) ? pathIn(item.inputSummary) : null;
      if (path) return { key: 'Czyta {name}', params: { name: fileName(path) } };
      if (!item.server && SEARCHERS.includes(name)) return { key: 'Szuka w plikach' };
      return { key: 'Używa {name}', params: { name: shortText(item.server ? `${item.server}/${item.name}` : item.name, LABEL_CHARS) } };
    }
    case 'webSearch': return { key: 'Szuka w internecie' };
    case 'subagent': return { key: 'Czeka na subagenta: {name}', params: { name: shortText(item.name, LABEL_CHARS) } };
    default: return null;
  }
}
