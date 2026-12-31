/**
 * What a step of an agent is called in one short line: "Runs tests", "Reads chat.ts". Of a command only its class or its
 * program is told, never its arguments: those stand in the open step.
 */
import { browserLabel, browserStepOf, isBrowserUse } from './browserSteps';
import type { ChatItem, ToolAction } from './chatEvents';
import { controlLabel, controlStepOf, isControl } from './control';
import type { MessageKey } from './i18n';
import { LABEL_CHARS, type StepLabel } from './labelTypes';
import { maskSecrets, shortText } from './secretMask';

export { LABEL_CHARS, type StepLabel };

const SHELLS = ['bash', 'sh', 'zsh', 'dash', 'fish', 'cmd', 'powershell', 'pwsh'];
/** What stands before the command that counts, or does nothing by itself. */
const QUIET = [
  'cd', 'pushd', 'popd', 'set', 'set-location', 'export', 'source', '.', 'echo', 'write-host', 'write-output', 'true', 'chcp', 'mkdir', '[', '[[', 'test',
  'test-path',
];
/** Words of the shell with a command behind them, */
const LEADS = ['if', 'elif', 'elseif', 'while', 'until', 'then', 'do', 'else', '!'];
/** and those without one. */
const NO_COMMAND = [
  'for', 'foreach', 'case', 'select', 'switch', 'function', 'done', 'fi', 'esac', 'in', 'try', 'catch', 'finally', 'param', 'break', 'continue', 'return',
  'exit', 'trap', 'rem',
];
const PREFIXES = ['sudo', 'time', 'env', 'nohup', 'command', 'exec', 'npx', 'pnpx', 'bunx', 'uvx', '&', ...LEADS];
/** Prefixes with a number of their own: `timeout 60 npm test`. */
const TIMED = ['timeout', 'gtimeout', 'nice'];
const TEST_PROGRAMS = ['vitest', 'jest', 'mocha', 'ava', 'pytest', 'unittest', 'tox', 'nox', 'phpunit', 'rspec', 'ctest', 'nextest'];
/** Programs that also do other things: they test when their task says so. */
const TASK_RUNNERS = [
  'npm', 'pnpm', 'yarn', 'bun', 'cargo', 'go', 'dotnet', 'deno', 'swift', 'node', 'flutter', 'dart', 'playwright', 'cypress', 'php',
];
/** The same, with any number of tasks: `mvn clean test`. */
const BUILDERS = ['mvn', 'mvnw', 'gradle', 'gradlew', 'make', 'just', 'rake', 'mix'];
/** Options whose value is the next word. */
const VALUE_OPTIONS = [
  '-C', '-F', '-f', '-p', '-w', '--cwd', '--dir', '--file', '--filter', '--import', '--manifest-path', '--package', '--prefix', '--project', '--require',
  '--workspace',
];
const INSTALLERS: Record<string, readonly string[]> = {
  npm: ['install', 'i', 'ci', 'add'], pnpm: ['install', 'i', 'add'], yarn: ['install', 'add'], bun: ['install', 'i', 'add'],
  pip: ['install'], pip3: ['install'], uv: ['add', 'sync'], poetry: ['install', 'add'], conda: ['install'], cargo: ['add', 'install', 'fetch'],
  go: ['get', 'install'], dotnet: ['restore', 'add'], gem: ['install'], bundle: ['install'], composer: ['install', 'require'], brew: ['install'],
  apt: ['install'], 'apt-get': ['install'], dnf: ['install'], yum: ['install'], apk: ['add'], winget: ['install'], choco: ['install'], scoop: ['install'],
};

/** The end of the text that begins at `at`, behind the line `end`; the end of the whole when it was cut. */
function afterLine(text: string, at: number, end: RegExp): number {
  for (let from = at; from < text.length;) {
    const next = text.indexOf('\n', from);
    const to = next < 0 ? text.length : next;
    const found = end.exec(text.slice(from, to));
    if (found) return from + found[0].length;
    from = to + 1;
  }
  return text.length;
}

const escaped = (text: string): string => text.replace(/[^\w]/g, '\\$&');

/** The commands of a shell line as their words, without the quotes, the comments and the texts written in place. */
function commandsOf(line: string): string[][] {
  const commands: string[][] = [];
  let words: string[] = [];
  let word: string | null = null;
  let quote = '';
  /** The last lines of the texts that begin with the next line. */
  let texts: RegExp[] = [];
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    commands.push(words);
    words = [];
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === '\\' && quote === '"' && line[i + 1] === '"') word += line[++i];
      else if (c === quote) quote = '';
      else word += c;
    } else if (c === '@' && word === null && /^["']\r?\n/.test(line.slice(i + 1, i + 4))) {
      // A text of PowerShell: @' ... '@
      const start = line.indexOf('\n', i) + 1;
      word = '';
      i = afterLine(line, start, new RegExp(`^\\s*${line[i + 1]}@`)) - 1;
    } else if (c === '"' || c === "'") {
      quote = c;
      word ??= '';
    } else if (c === '#' && word === null) {
      const next = line.indexOf('\n', i);
      i = (next < 0 ? line.length : next) - 1;
    } else if (c === '<' && line[i + 1] === '<') {
      const found = /^<<(-?)\s*(["']?)([\w.-]+)\2/.exec(line.slice(i, i + 100));
      endWord();
      if (found) texts.push(new RegExp(`^${found[1] && '\\t*'}${escaped(found[3])}\\r?$`));
      // `<<< text` has its text in the line.
      i += (found?.[0].length ?? 3) - 1;
    } else if (c === '$' && line[i + 1] === '{') {
      const end = line.indexOf('}', i);
      const to = end < 0 ? line.length : end + 1;
      word = (word ?? '') + line.slice(i, to);
      i = to - 1;
    } else if (c === '\n') {
      endCommand();
      for (const end of texts) i = afterLine(line, i + 1, end) - 1;
      texts = [];
    } else if (c === ';' || c === '|' || c === '(' || c === ')' || (c === '{' || c === '}') && word === null
      || c === '&' && (line[i + 1] === '&' || words.length > 0 || word !== null)) endCommand();
    else if (/\s/.test(c)) endWord();
    else word = (word ?? '') + c;
  }
  endCommand();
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
    // `$env:NAME = "value"`, `foreach ($file in $files)`
    if (/^\$/.test(word) && ['=', 'in'].includes(words[at + 1])) return [];
    const program = programOf(word);
    if (NO_COMMAND.includes(program)) return [];
    if (TIMED.includes(program)) {
      do at++; while (/^-|^\d+(?:\.\d+)?[smhd]?$/.test(words[at] ?? ''));
    } else if (isAssignment(word) || PREFIXES.includes(program)) at++;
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

const isTestWord = (word: string): boolean => /^(?:unit|e2e)?-?tests?$|^test[:_-]/i.test(word) || TEST_PROGRAMS.includes(word);

/** The words of a program that are no options and no values of options. */
function plainWords(words: readonly string[]): string[] {
  return words.filter((word, i) => !/^[-+]/.test(word) && !VALUE_OPTIONS.includes(words[i - 1]));
}

/** Whether `name` tests with the words after it: the word of its task says so, never a later one, which may be a file. */
function isTesting(name: string, rest: readonly string[]): boolean {
  if (TEST_PROGRAMS.includes(name)) return true;
  const words = plainWords(rest);
  if (BUILDERS.includes(name)) return words.some(isTestWord);
  if (!TASK_RUNNERS.includes(name)) return false;
  if (name === 'node') return rest.includes('--test');
  const [first, ...more] = name === 'yarn' && words[0] === 'workspace' ? words.slice(2) : words;
  if (first === undefined) return false;
  if (!['run', 'run-script', 'exec', 'dlx', 'task', 'artisan'].includes(first)) return isTestWord(first) || first === 't' && ['npm', 'pnpm', 'cargo'].includes(name);
  if (name === 'cargo' || name === 'go' || name === 'dotnet' || more.length === 0) return false;
  // `npm run cargo -- test`: a program behind another one.
  return isTestWord(more[0]) || isTesting(more[0], more.slice(1));
}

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
    if (INSTALLERS[name]?.includes(plainWords(rest)[0]) || name === 'yarn' && rest.length === 0) return { kind: 'install' };
    if (isTesting(name, rest)) return { kind: 'tests' };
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
  return /^(?=.*[a-z])[a-z0-9][a-z0-9.+_-]{0,39}$/.test(name) && maskSecrets(name) === name ? { key: 'Uruchamia {name}', params: { name } } : { key: 'Uruchamia polecenie' };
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

/** The label of a call whose name is only its title: that is a whole phrase, and may have a pattern or arguments in it. */
function actionLabel({ kind, path }: ToolAction, title: string): StepLabel {
  if (kind === 'search') return { key: 'Szuka w plikach' };
  if (['edit', 'delete', 'move'].includes(kind)) return path ? { key: 'Zmienia {name}', params: { name: fileName(path) } } : { key: 'Zmienia pliki' };
  if (kind === 'read' && path) return { key: 'Czyta {name}', params: { name: fileName(path) } };
  return title.trim() ? { text: shortText(title, LABEL_CHARS) } : { key: 'Używa {name}', params: { name: kind } };
}

/** The label of an item that is a step of the work; `null` for what the agent says, plans and shows. */
export function stepLabel(item: ChatItem): StepLabel | null {
  switch (item.kind) {
    case 'command': return commandLabel(item.command);
    case 'fileChange':
      if (item.changes.length === 1) return { key: 'Zmienia {name}', params: { name: fileName(item.changes[0].path) } };
      return item.changes.length === 0 ? { key: 'Zmienia pliki' } : { key: 'Zmienia pliki: {count}', params: { count: String(item.changes.length) } };
    case 'toolCall': {
      if (item.action) return actionLabel(item.action, item.name);
      if (isControl(item)) {
        const step = controlStepOf(item);
        return step ? controlLabel(step) : { key: 'Używa programu na tym komputerze' };
      }
      if (isBrowserUse(item)) {
        const step = browserStepOf(item);
        return step ? browserLabel(step) : { key: 'Używa przeglądarki' };
      }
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

/** What each label says once the step is over, and what it says when nothing came of it. */
const PAST = {
  'Uruchamia testy': ['Uruchomiono testy', 'Nie uruchomiono polecenia'],
  'Instaluje pakiety': ['Zainstalowano pakiety', 'Nie uruchomiono polecenia'],
  'Uruchamia {name}': ['Uruchomiono {name}', 'Nie uruchomiono polecenia'],
  'Uruchamia polecenie': ['Uruchomiono polecenie', 'Nie uruchomiono polecenia'],
  'Zmienia {name}': ['Zmieniono {name}', 'Nie zmieniono {name}'],
  'Zmienia pliki': ['Zmieniono pliki', 'Nie zmieniono plików'],
  'Zmienia pliki: {count}': ['Zmieniono pliki: {count}', 'Nie zmieniono plików'],
  'Czyta {name}': ['Przeczytano {name}', 'Nie przeczytano {name}'],
  'Szuka w plikach': ['Przeszukano pliki', null],
  'Używa {name}': ['Użyto {name}', null],
  // A click that failed may still have done something.
  'Używa programu na tym komputerze': ['Użyto programu na tym komputerze', 'Próba użycia programu na tym komputerze'],
  'Używa przeglądarki': ['Użyto przeglądarki', 'Próba użycia przeglądarki'],
  'Szuka w internecie': ['Przeszukano internet', null],
  'Czeka na subagenta: {name}': ['Subagent: {name}', null],
} as const satisfies Partial<Record<MessageKey, readonly [MessageKey, MessageKey | null]>>;

/** The label of a step that runs no more. `isUndone`: it was refused, or it failed and changed or read nothing. */
export function pastLabel(label: StepLabel, isUndone = false): StepLabel {
  if (!('key' in label) || !Object.hasOwn(PAST, label.key)) return label;
  const [done, undone] = PAST[label.key as keyof typeof PAST];
  return { ...label, key: isUndone && undone || done };
}
