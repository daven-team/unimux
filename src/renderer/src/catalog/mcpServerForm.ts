/** What the form of an MCP server edits, what is wrong with it, and how it becomes a definition for the settings. */
import { translate, type MessageKey, type MessageParams } from '../../../shared/i18n';
import {
  isAgentEnv, isMcpEnvName, isReservedMcpEnv, MAX_SERVERS, MCP_HEADER, MCP_NAME, MCP_URL, normalizeMcpServers, RESERVED_MCP_NAME, type McpServerDef,
} from '../../../shared/mcpServers';

/** A server someone proposes (an agent through MCP): names of what is secret, never values. */
export interface McpServerDraft {
  name: string;
  transport: 'stdio' | 'http';
  command?: string;
  args?: string[];
  url?: string;
  /** Secret variables the user types the values of. */
  askEnv?: string[];
  /** Request headers the user types the values of. */
  askHeaders?: string[];
}

export interface Variable { name: string; value: string }

export interface McpServerForm {
  id: string;
  name: string;
  transport: 'stdio' | 'http';
  command: string;
  /** One argument per line. */
  args: string;
  /** The arguments `args` was filled from: lines cannot show every one (a line break inside, an empty text). */
  savedArgs: readonly string[];
  url: string;
  env: Variable[];
  /** A `value` is what was typed now; a saved secret is never read back. */
  secretEnv: Variable[];
  headers: { header: string; env: string }[];
  scope: Record<ScopeKey, string[]>;
}

export const SCOPE_KEYS = ['projects', 'agents', 'profiles'] as const;
export type ScopeKey = (typeof SCOPE_KEYS)[number];

export interface FormProblem {
  field: 'name' | 'command' | 'url' | 'env' | 'secretEnv' | 'headers' | 'form';
  /** The row of `env`, `secretEnv` or `headers`. */
  row?: number;
  key: MessageKey;
  params?: MessageParams;
}

/** Names of variables compare without case, as Windows and the vault do. */
export const sameVariable = (a: string, b: string): boolean => a.toUpperCase() === b.toUpperCase();

/** `<SERVER>_<HEADER>`: the variable of a header's value, named as the import names it. */
function headerVariable(server: string, header: string): string {
  const name = `${server}_${header}`.toUpperCase().replace(/[^A-Z0-9]/g, '_');
  // A server called `openai` or `mc`: the agent reads such variables itself.
  const isTaken = isAgentEnv(name) || isReservedMcpEnv(name);
  return (isTaken ? `MCP_${name}` : /^\d/.test(name) ? `_${name}` : name).slice(0, 128);
}

/** The form of a server; without one a new form, empty or filled from a draft. */
export function formFromDef(def: McpServerDef | null, draft?: McpServerDraft): McpServerForm {
  const headers = def ? def.headersFromEnv ?? [] : (draft?.askHeaders ?? []).map((header) => ({ header, env: headerVariable(draft!.name, header) }));
  const secrets = def ? def.secretEnv ?? [] : [...new Set([...(draft?.askEnv ?? []), ...headers.map((h) => h.env)])];
  const from = def ?? draft;
  return {
    id: def?.id ?? crypto.randomUUID(),
    name: from?.name ?? '',
    transport: from?.transport ?? 'stdio',
    command: from?.command ?? '',
    args: (from?.args ?? []).join('\n'),
    savedArgs: from?.args ?? [],
    url: from?.url ?? '',
    env: (def?.env ?? []).map(({ name, value }) => ({ name, value })),
    secretEnv: secrets.map((name) => ({ name, value: '' })),
    headers: headers.map(({ header, env }) => ({ header, env })),
    scope: { projects: def?.scope.projects ?? [], agents: def?.scope.agents ?? [], profiles: def?.scope.profiles ?? [] },
  };
}

function argsOf(form: McpServerForm): string[] {
  if (form.args === form.savedArgs.join('\n')) return [...form.savedArgs];
  return form.args.split('\n').map((arg) => arg.trim()).filter(Boolean);
}

/** The definition, turned on and without a value of any secret. */
export function defFromForm(form: McpServerForm): McpServerDef {
  const args = argsOf(form);
  const env = form.env.filter((v) => v.name).map(({ name, value }) => ({ name, value }));
  const secretEnv = form.secretEnv.map((v) => v.name).filter(Boolean);
  const headersFromEnv = form.transport === 'http' ? form.headers.filter((h) => h.header).map(({ header, env: name }) => ({ header, env: name })) : [];
  const scope: McpServerDef['scope'] = {};
  for (const key of SCOPE_KEYS) if (form.scope[key].length) scope[key] = form.scope[key];
  return {
    id: form.id,
    name: form.name.trim(),
    transport: form.transport,
    ...(form.transport === 'stdio' ? { command: form.command.trim(), ...(args.length ? { args } : {}) } : { url: form.url.trim() }),
    ...(env.length ? { env } : {}),
    ...(secretEnv.length ? { secretEnv } : {}),
    ...(headersFromEnv.length ? { headersFromEnv } : {}),
    enabled: true,
    scope,
  };
}

/** The secrets with a typed value; the others keep what the vault has. */
export function secretsToWrite(form: McpServerForm): Variable[] {
  return form.secretEnv.filter((v) => v.name && v.value).map(({ name, value }) => ({ name, value }));
}

function nameProblem(name: string, others: readonly McpServerDef[]): MessageKey | null {
  if (!name) return 'Podaj nazwę';
  if (name.toLowerCase() === RESERVED_MCP_NAME) return 'Nazwa unimux jest zarezerwowana';
  if (!MCP_NAME.test(name)) return 'Użyj liter bez polskich znaków, cyfr, - i _ (najwyżej 64 znaki)';
  return others.some((d) => d.name.toLowerCase() === name.toLowerCase()) ? 'Serwer o tej nazwie już istnieje' : null;
}

function variableProblem(name: string, taken: readonly string[]): MessageKey | null {
  if (isReservedMcpEnv(name)) return 'Tej zmiennej nie można ustawić';
  if (!isMcpEnvName(name)) return 'Nieprawidłowa nazwa zmiennej';
  return taken.some((t) => sameVariable(t, name)) ? 'Ta zmienna już jest na liście' : null;
}

/** What keeps the form from being saved; `others` are the servers besides this one. A row nobody filled in is no problem. */
export function findProblems(form: McpServerForm, others: readonly McpServerDef[]): FormProblem[] {
  const problems: FormProblem[] = [];
  const name = nameProblem(form.name.trim(), others);
  if (name) problems.push({ field: 'name', key: name });
  if (form.transport === 'stdio' && !form.command.trim()) problems.push({ field: 'command', key: 'Podaj polecenie' });
  if (form.transport === 'http' && !MCP_URL.test(form.url.trim())) problems.push({ field: 'url', key: 'Podaj adres http lub https' });

  const taken: string[] = [];
  for (const field of ['env', 'secretEnv'] as const) {
    form[field].forEach((variable, row) => {
      if (!variable.name && !variable.value) return;
      const key = variableProblem(variable.name, taken);
      const isAgents = !key && field === 'secretEnv' && isAgentEnv(variable.name);
      if (key) problems.push({ field, row, key });
      if (isAgents) {
        const secret = `MCP_${variable.name}`.slice(0, 128);
        problems.push({ field, row, key: 'Zmiennej {name} używa sam agent. Nazwij sekret np. {secret}, a zmiennej środowiskowej {name} daj wartość {reference}.', params: { name: variable.name, secret, reference: `\${${secret}}` } });
      }
      taken.push(variable.name);
      const owner = field === 'secretEnv' && others.find((d) => d.secretEnv?.some((s) => sameVariable(s, variable.name)));
      if (!key && !isAgents && owner) problems.push({ field, row, key: 'Zmienną sekretną {name} ma już serwer {server}', params: { name: variable.name, server: owner.name } });
    });
  }
  if (form.transport === 'http') {
    form.headers.forEach(({ header, env }, row) => {
      if (!header && !env) return;
      if (!MCP_HEADER.test(header)) problems.push({ field: 'headers', row, key: 'Nieprawidłowa nazwa nagłówka' });
      else if (!env || !taken.includes(env)) problems.push({ field: 'headers', row, key: 'Wybierz zmienną dla nagłówka' });
    });
  }
  if (others.length >= MAX_SERVERS) problems.push({ field: 'form', key: 'Można mieć najwyżej {max} serwerów MCP', params: { max: MAX_SERVERS } });
  if (problems.length === 0) {
    // The settings drop what is over their limits, so nothing may be lost there without a word.
    const def = defFromForm(form);
    if (JSON.stringify(normalizeMcpServers([def])?.[0]) !== JSON.stringify(def)) problems.push({ field: 'form', key: 'Serwer ma za dużo pozycji albo zbyt długie wartości' });
  }
  return problems;
}

type Translate = (key: MessageKey, params?: MessageParams) => string;

/** The texts of `findProblems`, in Polish unless `tr` says otherwise. */
export function formProblems(form: McpServerForm, others: readonly McpServerDef[], tr: Translate = (key, params) => translate('pl', key, params)): string[] {
  return findProblems(form, others).map((p) => tr(p.key, p.params));
}
