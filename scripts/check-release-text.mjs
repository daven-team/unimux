// Checks text before it ships: no em or en dashes, no protected name, and release notes the in-app changelog can render.
//
//   node scripts/check-release-text.mjs [--notes <version>] [--stdin] [--tracked] [files...]
//
//   --notes <version>  docs/releases/<version>.md has the layout the release needs, and its translations say as much as it does
//                      (docs/releases/<version>.<language>.md; a missing one is only told, the app shows the English one then)
//   --stdin            scans standard input (commit messages, branch names)
//   --tracked          scans every tracked text file and path for protected names, and docs, sources, scripts and
//                      top-level tests also for dashes
//
// Exit code 1 on any finding or problem. The protected names are never in the repository, not even as a hash: they are read,
// one per line, from .superpowers/protected-names.txt of the main checkout (gitignored; UNIMUX_PROTECTED_NAMES points at
// another file). Without that file the names are not checked, and the command says so.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOTES_LANGUAGES, ROOT, VERSION, notesProblems, rootPath, translationProblems } from './release-lib.mjs';

/** Tracked files that may keep a dash; every entry needs a comment with the reason. None today. */
export const DASH_ALLOWED = [];

const DASHES = [['\u2014', 'em-dash'], ['\u2013', 'en-dash']];
const NOT_WORD = /[^\p{L}\p{N}]+/u;
/** The most consecutive words that are tried as one name. */
const MAX_NAME_WORDS = 4;
const EXCERPT = 160;

const normalized = (text) => text.toLowerCase().split(NOT_WORD).join('');
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/** The hash `scanText` looks for: of the lowercase letters and digits only, so "Two-Words" and "two words" are one name. */
export const nameHash = (name) => sha256(normalized(name));

/** Whether a line holds one of the hashed names: as a word, as consecutive words, or as a part of a camelCase identifier. */
function hasName(line, hashes) {
  const seen = new Set();
  const matches = (candidate) => {
    if (!candidate || seen.has(candidate)) return false;
    seen.add(candidate);
    return hashes.has(sha256(candidate));
  };
  if (line.split(NOT_WORD).some((word) => matches(word.toLowerCase()))) return true;
  const parts = line
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
    .toLowerCase()
    .split(NOT_WORD)
    .filter(Boolean);
  return parts.some((_, i) => {
    let joined = '';
    return parts.slice(i, i + MAX_NAME_WORDS).some((part) => matches(joined += part));
  });
}

function excerpt(line, at = 0) {
  const start = line.length > EXCERPT ? Math.max(0, at - EXCERPT / 2) : 0;
  return line.slice(start, start + EXCERPT).trim();
}

/** Findings of one text, at most one of each kind per line: `{ source, line, kind, excerpt }`. */
export function scanText(text, source, { nameHashes = [] } = {}) {
  const hashes = new Set(nameHashes);
  const findings = [];
  text.split(/\r\n|\r|\n/).forEach((line, i) => {
    for (const [dash, kind] of DASHES) {
      const at = line.indexOf(dash);
      if (at >= 0) findings.push({ source, line: i + 1, kind, excerpt: excerpt(line, at) });
    }
    if (hashes.size && hasName(line, hashes)) findings.push({ source, line: i + 1, kind: 'forbidden-name', excerpt: excerpt(line) });
  });
  return findings;
}

/** Whether `--tracked` looks for dashes in this file (fixtures, goldens and lock files keep whatever they recorded). */
export function checksDashes(file) {
  if (DASH_ALLOWED.includes(file)) return false;
  return /\.md$|^src\/|^scripts\/|^src-tauri\/crates\/(?:.+\/)?src\/|^test\/[^/]+\.ts$/.test(file);
}

const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

/** The local list of protected names; a linked worktree uses the one of its main checkout. */
export function protectedNamesFile(env = process.env) {
  if (env.UNIMUX_PROTECTED_NAMES) return resolve(env.UNIMUX_PROTECTED_NAMES);
  return join(dirname(git('rev-parse', '--path-format=absolute', '--git-common-dir').trim()), '.superpowers', 'protected-names.txt');
}

/** The names in the file, or null when there is no such file. */
export function readProtectedNames(file) {
  if (!existsSync(file)) return null;
  return readFileSync(file, 'utf8').split(/\r?\n/).map((name) => name.trim()).filter((name) => normalized(name));
}

function parseArgs(argv) {
  const options = { notes: undefined, stdin: false, tracked: false, files: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--notes') {
      options.notes = argv[++i];
      if (!VERSION.test(options.notes ?? '')) throw new Error('--notes needs a version like 1.2.3');
    } else if (arg === '--stdin') options.stdin = true;
    else if (arg === '--tracked') options.tracked = true;
    else if (arg.startsWith('--')) throw new Error(`unknown option ${arg}`);
    else options.files.push(arg);
  }
  if (!options.notes && !options.stdin && !options.tracked && !options.files.length) {
    throw new Error('usage: node scripts/check-release-text.mjs [--notes <version>] [--stdin] [--tracked] [files...]');
  }
  return options;
}

function main(argv) {
  const options = parseArgs(argv);
  const namesFile = protectedNamesFile();
  const names = readProtectedNames(namesFile);
  if (!names?.length) console.log(`no protected names ${names ? 'in' : 'file'} ${namesFile}: names are not checked`);
  const plain = (names ?? []).map(normalized);
  const nameHashes = (names ?? []).map(nameHash);
  // Hashing every word of the repository takes long, so only a text that holds the letters of a name at all is hashed.
  const scan = (text, source) => {
    const letters = plain.length ? normalized(text) : '';
    return scanText(text, source, { nameHashes: plain.some((name) => letters.includes(name)) ? nameHashes : [] });
  };

  const findings = [];
  let problems = [];
  const files = new Map(options.files.map((file) => [resolve(file), file]));
  if (options.notes) {
    const file = `docs/releases/${options.notes}.md`;
    const english = readFileSync(rootPath(file), 'utf8');
    const add = (path) => { if (!files.has(resolve(rootPath(path)))) files.set(resolve(rootPath(path)), path); };
    problems = notesProblems(english, options.notes).map((problem) => `${file}: ${problem}`);
    add(file);
    for (const language of NOTES_LANGUAGES) {
      const other = `docs/releases/${options.notes}.${language}.md`;
      if (!existsSync(rootPath(other))) { console.log(`no ${other}: in this language the app shows the English notes`); continue; }
      problems.push(...translationProblems(english, readFileSync(rootPath(other), 'utf8'), options.notes).map((problem) => `${other}: ${problem}`));
      add(other);
    }
  }
  for (const [path, source] of files) findings.push(...scan(readFileSync(path, 'utf8'), source));
  if (options.stdin) findings.push(...scan(readFileSync(0, 'utf8'), 'stdin'));
  if (options.tracked) {
    const tracked = git('ls-files', '-z').split('\0').filter(Boolean);
    findings.push(...scan(tracked.join('\n'), 'git ls-files').filter((f) => f.kind === 'forbidden-name'));
    for (const file of tracked) {
      if (!existsSync(rootPath(file))) continue;
      const bytes = readFileSync(rootPath(file));
      if (bytes.includes(0)) continue;
      findings.push(...scan(bytes.toString('utf8'), file).filter((f) => f.kind === 'forbidden-name' || checksDashes(file)));
    }
  }

  for (const f of findings) console.log(`${f.source}:${f.line}: ${f.kind}: ${f.excerpt}`);
  for (const problem of problems) console.log(problem);
  const notes = !options.notes ? '' : problems.length ? `, ${problems.length} problems in the notes` : ', notes ok';
  console.log(`${findings.length} findings${notes}`);
  return findings.length || problems.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(`check-release-text: ${e instanceof Error ? e.message : e}`);
    process.exitCode = 1;
  }
}
