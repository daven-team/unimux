/** The user's own MCP servers: the list, the import from other apps and the form with a test. The rail page and Settings show it. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { MAX_SERVERS, type McpServerDef, type McpServerImport, type McpServerTestResult } from '../../../shared/mcpServers';
import type { MessageKey } from '../../../shared/i18n';
import { MAX_ENV_VALUE, providerEnabled } from '../../../shared/providers';
import { PROVIDER_REGISTRY } from '../../../shared/providers.gen';
import { BUILTIN } from '../agent/agentDirectory';
import { SettingsRowSection } from '../components/SettingRow';
import { useFeature } from '../features';
import { useI18n } from '../i18n';
import { useUnsavedEdits } from '../shell/unsavedEdits';
import { getS, useStore } from '../store';
import {
  Badge, Button, Callout, Card, Checkbox, Dialog, EmptyState, Field, Icon, IconButton, Input, Item, openMenuAt, PanelList, SegmentedControl, Select, Switch,
  Textarea, toast, useConfirm,
} from '../ui';
import { PageFrame } from '../ui/PageFrame';
import {
  defFromForm, findProblems, formFromDef, formProblems, sameVariable, SCOPE_KEYS, secretsToWrite,
  type FormProblem, type McpServerForm, type ScopeKey, type Variable,
} from './mcpServerForm';
import { editServers, setServerEnabled } from './mcpServerActions';
import { useAgentNames } from './useAgentNames';
import { clearMcpServerDraft, useMcpServerDraft } from './views';
import './McpServersPage.css';

const NO_SERVERS: readonly McpServerDef[] = [];
const useServers = (): readonly McpServerDef[] => useStore((st) => st.s.settings.mcpServers) ?? NO_SERVERS;

/** Saves or removes (`null`) a secret. Never throws: an error could quote its arguments. */
async function storeSecret(serverId: string, name: string, value: string | null): Promise<boolean> {
  try {
    return (await window.mc.mcpServers.setSecret(serverId, name, value)).ok;
  } catch {
    return false;
  }
}

const ARRIVAL_CHECKS = 20;
const ARRIVAL_PAUSE_MS = 50;

/** The app takes a secret only for a server it knows: waits until the edit that adds it has arrived. */
async function serverArrived(id: string): Promise<void> {
  for (let i = 0; i < ARRIVAL_CHECKS; i++) {
    const state = await window.mc.loadState().catch(() => null);
    if (state?.settings.mcpServers?.some((d) => d.id === id)) return;
    await new Promise((resolve) => setTimeout(resolve, ARRIVAL_PAUSE_MS));
  }
}

// ---- scopes ----------------------------------------------------------------------------------------------------------

const SCOPE_LABELS: Record<ScopeKey, MessageKey> = { projects: 'Projekty', agents: 'Agenci', profiles: 'Profile agentów' };

/** The names of what a scope lists; a thing that is gone still has one, so it can be told and taken off. */
function useScopeNames(agents: readonly string[]): (key: ScopeKey, id: string) => string {
  const { tr } = useI18n();
  const projects = useStore((st) => st.s.projects);
  const profiles = useStore((st) => st.s.profiles);
  const nameOf = useAgentNames(agents);
  return (key, id) => {
    if (key === 'projects') return projects.find((p) => p.id === id)?.name ?? tr('Usunięty projekt');
    if (key === 'profiles') return profiles.find((p) => p.id === id)?.name ?? tr('Usunięty profil');
    return nameOf(id);
  };
}

/** The agents with a file: the user's and those of the active project. Read here, as Agent mode may not have been opened yet. */
function useOwnAgents(isOn: boolean): readonly string[] {
  const projectId = useStore((st) => st.s.activeProjectId);
  const [agents, setAgents] = useState<readonly string[]>([]);
  useEffect(() => {
    if (!isOn) return;
    /** An older answer that comes late is dropped. */
    let lastRead = 0;
    const refresh = () => {
      const read = ++lastRead;
      window.mc.catalog.list(projectId ?? undefined).then((entries) => {
        if (read === lastRead) setAgents(entries.filter((entry) => entry.scope !== 'builtin').map((entry) => entry.agentRef));
      }, () => undefined);
    };
    refresh();
    const off = window.mc.on('catalog:changed', refresh);
    return () => {
      lastRead++;
      off();
    };
  }, [isOn, projectId]);
  return agents;
}

/** What each scope offers. Agents exist only in Agent mode, a profile counts only in the terminal cells of Claude Code and Codex. */
function useScopeOptions(): Record<ScopeKey, string[]> {
  const projects = useStore((st) => st.s.projects);
  const profiles = useStore((st) => st.s.profiles);
  const providers = useStore((st) => st.s.settings.providers);
  const hasAgents = useFeature('agentMode');
  const own = useOwnAgents(hasAgents);
  return useMemo(() => {
    const builtin = PROVIDER_REGISTRY.filter((p) => p.agentTransport && providerEnabled(p.id, providers?.[p.id], true)).map((p) => BUILTIN + p.id);
    return {
      projects: projects.map((p) => p.id),
      agents: hasAgents ? [...builtin, ...own] : [],
      profiles: profiles.filter((p) => p.cli === 'claude' || p.cli === 'codex').map((p) => p.id),
    };
  }, [projects, profiles, providers, hasAgents, own]);
}

function ScopePicker({ scope, onChange }: { scope: McpServerForm['scope']; onChange: (scope: McpServerForm['scope']) => void }) {
  const { tr } = useI18n();
  const options = useScopeOptions();
  const nameOf = useScopeNames([...options.agents, ...scope.agents]);
  return (
    <section className="catalog-mcp-part">
      <h3 className="catalog-mcp-label">{tr('Gdzie działa')}</h3>
      <p className="catalog-mcp-note">{tr('Bez zaznaczenia serwer działa wszędzie. Gdy zaznaczysz coś w kilku grupach, wszystkie muszą pasować.')}</p>
      <p className="catalog-mcp-note">{tr('W komórkach terminala te serwery dostają tylko Claude Code i Codex. Zaznaczony profil ogranicza serwer do komórek terminala: czaty go nie dostaną.')}</p>
      <div className="catalog-mcp-scopes">
        {SCOPE_KEYS.map((key) => {
          const ids = [...new Set([...options[key], ...scope[key]])];
          if (ids.length === 0) return null;
          const toggle = (id: string, on: boolean) => onChange({ ...scope, [key]: on ? [...scope[key], id] : scope[key].filter((s) => s !== id) });
          return (
            <fieldset key={key} className="catalog-mcp-scope">
              <legend>{tr(SCOPE_LABELS[key])}</legend>
              <div className="catalog-mcp-scope-list">
                {ids.map((id) => <Checkbox key={id} checked={scope[key].includes(id)} label={nameOf(key, id)} onChange={(on) => toggle(id, on)} testId={`mcp-scope-${key}-${id}`} />)}
              </div>
            </fieldset>
          );
        })}
      </div>
    </section>
  );
}

// ---- the form --------------------------------------------------------------------------------------------------------

/** The problems of the rows of one list, under each row. */
function RowError({ problems, field, row }: { problems: readonly FormProblem[]; field: FormProblem['field']; row: number }) {
  const { tr } = useI18n();
  const problem = problems.find((p) => p.field === field && p.row === row);
  return problem ? <div role="alert" className="catalog-mcp-row-error">{tr(problem.key, problem.params)}</div> : null;
}

const replaced = <T,>(rows: readonly T[], index: number, part: Partial<T>): T[] => rows.map((row, i) => (i === index ? { ...row, ...part } : row));

/** How a text names a secret. */
const SECRET_REFERENCE = '${API_KEY}';

/** Variables with their values; of a secret one only that it is saved (`saved`), and a new value can be typed. */
function VariableRows({ field, rows, saved = [], problems, onChange }: {
  field: 'env' | 'secretEnv';
  rows: Variable[];
  saved?: readonly string[];
  problems: readonly FormProblem[];
  onChange: (rows: Variable[]) => void;
}) {
  const { tr } = useI18n();
  const secret = field === 'secretEnv';
  return (
    <section className="catalog-mcp-part">
      <h3 className="catalog-mcp-label">{tr(secret ? 'Sekrety' : 'Zmienne środowiskowe')}</h3>
      <p className="catalog-mcp-note">{tr(secret ? 'Hasła, klucze i tokeny. Wartości są w zaszyfrowanym sejfie i nie pokazują się tu ponownie.' : 'Zwykłe wartości, zapisane w ustawieniach. Hasła i klucze dodaj jako sekrety.')}{!secret && ` ${tr('W wartości, argumentach i adresie możesz wstawić sekret jako {reference}.', { reference: SECRET_REFERENCE })}`}</p>
      {rows.map((row, i) => {
        const isSaved = saved.some((name) => sameVariable(name, row.name));
        return (
          <div key={i}>
            <div className="catalog-mcp-row">
              <Input
                className="catalog-mcp-mono"
                value={row.name}
                placeholder={tr('Nazwa zmiennej')}
                aria-label={tr('Nazwa zmiennej')}
                invalid={problems.some((p) => p.field === field && p.row === i)}
                // The value of a saved secret cannot follow it to another name.
                readOnly={isSaved}
                maxLength={128}
                testId={secret ? 'mcp-secret-name' : 'mcp-env-name'}
                onChange={(name) => onChange(replaced(rows, i, { name: name.trim() }))}
              />
              <Input
                className="catalog-mcp-mono"
                type={secret ? 'password' : 'text'}
                value={row.value}
                placeholder={isSaved ? tr('ustawiono') : undefined}
                aria-label={tr('Wartość zmiennej {name}', { name: row.name })}
                autoComplete="off"
                maxLength={MAX_ENV_VALUE}
                testId={secret ? 'mcp-secret-value' : 'mcp-env-value'}
                onChange={(value) => onChange(replaced(rows, i, { value }))}
              />
              <IconButton
                icon="trash"
                size="sm"
                label={tr('Usuń zmienną {name}', { name: row.name })}
                testId={secret ? 'mcp-secret-remove' : 'mcp-env-remove'}
                onClick={() => onChange(rows.filter((_, at) => at !== i))}
              />
            </div>
            <RowError problems={problems} field={field} row={i} />
          </div>
        );
      })}
      <div><Button icon="plus" size="sm" testId={secret ? 'mcp-secret-add' : 'mcp-env-add'} onClick={() => onChange([...rows, { name: '', value: '' }])}>{tr(secret ? 'Dodaj sekret' : 'Dodaj zmienną')}</Button></div>
    </section>
  );
}

function HeaderRows({ form, problems, onChange }: { form: McpServerForm; problems: readonly FormProblem[]; onChange: (headers: McpServerForm['headers']) => void }) {
  const { tr } = useI18n();
  const rows = form.headers;
  const variables = [...new Set([...form.secretEnv, ...form.env].map((v) => v.name).filter(Boolean))];
  return (
    <section className="catalog-mcp-part">
      <h3 className="catalog-mcp-label">{tr('Nagłówki')}</h3>
      <p className="catalog-mcp-note">{tr('Wartością nagłówka jest cała wartość zmiennej, np. Bearer i token.')}</p>
      {rows.map((row, i) => (
        <div key={i}>
          <div className="catalog-mcp-row">
            <Input
              className="catalog-mcp-mono"
              value={row.header}
              placeholder="Authorization"
              aria-label={tr('Nazwa nagłówka')}
              invalid={problems.some((p) => p.field === 'headers' && p.row === i)}
              maxLength={64}
              testId="mcp-header-name"
              onChange={(header) => onChange(replaced(rows, i, { header: header.trim() }))}
            />
            <Select value={variables.includes(row.env) ? row.env : ''} aria-label={tr('Zmienna nagłówka {name}', { name: row.header })} testId="mcp-header-env" onChange={(e) => onChange(replaced(rows, i, { env: e.target.value }))}>
              <option value="">{tr('Wybierz zmienną')}</option>
              {variables.map((name) => <option key={name} value={name}>{name}</option>)}
            </Select>
            <IconButton icon="trash" size="sm" label={tr('Usuń nagłówek {name}', { name: row.header })} testId="mcp-header-remove" onClick={() => onChange(rows.filter((_, at) => at !== i))} />
          </div>
          <RowError problems={problems} field="headers" row={i} />
        </div>
      ))}
      <div><Button icon="plus" size="sm" testId="mcp-header-add" onClick={() => onChange([...rows, { header: '', env: '' }])}>{tr('Dodaj nagłówek')}</Button></div>
    </section>
  );
}

function TestResult({ result }: { result: McpServerTestResult }) {
  const { tr, errorText } = useI18n();
  if (result.ok) {
    return (
      <Callout tone="ok" title={tr('Serwer działa. Narzędzia: {count}', { count: result.tools.length })} testId="mcp-server-test-result">
        {result.tools.length > 0 ? <span className="catalog-mcp-mono">{result.tools.join(', ')}</span> : null}
      </Callout>
    );
  }
  return (
    <Callout tone="danger" title={errorText(result.error)} testId="mcp-server-test-result">
      {result.stderrTail ? <pre className="catalog-mcp-output" tabIndex={0} aria-label={tr('Co wypisał serwer')}>{result.stderrTail}</pre> : null}
    </Callout>
  );
}

/** The dialog of one server: a new one, or one of the settings. */
function ServerForm({ start, onClose }: { start: McpServerForm; onClose: () => void }) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const servers = useServers();
  const others = servers.filter((d) => d.id !== start.id);
  const isNew = others.length === servers.length;
  const [form, setForm] = useState(start);
  /** The names of the secrets the vault has. */
  const [saved, setSaved] = useState<string[]>([]);
  const [isUnread, setUnread] = useState(false);
  /** Problems show once the form was sent. */
  const [isTried, setTried] = useState(false);
  const [isBusy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string[]>([]);
  const [test, setTest] = useState<McpServerTestResult | 'running' | null>(null);
  /** The number of the last test: the result of an older form is dropped. */
  const lastTest = useRef(0);
  const fields = useRef<HTMLFormElement>(null);
  /** Counts the tries to send a form with problems. */
  const [refusals, setRefusals] = useState(0);
  const problems = isTried ? findProblems(form, others) : [];
  const errorOf = (field: FormProblem['field']) => {
    const problem = problems.find((p) => p.field === field);
    return problem ? tr(problem.key, problem.params) : null;
  };

  useEffect(() => {
    if (isNew) return;
    let isOpen = true;
    window.mc.mcpServers.secretNames(start.id).then((names) => { if (isOpen) setSaved(names); }, () => { if (isOpen) setUnread(true); });
    return () => { isOpen = false; };
    // Only what the vault had when the form opened; the form itself knows the rest.
  }, []);

  // The buttons are always on screen, what they answer may be above or below it.
  useEffect(() => {
    if (refusals > 0 || failed.length > 0 || (test !== null && test !== 'running')) {
      fields.current?.querySelector('[role="alert"], [role="note"], [aria-invalid="true"]')?.scrollIntoView({ block: 'nearest' });
    }
  }, [refusals, failed, test]);

  const change = (part: Partial<McpServerForm>) => {
    setForm((now) => ({ ...now, ...part }));
    lastTest.current++;
    setTest(null);
  };

  const isUsable = () => {
    const isFine = findProblems(form, others).length === 0;
    setTried(true);
    if (!isFine) setRefusals((n) => n + 1);
    return isFine;
  };

  async function runTest(): Promise<void> {
    if (!isUsable()) return;
    const run = ++lastTest.current;
    setTest('running');
    const result = await window.mc.mcpServers.test(defFromForm(form), secretsToWrite(form))
      .catch((): McpServerTestResult => ({ ok: false, error: 'Nie udało się przetestować serwera.' satisfies MessageKey }));
    if (run === lastTest.current) setTest(result);
  }

  async function save(): Promise<void> {
    if (isBusy || !isUsable()) return;
    setBusy(true);
    const def = defFromForm(form);
    editServers((list) => (list.some((d) => d.id === def.id) ? list.map((d) => (d.id === def.id ? { ...def, enabled: d.enabled } : d)) : [...list, def]));

    const typed = secretsToWrite(form);
    const dropped = [...new Set([...saved, ...start.secretEnv.map((v) => v.name)])].filter((name) => name && !form.secretEnv.some((v) => sameVariable(v.name, name)));
    if (typed.length > 0) await serverArrived(def.id);
    const missed: string[] = [];
    for (const { name, value } of [...dropped.map((name) => ({ name, value: null })), ...typed]) {
      if (!(await storeSecret(def.id, name, value))) missed.push(name);
    }
    if (missed.length === 0) { onClose(); return; }
    const isWritten = (name: string) => typed.some((v) => v.name === name) && !missed.includes(name);
    setSaved((names) => [...names.filter((name) => !dropped.includes(name) || missed.includes(name)), ...typed.map((v) => v.name).filter(isWritten)]);
    setForm((now) => ({ ...now, secretEnv: now.secretEnv.map((v) => (isWritten(v.name) ? { ...v, value: '' } : v)) }));
    setFailed(missed);
    setBusy(false);
  }

  async function remove(): Promise<void> {
    // The saved name: a failed secret write keeps the form open after the save.
    const name = servers.find((d) => d.id === start.id)?.name ?? start.name;
    const isSure = await confirm({
      title: tr('Usunąć serwer {name}?', { name }),
      message: tr('Jego sekrety też zostaną usunięte. Działające sesje mają go do ponownego uruchomienia.'),
      confirmLabel: tr('Usuń'),
      tone: 'danger',
    });
    if (!isSure) return;
    setBusy(true);
    const names = await window.mc.mcpServers.secretNames(start.id).catch(() => saved);
    editServers((list) => list.filter((d) => d.id !== start.id));
    // The app itself drops what stays behind at its next start.
    for (const name of names) await storeSecret(start.id, name, null);
    onClose();
  }

  const isChanged = JSON.stringify(form) !== JSON.stringify(start);
  useUnsavedEdits(isChanged);
  async function close(): Promise<void> {
    if (!isChanged || await confirm({
      title: tr('Odrzucić niezapisane zmiany?'),
      message: tr('Zmiany w tym serwerze nie zostały zapisane.'),
      confirmLabel: tr('Odrzuć zmiany'),
      tone: 'danger',
    })) onClose();
  }

  return (
    <Dialog
      open
      size="lg"
      onClose={() => void close()}
      dismissable={!isBusy}
      title={tr(isNew ? 'Nowy serwer' : 'Edytuj serwer')}
      testId="dialog-mcp-server"
      footer={(
        <>
          {!isNew && <Button className="catalog-mcp-remove" variant="danger" disabled={isBusy} testId="mcp-server-remove" onClick={() => void remove()}>{tr('Usuń')}</Button>}
          <Button loading={test === 'running'} disabled={isBusy} testId="mcp-server-test" onClick={() => void runTest()}>{tr('Testuj')}</Button>
          <Button disabled={isBusy} testId="mcp-server-cancel" onClick={() => void close()}>{tr('Anuluj')}</Button>
          <Button variant="primary" type="submit" form="mcp-server-form" loading={isBusy} testId="mcp-server-save">{tr('Zapisz')}</Button>
        </>
      )}
    >
      <form ref={fields} id="mcp-server-form" className="catalog-mcp-form" noValidate onSubmit={(e) => { e.preventDefault(); void save(); }}>
        {failed.length > 0 && <Callout tone="danger" testId="mcp-server-secrets-failed">{tr('Serwer jest zapisany, ale nie udało się zmienić sekretów: {names}. Spróbuj ponownie.', { names: failed.join(', ') })}</Callout>}
        {errorOf('form') && <Callout tone="danger">{errorOf('form')}</Callout>}
        {test !== null && test !== 'running' && <TestResult result={test} />}
        <Field label={tr('Nazwa')} hint={tr('Agenci widzą ją w nazwach narzędzi.')} error={errorOf('name')}>
          <Input value={form.name} maxLength={64} testId="mcp-server-name" onChange={(name) => change({ name })} />
        </Field>
        <SegmentedControl
          ariaLabel={tr('Sposób połączenia')}
          value={form.transport}
          options={[{ value: 'stdio', label: tr('Polecenie (stdio)'), testId: 'mcp-transport-stdio' }, { value: 'http', label: tr('Adres (HTTP)'), testId: 'mcp-transport-http' }]}
          onChange={(transport) => change({ transport })}
        />
        <p className="catalog-mcp-note" data-testid="mcp-transport-hint">
          {tr(form.transport === 'stdio' ? 'stdio: serwer to program na tym komputerze, agent sam go uruchamia.' : 'HTTP: serwer już gdzieś działa, agent łączy się z jego adresem.')}
        </p>
        {form.transport === 'stdio' ? (
          <>
            <Field label={tr('Polecenie')} hint={tr('Nazwa programu, który uruchamiasz też w terminalu (jest w PATH), albo pełna ścieżka do niego.')} error={errorOf('command')}>
              <Input className="catalog-mcp-mono" value={form.command} maxLength={4096} testId="mcp-server-command" onChange={(command) => change({ command })} />
            </Field>
            <Field label={tr('Argumenty')} hint={tr('Po jednym w wierszu.')}>
              <Textarea className="catalog-mcp-mono" value={form.args} rows={2} autoGrow spellCheck={false} testId="mcp-server-args" onChange={(args) => change({ args })} />
            </Field>
          </>
        ) : (
          <Field label={tr('Adres')} error={errorOf('url')}>
            <Input className="catalog-mcp-mono" type="url" value={form.url} maxLength={2048} placeholder="https://" testId="mcp-server-url" onChange={(url) => change({ url })} />
          </Field>
        )}
        <VariableRows field="secretEnv" rows={form.secretEnv} saved={saved} problems={problems} onChange={(secretEnv) => change({ secretEnv })} />
        {isUnread && <Callout tone="danger">{tr('Nie udało się odczytać listy sekretów.')}</Callout>}
        <VariableRows field="env" rows={form.env} problems={problems} onChange={(env) => change({ env })} />
        {form.transport === 'http' && <HeaderRows form={form} problems={problems} onChange={(headers) => change({ headers })} />}
        <ScopePicker scope={form.scope} onChange={(scope) => change({ scope })} />
      </form>
    </Dialog>
  );
}

// ---- the import ------------------------------------------------------------------------------------------------------

type ImportSource = 'claudeUser' | 'project' | 'codex';

/** The servers found in another app, to pick from. */
function ImportDialog({ found, onClose }: { found: McpServerImport[]; onClose: () => void }) {
  const { tr } = useI18n();
  const servers = useServers();
  const [picked, setPicked] = useState<readonly string[]>(() => found.filter((d) => !d.skipped).map((d) => d.id));
  const isOver = servers.length + picked.length > MAX_SERVERS;
  const add = () => {
    editServers((list) => [...list, ...found.filter((d) => picked.includes(d.id))]);
    onClose();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={tr('Importuj narzędzia')}
      testId="dialog-mcp-import"
      footer={found.length === 0 ? <Button onClick={onClose}>{tr('Zamknij')}</Button> : (
        <>
          <Button onClick={onClose}>{tr('Anuluj')}</Button>
          <Button variant="primary" disabled={picked.length === 0 || isOver} testId="mcp-import-add" onClick={add}>{tr('Dodaj wybrane ({count})', { count: picked.length })}</Button>
        </>
      )}
    >
      {found.length === 0 ? <EmptyState icon="server" title={tr('Nie znaleziono narzędzi')} /> : (
        <div className="catalog-mcp-form">
          <p className="catalog-mcp-note">{tr('Dodane serwery są wyłączone. Z wartości zmiennych i nagłówków kopiowane są tylko te, które odwołują się do innej zmiennej. Pozostałe oraz rozpoznane sekrety w argumentach i adresach wpiszesz w ustawieniach serwera.')}</p>
          {isOver && <Callout tone="warning">{tr('Można mieć najwyżej {max} serwerów', { max: MAX_SERVERS })}</Callout>}
          {found.map((def, at) => (
            <div key={def.id} className="catalog-mcp-found">
              <Checkbox
                checked={picked.includes(def.id)}
                disabled={def.skipped}
                label={def.name}
                testId={`mcp-import-pick-${def.id}`}
                onChange={(on) => setPicked((ids) => (on ? [...ids, def.id] : ids.filter((id) => id !== def.id)))}
              />
              <div className="catalog-mcp-found-text">
                {!def.skipped && <code>{def.transport === 'http' ? def.url : [def.command, ...(def.args ?? [])].join(' ')}</code>}
                {def.secretEnv?.length ? <span>{tr('Do uzupełnienia: {names}', { names: def.secretEnv.join(', ') })}</span> : null}
                {def.notes?.map((note) => <span key={note.key}>{tr(note.key as MessageKey, note.params)}</span>)}
                {!def.skipped && formProblems(formFromDef(def), [...servers, ...found.slice(0, at).filter((d) => picked.includes(d.id))].slice(0, MAX_SERVERS - 1), tr).map((text) => <span key={text} className="catalog-mcp-row-error">{text}</span>)}
              </div>
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}

// ---- the list --------------------------------------------------------------------------------------------------------

function ServerRow({ def, density, nameOf, onOpen }: { def: McpServerDef; density: 'two' | 'setting'; nameOf: ReturnType<typeof useScopeNames>; onOpen: () => void }) {
  const { tr } = useI18n();
  const parts = SCOPE_KEYS.flatMap((key) => {
    const ids = def.scope[key] ?? [];
    return ids.length > 0 ? [`${tr(SCOPE_LABELS[key])}: ${ids.map((id) => nameOf(key, id)).join(', ')}`] : [];
  });
  return (
    <Item
      density={density}
      keepsActions
      testId={`mcp-server-row-${def.id}`}
      media={<Icon name="server" />}
      title={def.name}
      description={parts.join(' \u00b7 ') || tr('Wszędzie')}
      meta={<Badge>{def.transport === 'http' ? 'HTTP' : 'stdio'}</Badge>}
      actions={(
        <>
          <Switch
            checked={def.enabled}
            label={tr('Włącz {name}', { name: def.name })}
            testId={`mcp-server-enable-${def.id}`}
            onChange={(enabled) => setServerEnabled(def.id, enabled)}
          />
          <IconButton icon="chevron-right" label={tr('Edytuj {name}', { name: def.name })} testId={`mcp-server-open-${def.id}`} onClick={onOpen} />
        </>
      )}
      onClick={onOpen}
    />
  );
}

/** The servers with their buttons: a part of Settings, or with `isPage` the page of the rail. Settings may stay mounted behind the page, so only the page takes drafts. */
export function McpServers({ isPage = false }: { isPage?: boolean }): ReactNode {
  const { tr } = useI18n();
  const servers = useServers();
  const nameOf = useScopeNames(servers.flatMap((def) => def.scope.agents ?? []));
  const [form, setForm] = useState<McpServerForm | null>(null);
  const [found, setFound] = useState<McpServerImport[] | null>(null);
  const [isReading, setReading] = useState(false);
  const draft = useMcpServerDraft();

  // A draft waits until the form that is open is closed: what was typed there is not lost.
  useEffect(() => {
    if (!isPage || !draft || form) return;
    setForm(formFromDef(null, draft));
    clearMcpServerDraft();
  }, [isPage, draft, form]);

  async function read(source: ImportSource, projectId?: string): Promise<void> {
    setReading(true);
    try {
      setFound(await window.mc.mcpServers.importPreview(source, projectId));
    } catch {
      toast({ tone: 'danger', text: tr('Nie udało się odczytać narzędzi.') });
    } finally {
      setReading(false);
    }
  }

  const openImport = (button: HTMLElement) => {
    const { projects } = getS();
    openMenuAt(button, [
      { id: 'claudeUser', label: tr('Z Claude Code'), testId: 'mcp-import-claudeUser', onSelect: () => void read('claudeUser') },
      {
        id: 'project',
        label: tr('Z projektu'),
        testId: 'mcp-import-project',
        disabled: projects.length === 0,
        submenu: projects.map((p) => ({ id: p.id, label: p.name, testId: `mcp-import-project-${p.id}`, onSelect: () => void read('project', p.id) })),
      },
      { id: 'codex', label: tr('Z Codex'), testId: 'mcp-import-codex', onSelect: () => void read('codex') },
    ]);
  };

  const importButton = <Button icon="import" loading={isReading} aria-haspopup="menu" testId="mcp-server-import" onClick={(e) => openImport(e.currentTarget)}>{tr('Importuj')}</Button>;
  const add = { label: tr('Dodaj serwer'), icon: 'plus' as const, testId: 'mcp-server-add', onClick: () => setForm(formFromDef(null)) };
  const rows = (
    <PanelList ariaLabel={tr('Własne narzędzia')} onPage={isPage}>
      {servers.map((def) => <ServerRow key={def.id} def={def} density={isPage ? 'two' : 'setting'} nameOf={nameOf} onOpen={() => setForm(formFromDef(def))} />)}
    </PanelList>
  );
  const content = (
    <div className="catalog-mcp">
      <SettingsRowSection rowId="import" className="catalog-mcp-head">
        <p className="catalog-mcp-note">
          {tr('Serwery MCP dodają agentom narzędzia. Zmiany działają od następnego uruchomienia agenta.')} {tr('Agent może odczytać zmienne środowiskowe swojego procesu, także sekrety tych serwerów.')}
        </p>
        {!isPage && <div className="catalog-mcp-actions">{importButton}<Button icon="plus" testId={add.testId} onClick={add.onClick}>{add.label}</Button></div>}
      </SettingsRowSection>
      <SettingsRowSection rowId="list">
        {servers.length === 0
          ? <EmptyState icon="server" title={tr('Nie masz jeszcze własnych narzędzi')} testId="mcp-servers-empty" />
          : isPage ? rows : <Card padding="rows">{rows}</Card>}
      </SettingsRowSection>
      {form && <ServerForm key={form.id} start={form} onClose={() => setForm(null)} />}
      {found && <ImportDialog found={found} onClose={() => setFound(null)} />}
    </div>
  );
  return isPage ? <PageFrame title={tr('Własne narzędzia')} testId="mcp-servers-page" controls={importButton} primary={add}>{content}</PageFrame> : content;
}

export default function McpServersPage() {
  return <McpServers isPage />;
}
