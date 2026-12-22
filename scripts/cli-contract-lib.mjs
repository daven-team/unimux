// The rules of the provider part of scripts/verify-cli-contract.mjs (1.3.0): finding an installed CLI like the app's detector,
// reading its version like `unimux_providers::version`, and what its help has to mention. Pure, except for the `isFile` callback;
// tested by test/cli-contract-lib.test.ts.
import { posix, win32 } from 'node:path';

const VERSION_RULES = {
  /** The first x.y.z(-pre) (`semver_first`). */
  'semver-first': (text) => text.match(/\b\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?\b/)?.[0] ?? null,
  /** The first v<major>.<minor>(.<patch>); a missing patch is 0 (`prefixed_v`). */
  'prefixed-v': (text) => {
    const m = text.match(/\bv(\d+)\.(\d+)(?!\d)(?:\.(\d+)\b|(?!\.\d|\w))/);
    return m && `${m[1]}.${m[2]}.${m[3] ?? 0}`;
  },
};

/** The version in what `--version` printed, by the descriptor's `versionParse`; null when there is none. */
export function parseVersion(rule, output) {
  if (!Object.hasOwn(VERSION_RULES, rule)) throw new Error(`no rule for versionParse "${rule}"`);
  return VERSION_RULES[rule](output);
}

/** Whether a help text names `token`: the whole flag or command, not a part of a longer one. */
export function mentions(help, token) {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`).test(help);
}

const isFlag = (arg) => arg.startsWith('-');
/** The options and the command an argv starts with, up to the command: options without `=value`. */
function leading(args) {
  const command = args.findIndex((arg) => !isFlag(arg));
  return args.slice(0, command < 0 ? args.length : command + 1).map((arg) => (isFlag(arg) ? arg.split('=')[0] : arg));
}

/**
 * What `<binary> --help` has to name. `flags`: the options unimux puts on the CLI line, one that is gone breaks a cell.
 * `hints`: what the registry uses to resume, update, sign in and out and start Agent mode; a top-level help may leave them
 * out, so they are worth a warning only.
 */
export function expectedInHelp(d) {
  const flags = [...(d.tui?.args ?? []), d.tui?.modelFlag, ...d.autoUpdateOff.args].filter((arg) => arg && isFlag(arg)).map((arg) => arg.split('=')[0]);
  const commands = [
    d.tui?.resume ?? [],
    (d.update.command ?? '').split(' ').slice(1),
    ...d.signIn.map((method) => (method.argv ?? []).slice(1)),
    (d.signOut?.argv ?? []).slice(1),
    // An Agent mode binary of its own has its own help.
    d.agentBinary ? [] : d.agent?.argv ?? [],
  ];
  const hints = commands.flatMap(leading).filter((arg) => !flags.includes(arg) && !arg.includes('{'));
  return { flags: [...new Set(flags)], hints: [...new Set(hints)] };
}

const envGet = (env, name, win) => (win ? Object.entries(env).find(([key]) => key.toUpperCase() === name.toUpperCase())?.[1] : env[name]);

/**
 * The installed CLI of a provider: `UNIMUX_<ID>_PATH`, else PATH, else its fixed folders (`{ file }`); null when it is not
 * installed. `{ missingOverride }`: that variable names no file; `{ trap }`: it names a program that is not the CLI.
 * A trap on PATH is passed over like in the app.
 */
export function findProviderCli(d, { env, platform, home, isFile }) {
  const win = platform === 'win32';
  const path = win ? win32 : posix;
  const isTrap = (file) => d.binaryTraps.includes(path.parse(file).name.toLowerCase());
  const override = envGet(env, `UNIMUX_${d.id.toUpperCase().replaceAll('-', '_')}_PATH`, win)?.trim();
  if (override) {
    if (!isFile(override)) return { missingOverride: override };
    return isTrap(override) ? { trap: override } : { file: override };
  }
  const names = win ? ['.exe', '.com', '.bat', '.cmd'].map((ext) => d.binary + ext) : [d.binary];
  const inDirs = (dirs) => dirs.flatMap((dir) => names.map((name) => path.join(dir, name))).find((file) => isFile(file));
  const onPath = d.binaryTraps.includes(d.binary) ? undefined : inDirs((envGet(env, 'PATH', win) ?? '').split(path.delimiter).filter(Boolean));
  const fixed = (win ? d.windowsFallbacks : d.macFallbacks)
    .map((dir) => dir.replace(/^~(?=[\\/])/, () => home).replace(/%(\w+)%/g, (whole, name) => envGet(env, name, win) || whole))
    .filter((dir) => !dir.includes('%'));
  const file = onPath ?? inDirs(fixed);
  return file ? { file } : null;
}

/**
 * The environment a CLI is asked in: `base` without the user's keys, config folders and Claude Code markers, the scratch
 * `homeEnv` on top, and the provider's own auto-update off.
 */
export function providerCliEnv(d, providers, base, homeEnv) {
  const drop = new Set(['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', ...Object.keys(homeEnv)]);
  for (const p of providers) {
    if (p.accountHomeEnv) drop.add(p.accountHomeEnv);
    for (const method of p.signIn) if (method.kind === 'apiKey') drop.add(method.env);
  }
  const kept = Object.entries(base).filter(([key]) => !drop.has(key.toUpperCase()) && !/^(XDG|OPENCODE)_/i.test(key));
  const own = [...d.autoUpdateOff.env, ...d.quirks.env].map(({ name, value }) => [name, value]);
  return { ...Object.fromEntries(kept), ...homeEnv, ...Object.fromEntries(own) };
}
