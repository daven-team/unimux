import { codexHookOverrides } from './codexHooks';
import { shellSafeText } from './delegation';
import { withResetTail } from './termReset';
import { startClear } from './startScreen';
import { PROVIDER_REGISTRY, type BuiltinProviderId } from './providers.gen';
import { providerDisplayName, type ProviderId, type ProviderNameSource, type ProviderPrefs } from './providers';
import { providerColor } from '../renderer/src/theme/tokens';
import type { AppState, Profile, ShellKind } from './types';

export const DEFAULT_PROFILES: Profile[] = [
  { id: 'claude', name: 'Claude', cli: 'claude', args: '', color: '#d97757' },
  { id: 'codex', name: 'Codex', cli: 'codex', args: '', color: '#10a37f' },
  { id: 'shell', name: 'PowerShell', cli: 'shell', args: '', color: '#7a7a7a' },
];

/** Ids of the built-in shell profile (ssh-shell: its copy restored for SSH cells, see ensureShellProfile). */
const BUILT_IN_SHELL_IDS = new Set(['shell', 'ssh-shell']);
/** Names the built-in shell profile was shipped with (PowerShell on Windows, Terminal on macOS and Linux). */
const BUILT_IN_SHELL_NAMES = new Set(['PowerShell', 'Terminal']);
const SHELL_NAMES: Record<ShellKind, string> = { pwsh: 'PowerShell', powershell: 'Windows PowerShell', cmd: 'Wiersz polecenia', zsh: 'zsh', bash: 'bash' };

/**
 * The name a profile is shown with. The built-in shell profile, while it keeps its shipped name, is named after the shell chosen
 * in Settings (a cell set to cmd does not say "PowerShell"); a renamed or custom profile keeps its own name.
 */
export function shownProfileName(profile: Pick<Profile, 'id' | 'name' | 'cli'>, shell: ShellKind, tr: (key: 'Wiersz polecenia') => string = (key) => key): string {
  if (profile.cli !== 'shell' || !BUILT_IN_SHELL_IDS.has(profile.id) || !BUILT_IN_SHELL_NAMES.has(profile.name.trim())) return profile.name;
  return shell === 'cmd' ? tr('Wiersz polecenia') : SHELL_NAMES[shell] ?? profile.name;
}

/**
 * A profile named only after what it runs ("Claude", "Codex", the built-in shell's shipped name): the cell's icon already says
 * that, so the header does not repeat it among the details (1.0.9). A profile the user named otherwise tells more and is kept.
 */
export function genericProfileName(profile: Pick<Profile, 'id' | 'name' | 'cli'>): boolean {
  if (profile.cli === 'shell') return BUILT_IN_SHELL_IDS.has(profile.id) && BUILT_IN_SHELL_NAMES.has(profile.name.trim());
  const name = profile.name.trim().replace(/\s+/g, ' ').toLowerCase();
  return GENERIC_AGENT_NAMES[profile.cli]?.includes(name) || DEFAULT_PROFILES.some((p) => p.cli === profile.cli && p.name.toLowerCase() === name);
}
/** Names a profile is often given besides the registry ones (lower case). */
const EXTRA_AGENT_NAMES: Partial<Record<BuiltinProviderId, string[]>> = { codex: ['codex cli', 'openai codex'] };
/** The product names of the agents, as a profile is often called (lower case): the id, the display and command names. */
const GENERIC_AGENT_NAMES: Partial<Record<Profile['cli'], string[]>> = Object.fromEntries(PROVIDER_REGISTRY.map((d) => [
  d.id,
  [...new Set([d.id, d.displayName.toLowerCase(), d.cliName.toLowerCase(), ...(EXTRA_AGENT_NAMES[d.id] ?? [])])],
]));

/**
 * The colour of a provider's cell profile: Claude and Codex keep their 1.2.8 profile colours, the others take their
 * provider token (theme/tokens.ts `providerColor`).
 */
export const PROVIDER_COLORS: Readonly<Record<BuiltinProviderId, string>> = Object.freeze(Object.fromEntries(
  PROVIDER_REGISTRY.map((d) => [d.id, DEFAULT_PROFILES.find((p) => p.cli === d.id)?.color ?? providerColor(d.id)]),
) as Record<BuiltinProviderId, string>);

/**
 * The state with a cell profile for the provider (created when it is first enabled, so existing users see no flood of
 * profiles). The same state object when a profile of that provider exists or the provider has no CLI mode. The profile id
 * is the provider id, else `<id>-profile` (then `-2`, `-3` ...) when a profile of another CLI holds it.
 */
export function ensureProviderProfile(state: AppState, id: ProviderId): AppState {
  if (id === 'shell' || state.profiles.some((p) => p.cli === id)) return state;
  const builtin = PROVIDER_REGISTRY.find((d) => d.id === id);
  if (builtin && !builtin.hasCliMode) return state;
  const taken = new Set(state.profiles.map((p) => p.id));
  let profileId = taken.has(id) ? `${id}-profile` : id;
  for (let n = 2; taken.has(profileId); n++) profileId = `${id}-profile-${n}`;
  const color = builtin ? PROVIDER_COLORS[builtin.id] : providerColor(id);
  const profile: Profile = { id: profileId, name: providerDisplayName(id, state.settings as ProviderNameSource), cli: id, args: '', color };
  return { ...state, profiles: [...state.profiles, profile] };
}

/**
 * The CLIs the profile picker offers: Claude, Codex, the enabled providers with a CLI mode (only while the `providers`
 * feature is on), the shell, and last the profile's current value when it is none of those (`available: false`, shown as
 * unavailable: its cells start a plain shell).
 */
export function profileCliChoices(current: string, providers: Record<ProviderId, ProviderPrefs> | undefined, providersOn: boolean): { cli: string; available: boolean }[] {
  const enabled = providersOn
    ? PROVIDER_REGISTRY.filter((d) => d.id !== 'claude' && d.id !== 'codex' && d.hasCliMode && providers?.[d.id]?.enabled === true).map((d) => d.id)
    : [];
  const list = ['claude', 'codex', ...enabled, 'shell'].map((cli) => ({ cli, available: true }));
  return list.some((c) => c.cli === current) ? list : [...list, { cli: current, available: false }];
}

/** The shell a cell's name follows: the one its terminal was started with, else the one of Settings > Terminal. */
export function cellShell(cell: { shell?: ShellKind } | undefined, setting: ShellKind): ShellKind {
  return cell?.shell ?? setting;
}

/** Profiles shipped by earlier versions, folded into their base profile. */
export const RETIRED_PROFILES: Record<string, string> = { 'claude-opus': 'claude', 'codex-high': 'codex' };
/** How long Codex waits for one unimux MCP tool call (its default is 60 s); 1.2.8: 600 s, so an app action the user confirms in unimux and then a clone or push fit. */
export const MCP_TOOL_TIMEOUT_SEC = 600;

/** PowerShell single-quoted literal. */
export const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;
/** POSIX shell single-quoted literal (bash/zsh). */
export const posixQuote = (s: string) => "'" + s.replace(/'/g, "'\"'\"'") + "'";

/** Quotes a path for the cell's shell (cmd has no single-quote strings). */
export const shellQuote = (s: string, shell: ShellKind = 'pwsh') =>
  shell === 'cmd' ? `"${s}"` : shell === 'zsh' || shell === 'bash' ? posixQuote(s) : psQuote(s);

export interface LaunchOptions {
  model?: string;
  mode: 'new' | 'resume';
  sessionId?: string;
  /** Per-cell Claude settings file carrying our status hooks. */
  claudeSettingsPath?: string;
  shell?: ShellKind;
  /** Per-process hook URL of a Codex cell (see codexHooks.ts); without it Codex only gets plain terminal notifications. */
  codexNotifyUrl?: string;
  /**
   * App-owned, per-cell MCP configuration; never changes the user's global config. Claude reads the server and its token from
   * `claudeConfigPath` (a literal header, see main/mcpCellConfig.ts); Codex reads the token from the `tokenEnv` variable.
   */
  mcp?: { url: string; tokenEnv?: string; claudeConfigPath?: string };
  /**
   * First prompt for a new conversation. PowerShell and POSIX shells read it from `file`
   * (keeping newlines and quotes intact); cmd gets the text inline on one line.
   */
  initialPrompt?: { file: string; text: string };
  /**
   * 1.1.4: a prompt for a resumed conversation (the user restarted an agent that has open tasks); same form as initialPrompt.
   * Claude: `claude <prompt> --resume <id>`, Codex: `codex resume <id> ... <prompt>`.
   */
  resumePrompt?: { file: string; text: string };
  /**
   * 1.1.4: extra system instructions (a coordinator's delegation rules): Claude `--append-system-prompt`, Codex
   * `-c developer_instructions`. One line of plain words (see delegation.ts shellSafeText); cleaned again here.
   */
  systemPrompt?: string;
  /** 1.1.4: URL the launch line posts to once the CLI ended (with its exit code), see termReset.ts withResetTail. */
  exitUrl?: string;
}

/** Quotes the system instructions as one argument of the cell's shell (plain words only, see shellSafeText). */
function systemArg(text: string, shell: ShellKind = 'pwsh'): string {
  return shell === 'cmd' ? `"${shellSafeText(text)}"` : shellQuote(shellSafeText(text), shell);
}

function promptArg(p: { file: string; text: string }, shell: ShellKind = 'pwsh'): string {
  if (shell === 'zsh' || shell === 'bash') return `"$(cat ${posixQuote(p.file)})"`;
  if (shell === 'cmd') return `"${p.text.replace(/\s+/g, ' ').replace(/"/g, "'").trim()}"`;
  return `(Get-Content -Raw -Encoding utf8 -LiteralPath ${psQuote(p.file)})`;
}

/** The agent's own command line (what the CLI is started with); null for plain shell profiles. */
export function buildCliCommand(profile: Profile, opts: LaunchOptions): string | null {
  // A cell override replaces a profile's model flag instead of giving the CLI duplicates.
  const args = (opts.model ? profile.args.replace(/(?:^|\s)(?:--model(?:=|\s+)|-m\s+)(?:"[^"]*"|'[^']*'|[^\s]+)/g, ' ') : profile.args).trim();
  const parts: string[] = [];
  // 1.1.3: Claude Code takes several files after --mcp-config (2.1.3xx), so a prompt after the options would be read as one
  // more config file ("MCP config file not found: <the task>") and the CLI would exit: the prompt goes first.
  const prompt = opts.mode === 'new' ? opts.initialPrompt : opts.sessionId ? opts.resumePrompt : undefined;
  const claudePrompt = profile.cli === 'claude' && prompt?.text.trim() ? promptArg(prompt, opts.shell) : null;
  const system = opts.systemPrompt ? shellSafeText(opts.systemPrompt) : '';
  if (profile.cli === 'claude') {
    parts.push('claude');
    if (claudePrompt) parts.push(claudePrompt);
    if (opts.sessionId) parts.push(opts.mode === 'resume' ? '--resume' : '--session-id', opts.sessionId);
    if (opts.claudeSettingsPath) parts.push('--settings', shellQuote(opts.claudeSettingsPath, opts.shell));
    if (opts.mcp?.claudeConfigPath) parts.push('--mcp-config', shellQuote(opts.mcp.claudeConfigPath, opts.shell));
    // One argument (`--append-system-prompt <prompt>`), never variadic: it may stand before --mcp-config.
    if (system) parts.push('--append-system-prompt', systemArg(system, opts.shell));
  } else if (profile.cli === 'codex') {
    parts.push('codex');
    if (opts.mode === 'resume' && opts.sessionId) parts.push('resume', opts.sessionId);
    if (opts.codexNotifyUrl) {
      // Single-quoted TOML inside; cmd has no single-quote strings, so it gets double quotes around the whole override.
      for (const override of codexHookOverrides(opts.codexNotifyUrl)) parts.push('-c', opts.shell === 'cmd' ? `"${override}"` : shellQuote(override, opts.shell));
    } else parts.push('-c', 'tui.notifications=true');
    if (opts.mcp?.tokenEnv) {
      for (const [key, value] of [['url', opts.mcp.url], ['bearer_token_env_var', opts.mcp.tokenEnv]]) {
        const setting = `mcp_servers.unimux.${key}=${JSON.stringify(value)}`;
        // cmd does not interpret TOML single quotes; these generated values contain no spaces/apostrophes.
        parts.push('-c', opts.shell === 'cmd' ? `mcp_servers.unimux.${key}='${value}'` : shellQuote(setting, opts.shell));
      }
      // Codex gives a tool 60 s by default; create_grid with worktrees, close_grid and the confirmed app actions take longer (a number: no quoting).
      parts.push('-c', `mcp_servers.unimux.tool_timeout_sec=${MCP_TOOL_TIMEOUT_SEC}`);
    }
    // A TOML literal string (single quotes; the text has none): PowerShell 5.1 passes it whole, cmd within its double quotes.
    if (system) parts.push('-c', opts.shell === 'cmd' ? `"developer_instructions='${system}'"` : shellQuote(`developer_instructions='${system}'`, opts.shell));
  } else {
    return null;
  }
  if (args) parts.push(args);
  if (opts.model) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(opts.model)) throw new Error('Invalid model name.');
    parts.push('--model', shellQuote(opts.model, opts.shell));
  }
  if (!claudePrompt && profile.cli !== 'claude' && prompt?.text.trim()) parts.push(promptArg(prompt, opts.shell));
  return parts.join(' ');
}

/**
 * Line typed into the cell's shell to start the agent: a clear (1.1.5: the launch line never stays on screen, the cell's start
 * card covers it until the CLI is up, see startScreen.ts), the command, then a tail that runs when the CLI returned (also after
 * a crash or kill) and switches off the mouse / focus / paste modes a dead CLI leaves on (see termReset.ts). Null for shell profiles.
 */
export function buildLaunchCommand(profile: Profile, opts: LaunchOptions): string | null {
  const command = buildCliCommand(profile, opts);
  return command === null ? null : startClear(opts.shell) + withResetTail(command, opts.shell, opts.exitUrl);
}
