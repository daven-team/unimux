// The rules of scripts/verify-cli-contract.mjs (1.3.0): finding an installed CLI like the app's detector, reading its version
// like `unimux_providers::version`, what its help has to mention, the difference of two Codex app-server schemas and the
// answer to an ACP handshake. Pure, except for the `isFile` and `realPath` callbacks; tested by test/cli-contract-lib.test.ts.
import { posix, win32 } from 'node:path';

const VERSION_RULES = {
  /** The first x.y.z(-pre) (`semver_first`). */
  'semver-first': (text) => text.match(/\b\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?\b/)?.[0] ?? null,
  /** The first v<major>.<minor>(.<patch>); a missing patch is 0 (`prefixed_v`). */
  'prefixed-v': (text) => {
    const m = text.match(/\bv(\d+)\.(\d+)(?!\d)(?:\.(\d+)\b|(?!\.\d|\w))/);
    return m && `${m[1]}.${m[2]}.${m[3] ?? 0}`;
  },
  /** The first of the two that finds one (OpenCode 1 prints `1.19.6`, OpenCode 2 `opencode v2.6.7`). */
  'semver-or-v': (text) => VERSION_RULES['semver-first'](text) ?? VERSION_RULES['prefixed-v'](text),
};

/** The version in what `--version` printed, by the descriptor's `versionParse`; null when there is none. */
export function parseVersion(rule, output) {
  if (!Object.hasOwn(VERSION_RULES, rule)) throw new Error(`no rule for versionParse "${rule}"`);
  return VERSION_RULES[rule](output);
}

/** The arguments and the config of an endpoint cell (test/fixtures/opencode-endpoint.json) for the installed OpenCode, like
 * unimux-providers custom.rs: 1.x has its own, a version that is not known counts as 2.x. */
export const openCodeForm = (fixture, version) => (Number.parseInt(version ?? '', 10) < 2 ? fixture.v1 : fixture);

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
 * The account folders of all providers inside the scratch `home`. Codex, and what else asks the system for the user's folder,
 * goes to the real one whatever USERPROFILE and HOME say: only its own variable keeps it away.
 */
export const accountHomes = (providers, home) =>
  Object.fromEntries(providers.filter((p) => p.accountHomeEnv).map((p) => [p.accountHomeEnv, `${home}/.${p.id}`]));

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

/** 'none', 'one' (<value> or [value]) or 'many' (<values...>) for what follows a flag in a help text. */
function valueArity(text) {
  if (/^[<[][^>\]]*\.\.\.[>\]]/.test(text)) return 'many';
  return /^[<[]/.test(text) ? 'one' : 'none';
}
/**
 * The arity a help text gives a flag: 'none' (a switch), 'one' (<value> or [value]) or 'many' (<values...>); null when absent.
 * Matches the option column of commander (claude) and clap (codex) help output, with or without a short alias.
 */
export function arity(help, flag) {
  const line = help.split(/\r?\n/).find((l) => new RegExp(`^\\s{0,6}(?:-\\w,\\s*)?${flag.replace(/[-]/g, '\\-')}(?:[\\s,=]|$)`).test(l));
  return line ? valueArity(line.slice(line.indexOf(flag) + flag.length).trim().split(/\s{2,}/)[0]) : null;
}
/** The arity commander names when `flag` came last and without its value; null when it says anything else (the flag is unknown). */
export function arityOfMissingValue(output, flag) {
  const [, value] = output.match(new RegExp(`option '(?:-\\w, )?${flag} ([<[][^']*)' argument missing`)) ?? [];
  return value ? valueArity(value) : null;
}

/**
 * The program that speaks Agent mode, like chat_wiring.rs `agent_binary`: the CLI itself, or `agentBinary` next to it or next to
 * what its link points to; null when it is not there.
 */
export function agentProgram(d, file, { platform, isFile, realPath }) {
  if (!d.agentBinary) return file;
  const path = platform === 'win32' ? win32 : posix;
  return [file, realPath(file)].map((cli) => path.join(path.dirname(cli), d.agentBinary + path.extname(cli))).find((at) => isFile(at)) ?? null;
}

/** What an agent answered to `initialize`: `{ ok }` for the report or `{ problem }`. unimux speaks version 1 of ACP only. */
export function acpAnswer(reply) {
  if (reply.error) return { problem: `initialize was refused: ${JSON.stringify(reply.error).slice(0, 300)}` };
  const version = reply.result?.protocolVersion;
  if (version !== 1) return { problem: `ACP protocol version ${JSON.stringify(version)}, unimux speaks 1` };
  const methods = reply.result.authMethods ?? [];
  if (!Array.isArray(methods) || methods.some((method) => typeof method?.id !== 'string')) return { problem: 'authMethods is not a list of methods with an id' };
  return { ok: `protocol ${version}, auth methods: ${methods.map((method) => method.id).join(', ') || 'none'}` };
}

/** The methods of the Codex app-server unimux uses: `USED_METHODS` of codex/map.rs, whose constants are in codex/approval.rs. */
export function usedCodexMethods(mapSource, approvalSource) {
  const constants = Object.fromEntries([...approvalSource.matchAll(/const (\w+): &str = "([^"]+)";/g)].map(([, name, value]) => [name, value]));
  const [, list] = mapSource.match(/const USED_METHODS: &\[&str\] = &\[([^\]]*)\]/) ?? [];
  const methods = [...(list ?? '').matchAll(/"([^"]+)"|(\w+)/g)].map(([, text, name]) => text ?? constants[name]);
  if (!methods.length || methods.includes(undefined)) throw new Error('USED_METHODS of codex/map.rs could not be read');
  return methods;
}

/** The committed schema to compare with: the one of the installed version, else the newest. */
export const schemaVersion = (committed, installed) =>
  (committed.includes(installed) ? installed : [...committed].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1));

const SCHEMA_TEXTS = new Set(['title', 'description', 'default', 'required', 'enum', 'const', 'properties', 'definitions']);
/** Collects the method names, and the fields (`Type.field`, with ` (required)`) and the values (`Type = value`) of a JSON schema. */
function readSchema(node, owner, out) {
  if (Array.isArray(node)) { for (const item of node) readSchema(item, owner, out); return; }
  if (!node || typeof node !== 'object') return;
  const methods = node.properties?.method?.enum;
  if (Array.isArray(methods)) { for (const method of methods) out.methods.add(method); return; }
  const own = typeof node.title === 'string' ? node.title : owner;
  for (const [name, field] of Object.entries(node.properties ?? {})) {
    out.parts.add(`${own}.${name}${node.required?.includes(name) ? ' (required)' : ''}`);
    readSchema(field, `${own}.${name}`, out);
  }
  for (const value of [...(node.enum ?? []), ...('const' in node ? [node.const] : [])]) out.parts.add(`${own} = ${value}`);
  for (const [name, definition] of Object.entries(node.definitions ?? {})) readSchema(definition, name, out);
  for (const [key, value] of Object.entries(node)) if (!SCHEMA_TEXTS.has(key)) readSchema(value, own, out);
}

/**
 * The committed Codex app-server schema (`ours`) against the one of the installed CLI (`theirs`), both file name -> JSON:
 * `removed`: methods of `used` that are gone, unimux breaks without them; `added` and `gone`: every other difference.
 */
export function schemaDiff(ours, theirs, used) {
  const read = (files) => {
    const out = { methods: new Set(), parts: new Set() };
    for (const name of Object.keys(ours)) if (files[name]) readSchema(files[name], name, out);
    return out;
  };
  const [before, now] = [read(ours), read(theirs)];
  const only = (a, b) => [...[...a.methods].filter((m) => !b.methods.has(m)).map((m) => `method ${m}`), ...[...a.parts].filter((p) => !b.parts.has(p))];
  const removed = used.filter((method) => !now.methods.has(method));
  const files = Object.keys(ours).filter((name) => !theirs[name]).map((name) => `file ${name}`);
  return { removed, added: only(now, before), gone: [...files, ...only(before, now).filter((part) => !removed.includes(part.replace(/^method /, '')))] };
}
