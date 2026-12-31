/**
 * Hides what looks like a secret in a text that is shown somewhere. The twin of `mask` in `unimux-chat/src/redact.rs`, with the
 * names and beginnings of `unimux-core/src/secrets.rs`; `test/fixtures/secret-masking.json` keeps both the same.
 */

const MASK = '***';

/** Parts of a name whose value is a secret; the name in small letters, without `-`, `_` and the like. */
const SECRET_PARTS = [
  'token', 'secret', 'passw', 'passphrase', 'pwd', 'apikey', 'accesskey', 'privatekey', 'authorization', 'credential', 'cookie', 'bearer', 'signature',
];
const SECRET_NAMES = ['auth', 'code', 'pass', 'pat', 'pin', 'sig'];
/** Last words of a name that are enough: `DB_PASS`, `X-Auth`, `GITHUB_PAT`. */
const SECRET_ENDS = ['auth', 'pass', 'pat'];
/** Names with such a part that say where the secret is, or how long it may be. */
const OTHER_ENDS = [
  'file', 'path', 'dir', 'folder', 'url', 'uri', 'endpoint', 'name', 'header', 'type', 'env', 'var', 'id', 'tokens', 'limit', 'length', 'ttl',
];
/** Switches that take no value: `--no-auth server.js`. */
const SWITCH_STARTS = ['no', 'disable', 'skip', 'allow', 'enable', 'use', 'with'];
/** First words of the options with one dash that are no `-p<password>`: `-port`, `-project-id`. */
const P_OPTIONS = [
  'pack', 'package', 'page', 'parallel', 'param', 'parent', 'pass', 'passphrase', 'passwd', 'password', 'pat', 'path', 'pattern', 'persist', 'pid',
  'pin', 'ping', 'pipe', 'pkg', 'plain', 'platform', 'plugin', 'policy', 'poll', 'pool', 'port', 'prefix', 'preset', 'pretty', 'preview', 'print',
  'private', 'profile', 'project', 'prompt', 'protocol', 'provider', 'proxy', 'public',
];
/** How well-known keys begin (`eyJ`: a JWT). */
const KEY_STARTS = [
  'sk-', 'sk_', 'pk_', 'rk_', 'xai-', 'ghp_', 'gho_', 'ghu_', 'ghs_', 'github_pat_', 'glpat-', 'AIza', 'AKIA', 'ASIA', 'eyJ', 'xox', 'npm_', 'hf_',
  'ntn_', 'secret_', 'lin_api_', 'figd_', 'dop_v1_', 'pat-',
];
const MIN_KEY = 12;
/** Values that say how, not what. */
const PLAIN_VALUES = ['true', 'false', 'none', 'null', 'oauth', 'basic', 'bearer', 'env'];
/** Commands whose `-p` is a password. The nearest known command before the option decides. */
const LOGIN_COMMANDS = ['login', 'sshpass', 'mongo', 'mongosh', 'mongodump'];
/** The same, but the password stands right behind the `-p`: a word after a space is something else. */
const GLUED_COMMANDS = ['mysql', 'mysqldump', 'mysqladmin', 'mariadb'];
/** Words that go on with a sentence after the name of an option (`--password is gone`), in the languages of the app. Any other word may be a password. */
const SENTENCE_WORDS = new Set(`
  a al als an and ao aos are as au auch auf aus aux avant avec bei bis but by can cannot ce como con czy da das de del
  dem den der des did die do doch does dos du durch e ein eine einen el elle em en entfällt est esta este está et foi
  for from fue für gibt goes gone has hat have i ich if il im in instead into is ist it its jak jako jest jeśli już já
  kann können la las le les lo los lub ma mais mają mit może można musi muss must na ne nem nicht nie no non not now nur
  não o od oder ohne on once only or oraz ou para pas pero peut po pod podaj podaje pode por pour przed przez przy puede
  que qui sans se sem ser sera será sich sie sin sind sirve się soll sollte son sont steht sur só są służy tak takes te
  that the then this to tylko um uma un una und une usado uses using usunięto użyj von vor w was wenn were when where
  which will wird with without works wurde wymaga y z za zawsze ze został została zostało zu zum zur à é és
`.trim().split(/\s+/));
/** Commands whose `-p` is something else. */
const OTHER_COMMANDS = [
  'bun', 'bunx', 'cargo', 'claude', 'codex', 'compose', 'cp', 'docker', 'gemini', 'git', 'grep', 'install', 'jest', 'ls', 'mkdir', 'nc', 'node',
  'npm', 'npx', 'opencode', 'patch', 'perl', 'pi', 'playwright', 'pnpm', 'pnpx', 'podman', 'ps', 'pytest', 'read', 'rsync', 'scp', 'sed', 'ssh',
  'tar', 'tsc', 'unzip', 'uv', 'uvx', 'vitest', 'yarn',
];

/** A value in quotes, also without the closing one, or a word of a command. */
const VALUE = String.raw`("[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s"'${'`'};|&]+)`;
const START = String.raw`(^|[\s"'${'`'}(])`;
const ADDRESS = /:\/\/(?:[^\s"'/?#]*|[^\s"'/@:]*:([^\s"'@]*))@/g;
const LOGIN = new RegExp(String.raw`${START}(-u|-U|--user|--userpwd|--proxy-user)(\s+|=|)${VALUE}`, 'g');
const PASSWORD = new RegExp(String.raw`${START}-p(\s+|=|)${VALUE}`, 'g');
const OPTION = new RegExp(String.raw`${START}(--?)([A-Za-z][A-Za-z0-9_.-]*)(\s+)${VALUE}`, 'g');
/** The sign tells an assignment from `==`, `=>` and `::`. A value stands in the line of its name. A name is only looked for where
 *  a word begins: from every letter of a long word it took seconds. */
const NAME = /(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]+)\\?["']?[^\S\r\n]*([=:][=:>]*)[^\S\r\n]*\\?/g;
const NAMED_VALUE = /^((?:(?:bearer|basic|token|apikey) )?)(\$\{[^}]*\}?|"[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s"'`,;&#(){}[\]]+)/i;
const WORD = /[A-Za-z0-9_.~+-]+=*/g;
const REFERENCE = /^(?:\$\{[^}]*\}?|\$(?:env:)?[A-Za-z0-9_]+|%[A-Za-z0-9_]+%)$/;

function isSecretName(raw: string): boolean {
  const small = raw.toLowerCase();
  const last = small.split(/[^a-z0-9]/).pop()!;
  const name = small.replace(/[^a-z0-9]/g, '');
  const isSecret = SECRET_ENDS.includes(last) || SECRET_PARTS.some((part) => name.includes(part)) || name.endsWith('key') || SECRET_NAMES.includes(name);
  return isSecret && !OTHER_ENDS.some((end) => name.endsWith(end));
}

const isSwitch = (name: string): boolean => SWITCH_STARTS.some((start) => name.toLowerCase().startsWith(start));

function isPOption(word: string): boolean {
  const [name] = word.replace(/^-+/, '').split(/[^A-Za-z]/);
  return P_OPTIONS.some((option) => option === name || `${option}s` === name);
}

const hasKeyStart = (word: string): boolean => word.length >= MIN_KEY && /[0-9A-Z]/.test(word) && KEY_STARTS.some((start) => word.startsWith(start));

/** The mask in the quotes of `value`. */
function quoted(value: string): string {
  const [quote] = value;
  if (quote !== '"' && quote !== "'") return MASK;
  const isClosed = value.length > 1 && value.endsWith(quote);
  // In a text in a text the closing quote has a backslash before it.
  return `${quote}${MASK}${isClosed && value.at(-2) === '\\' ? '\\' : ''}${isClosed ? quote : ''}`;
}

const unquoted = (value: string): string => value.replace(/^["'\\]+|["'\\]+$/g, '');
const isReference = (value: string): boolean => REFERENCE.test(unquoted(value));
const isPath = (value: string): boolean => /^(?:[A-Za-z]:[\\/]|\/|\.{1,2}[\\/]|~\/|\\\\)/.test(value.replace(/^["']+/, ''));

/** A port, the ports of a container, or the numbers of a user and a group. */
function isNumber(value: string): boolean {
  const plain = unquoted(value).replace(/(?:\/tcp)+$/, '').replace(/(?:\/udp)+$/, '');
  return /^[\d.:-]*\d[\d.:-]*$/.test(plain);
}

/** Whether `value` tells nothing: no letter or digit, a word that says how, a reference, or the number or the name of an error (`code: 1`, `code: ENOENT`). */
function isPlain(name: string, value: string): boolean {
  const word = unquoted(value);
  const isExitCode = name.toLowerCase() === 'code' && /^(?:\d*|[A-Z_]*)$/.test(word);
  return !/[\p{L}\p{N}]/u.test(word) || word === MASK || isExitCode || PLAIN_VALUES.includes(word.toLowerCase()) || isReference(value);
}

/** What a help text writes for a value: `<key>`, `[KEY]`, `(optional)`, `(default: ...`, `...`. */
function isPlaceholder(value: string): boolean {
  const plain = unquoted(value);
  const word = plain.replace(/[.,:?!]+$/, '');
  return word === '' && plain.startsWith('...') || word === '(default' || !/\d/.test(word) && /^(?:<.*>|\[.*\]|\(.*\))$/s.test(word);
}

/** What `-p` of the nearest known command in the last command of `text` means; `null` without one. */
function nearestCommand(text: string): 'password' | 'other' | null {
  for (const word of text.split(/[;|&\n]/).pop()!.split(/\s+/).reverse()) {
    const name = word.replace(/^["'`(]+|["'`(]+$/g, '').split(/[\\/]/).pop()!.toLowerCase().replace(/\.(?:exe|cmd)$/, '');
    if (LOGIN_COMMANDS.includes(name) || GLUED_COMMANDS.includes(name)) return 'password';
    if (OTHER_COMMANDS.includes(name)) return 'other';
  }
  return null;
}

/**
 * Whether `value` surely goes on with a sentence that names an option: one of the words that do, and `before` is neither in a
 * code span nor a command. In doubt it is a password: a hidden word costs less than a shown one.
 */
const isSentence = (before: string, value: string): boolean =>
  SENTENCE_WORDS.has(value.replace(/[.,:?!]+$/, '').toLowerCase()) && before.split('`').length % 2 === 1 && nearestCommand(before) === null;

/**
 * `text` with the value masked after every option of `pattern` where `isSecret` says so. The first group of `pattern` is what
 * stands before the option, its last two are the space and the value. What is no secret is read again: it may be an option
 * itself, or have one in its quotes.
 */
function maskOptions(text: string, pattern: RegExp, isSecret: (groups: readonly string[], before: string) => boolean): string {
  let out = '';
  let from = 0;
  pattern.lastIndex = 0;
  for (let found = pattern.exec(text); found; found = pattern.exec(text)) {
    const [space, value] = found.slice(-2);
    const end = found.index + found[0].length;
    if (isSecret(found, text.slice(0, found.index + found[1].length))) {
      out += text.slice(from, end - value.length) + quoted(value);
      from = end;
    } else {
      pattern.lastIndex = end - value.length - space.length;
    }
  }
  return out + text.slice(from);
}

/** `name=value`, `name: value`, `"name":"value"`, `?name=value&`. What follows a name that is no secret may be such a name again. */
function maskNamed(text: string): string {
  let out = '';
  let from = 0;
  for (const head of text.matchAll(NAME)) {
    const at = head.index + head[0].length;
    const name = head[1].replace(/^-+/, '');
    if (head.index < from || !['=', ':', ':='].includes(head[2]) || !isSecretName(name)) continue;
    const [all, scheme, value] = NAMED_VALUE.exec(text.slice(at)) ?? [];
    if (all === undefined || isPlain(name, value) || head[0].includes(':') && isPath(value)) continue;
    out += text.slice(from, at) + scheme + quoted(value);
    from = at + all.length;
  }
  return out + text.slice(from);
}

/**
 * `text` with everything that looks like a secret replaced by `***`: values with a secret name, logins in addresses, the values
 * of `-u`, `--user`, `-p` and `--password`, and keys known by their beginning. Mask before a text is cut: half a key has lost
 * what tells it.
 */
export function maskSecrets(text: string): string {
  // `localhost:3000/@vite` has a port and no login.
  let known = text.replace(ADDRESS, (all, rest?: string) => (all === '://@' || rest !== undefined && /^\d+\//.test(rest) ? all : `://${MASK}@`));
  known = maskOptions(known, LOGIN, ([, , option, space, value]) => {
    const isLogin = value.includes(':') && !value.includes('://') && !isPath(value) && !isNumber(value);
    // `-url=...` is another option, and only the short one stands without a space.
    const isOther = space === '' && (option !== '-u' || value.split(':')[0].includes('='));
    return isLogin && !isOther && !isPlaceholder(value);
  });
  known = maskOptions(known, PASSWORD, ([, , space, value], before) => {
    if (value.startsWith('-') || isReference(value) || isPlaceholder(value)) return false;
    const takes = nearestCommand(before);
    if (takes !== null) return takes === 'password';
    return !(space === '' && isPOption(`-p${value}`)) && !isPath(value) && !isNumber(value) && !isSentence(before, value);
  });
  known = maskOptions(known, OPTION, ([, , , name, , value], before) => (
    isSecretName(name) && !isSwitch(name) && !value.startsWith('-') && !isPlain(name, value) && !isPlaceholder(value) && !isSentence(before, value)
  ));
  return maskNamed(known).replace(WORD, (word) => (hasKeyStart(word.replace(/^-+/, '')) ? MASK : word));
}

/** Far more than a line shows. */
const READ_CHARS = 4000;

/** One line of at most `max` characters, its secrets masked before anything is cut. */
export function shortText(text: string, max: number): string {
  const line = maskSecrets(text.replace(/\s+/g, ' ').trim().slice(0, READ_CHARS)).trim();
  const letters = [...line];
  return letters.length <= max ? line : `${letters.slice(0, max - 3).join('').trimEnd()}...`;
}
