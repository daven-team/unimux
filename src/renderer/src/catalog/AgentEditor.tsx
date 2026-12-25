/** The editor of an agent definition: a new agent, a copy, or a file as it is. Reached only through `import()` (agentEditorHost.ts). */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { parseAgentRef, type AgentEntry, type CatalogProblem, type CatalogResult } from '../../../shared/catalog';
import { agentModeSettingsOf, type PermissionLevel } from '../../../shared/chat';
import { providerDisplayName, type ProviderId } from '../../../shared/providers';
import type { MessageKey } from '../../../shared/i18n';
import { parseSkillRef, type SkillEntry } from '../../../shared/skills';
import { AgentAvatar } from '../agent/AgentAvatar';
import { FACE_ICONS, faceColor, faceIcon, jobOf, MAX_DISPLAY_NAME, MAX_TITLE, type FaceIcon } from '../agent/agentFace';
import { confirmFullAccess, useModels } from '../agent/ChatHeader';
import { modelChoices, PERMISSION_LABELS } from '../agent/headerLogic';
import { LazyTextCodeEditor } from '../components/LazyTextCodeEditor';
import { ProviderIcon } from '../components/ProviderIcons';
import { tr as say, useI18n } from '../i18n';
import { useUnsavedEdits } from '../shell/unsavedEdits';
import { matchesShortcut } from '../shortcuts';
import { toast, useStore } from '../store';
import { FACE_COLORS } from '../theme/tokens';
import { Button } from '../ui/Button';
import { Callout } from '../ui/Callout';
import { Chip } from '../ui/Chip';
import { useConfirm } from '../ui/ConfirmDialog';
import { openMenuAt } from '../ui/ContextMenu';
import { Dialog } from '../ui/Dialog';
import { Field } from '../ui/Field';
import { IconButton } from '../ui/IconButton';
import { Input } from '../ui/Input';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Select } from '../ui/Select';
import { Switch } from '../ui/Switch';
import { Textarea } from '../ui/Textarea';
import { cx } from '../ui/cx';
import { agentMenu, copyAgent, KEPT_IN, request } from './agentActions';
import { openAgentEditor, type AgentEditorOptions } from './agentEditorHost';
import { removeAgent } from './agentRemoval';
import {
  agentModel, agentName, copyName, definitionFromForm, DESCRIPTION_PROBLEM, formFromEntry, formProblems, freeTitle, hexColor, isReadable, NAME_PROBLEM,
  permissionOptions, refForForm, shownName, skillNotes, STARTERS_PROBLEM, TAKEN_PROBLEM, withModel, withProvider, type AgentDefaults, type AgentForm,
} from './agentForm';
import { ERRORS, problemText } from './problemText';
import './AgentEditor.css';

export interface AgentEditorProps extends AgentEditorOptions {
  onClose: () => void;
}

function ProblemList({ problems }: { problems: readonly CatalogProblem[] }) {
  return <ul className="catalog-editor__problems">{problems.map((p, i) => <li key={i}>{problemText(p)}</li>)}</ul>;
}

interface NameListProps {
  label: string;
  hint?: string;
  names: readonly string[];
  /** What there is to choose from. */
  options: readonly string[];
  /** Said when there is nothing to choose from. */
  none: string;
  onChange: (names: string[]) => void;
  testId: string;
}

/** Names as chips, with a list to add one from. */
function NameList({ label, hint, names, options, none, onChange, testId }: NameListProps) {
  const { tr } = useI18n();
  const left = options.filter((name) => !names.includes(name));

  return (
    <Field label={label} hint={left.length === 0 && names.length === 0 ? none : hint} testId={testId}>
      {names.length > 0 && (
        <div className="catalog-editor__names">
          {names.map((name) => {
            const isKnown = options.includes(name);
            return (
              <Chip
                key={name}
                tone={isKnown ? 'neutral' : 'warning'}
                title={isKnown ? undefined : tr('Nie znaleziono: {name}', { name })}
                removeLabel={tr('Usuń: {name}', { name })}
                onRemove={() => onChange(names.filter((n) => n !== name))}
              >
                {name}
              </Chip>
            );
          })}
        </div>
      )}
      {left.length > 0 && (
        <Select value="" onChange={(e) => onChange([...names, e.target.value])} testId={`${testId}-add`}>
          <option value="" disabled>{tr('Dodaj…')}</option>
          {left.map((name) => <option key={name} value={name}>{name}</option>)}
        </Select>
      )}
    </Field>
  );
}

/** A list of the provider's models, or a field for one that lists none. */
function ModelField({ provider, model, onChange, testId }: { provider: ProviderId; model: string; onChange: (model: string) => void; testId: string }) {
  const { tr } = useI18n();
  const hidden = useStore((st) => st.s.settings.providers?.[provider]?.hiddenModels);
  const models = useModels(provider, true);
  return (
    <Field label={tr('Model')}>
      {models.length === 0
        ? <Input value={model} onChange={(text) => onChange(text.trim())} placeholder={tr('Domyślny')} testId={testId} />
        : (
          <Select value={model} onChange={(e) => onChange(e.target.value)} testId={testId}>
            <option value="">{tr('Domyślny')}</option>
            {modelChoices(models, hidden, model || null).map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </Select>
        )}
    </Field>
  );
}

const ICON_LABELS: Record<FaceIcon, MessageKey> = {
  agent: 'Robot', sparkle: 'Iskra', search: 'Lupa', eye: 'Oko', shield: 'Tarcza', checklist: 'Lista zadań', edit: 'Ołówek', note: 'Notatka', snippet: 'Kod',
  terminal: 'Terminal', branch: 'Gałąź', database: 'Baza danych', chart: 'Wykres', dashboard: 'Pulpit', palette: 'Paleta', tag: 'Etykieta',
};

/** The picture and the colour of the agent, as they will show; what is not chosen fits its name. */
function FaceField({ form, claudeColor, onChange }: { form: AgentForm; claudeColor: string | null; onChange: (part: Partial<AgentForm>) => void }) {
  const { tr } = useI18n();
  const own = hexColor(form.color);
  const colors = own && !FACE_COLORS.includes(own) ? [own, ...FACE_COLORS] : FACE_COLORS;
  const icon = faceIcon(form.icon, form.name, form.description);
  return (
    <>
      <div className="catalog-editor__stack">
        <div className="catalog-editor__row">
          <span className="catalog-editor__face">
            <AgentAvatar agent={{ provider: form.provider, icon, color: faceColor(own, claudeColor, form.name) }} size="lg" />
            <span className="ui-field__label">{tr('Ikona')}</span>
          </span>
          <Button variant="ghost" size="sm" disabled={!form.icon && !form.color} onClick={() => onChange({ icon: '', color: '' })} testId="agent-editor-face-auto">{tr('Dobierz automatycznie')}</Button>
        </div>
        <span className="catalog-editor__icons" role="group" aria-label={tr('Ikona')}>
          {FACE_ICONS.map((name) => (
            <IconButton key={name} icon={name} size="sm" label={tr(ICON_LABELS[name])} pressed={name === form.icon} onClick={() => onChange({ icon: name })} testId={`agent-editor-icon-${name}`} />
          ))}
        </span>
      </div>
      <div className="catalog-editor__row">
        <span className="ui-field__label">{tr('Kolor')}</span>
        <span className="catalog-editor__swatches" role="group" aria-label={tr('Kolor')}>
          {colors.map((c) => (
            <button
              key={c}
              type="button"
              className={cx('catalog-swatch', c === own && 'is-on')}
              style={{ '--catalog-swatch': c } as CSSProperties}
              aria-label={`${tr('Kolor')} ${c}`}
              aria-pressed={c === own}
              onClick={() => onChange({ color: c })}
            />
          ))}
          <button
            type="button"
            className={cx('catalog-swatch', 'catalog-swatch--auto', !own && 'is-on')}
            style={{ '--catalog-swatch': faceColor(null, claudeColor, form.name) } as CSSProperties}
            aria-label={tr('Kolor dobrany automatycznie')}
            title={tr('Kolor dobrany automatycznie')}
            aria-pressed={!own}
            onClick={() => onChange({ color: '' })}
          />
        </span>
      </div>
    </>
  );
}

/** Where the file is. */
function FileLine({ entry }: { entry: AgentEntry }) {
  const { tr } = useI18n();
  if (entry.scope === 'builtin' || !entry.path) return null;
  return (
    <div className="catalog-editor__file">
      <span>{tr(KEPT_IN[entry.scope])}</span>
      <code title={entry.path}>{entry.path}</code>
    </div>
  );
}

interface ViewProps {
  entry: AgentEntry;
  projectId: string;
  defaults: AgentDefaults;
  hold: RefObject<boolean>;
  onClose: () => void;
}

/** An agent that cannot be edited: a built-in one, or a file that is broken. What was read of such a file is never offered as its content. */
function AgentDetails({ entry, projectId, defaults, hold, onClose }: ViewProps) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const confirm = useConfirm();
  const isBuiltin = entry.scope === 'builtin';
  const { provider } = formFromEntry(entry, defaults);
  const { path } = entry;
  const canRemove = !isBuiltin && entry.hash !== '' && parseAgentRef(entry.agentRef) !== null;

  async function remove(): Promise<void> {
    hold.current = true;
    if (await removeAgent(entry.agentRef, confirm)) onClose();
    else hold.current = false;
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={isBuiltin ? providerDisplayName(provider, settings) : shownName(entry)}
      testId="agent-editor"
      initialFocus="dialog"
      footer={(
        <>
          {canRemove && <Button variant="ghost" onClick={() => void remove()} testId="agent-editor-remove">{tr('Usuń')}</Button>}
          {path && <Button onClick={() => window.mc.revealPath(path)}>{tr('Pokaż w menedżerze plików')}</Button>}
          {isReadable(entry) && <Button variant="primary" onClick={() => openAgentEditor({ duplicateOf: entry.agentRef, projectId })} testId="agent-editor-duplicate">{tr('Duplikuj')}</Button>}
        </>
      )}
    >
      <div className="catalog-editor__details">
        {isBuiltin ? (
          <>
            <p>{tr('Wbudowany agent działa z ustawieniami dostawcy. Zduplikuj go, aby dać mu własne instrukcje, model albo uprawnienia.')}</p>
            <dl>
              <dt>{tr('Dostawca')}</dt>
              <dd><ProviderIcon provider={provider} /> {providerDisplayName(provider, settings)}</dd>
              <dt>{tr('Uprawnienia')}</dt>
              <dd>{tr(PERMISSION_LABELS[defaults.permission])}</dd>
            </dl>
          </>
        ) : (
          <>
            <Callout tone="danger" title={tr('Nie można użyć pliku agenta')} testId="agent-editor-broken"><ProblemList problems={entry.problems} /></Callout>
            <p>{isReadable(entry) ? tr('Zmień nazwę pliku, aby używać tego agenta.') : tr('Popraw plik w edytorze tekstu. Dopóki nie da się go odczytać, unimux niczego w nim nie zmienia.')}</p>
            <FileLine entry={entry} />
          </>
        )}
      </div>
    </Dialog>
  );
}

interface FormProps extends Omit<ViewProps, 'entry'> {
  entries: readonly AgentEntry[];
  /** The skills an agent may name. */
  skills: readonly SkillEntry[];
  /** The agent the form is filled from; `null` for an empty one. */
  source: AgentEntry | null;
  /** The form makes a new agent, also when it is filled from another one. */
  isNew: boolean;
  /** Reads the files again, whatever was typed. */
  onReload: () => void;
}

type Failure = Extract<CatalogResult<object>, { ok: false }>;

function EditorForm({ entries, skills, source, isNew, projectId, defaults, hold, onReload, onClose }: FormProps) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const settings = useStore((st) => st.s.settings);
  const taken = useMemo(() => (isNew ? entries.filter((e) => e.scope === 'unimux').map(agentName) : []), [entries, isNew]);
  const [initial] = useState<AgentForm>(() => {
    const form = formFromEntry(source, defaults);
    if (!isNew || !source) return form;
    // Two agents with one name on the screen would be hard to tell apart.
    const displayName = form.displayName && freeTitle(form.displayName, entries.map(shownName));
    return { ...form, scope: 'unimux', name: copyName(form.name, taken), displayName };
  });
  const [form, setForm] = useState(initial);
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const isBusy = busy !== null;
  const [isTried, setTried] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const descriptionField = useRef<HTMLTextAreaElement>(null);
  const startersField = useRef<HTMLTextAreaElement>(null);

  const isDirty = (Object.keys(form) as (keyof AgentForm)[]).some((key) => form[key] !== initial[key]);
  hold.current = isDirty || isBusy;
  useUnsavedEdits(isDirty);
  const shown = isTried ? formProblems(form, taken) : [];
  const nameProblem = shown.find((p) => p === NAME_PROBLEM || p === TAKEN_PROBLEM);
  const isClaude = form.provider === 'claude';

  const change = (part: Partial<AgentForm>) => setForm((now) => ({ ...now, ...part }));

  const providers = [...new Set([...entries.filter((e) => e.scope === 'builtin').map(agentName), form.provider])];
  // A disabled skill is not offered, but one the agent already names is not missing.
  const skillNames = new Set(skills.filter((s) => parseSkillRef(s.skillRef) && (s.enabled || form.skills.includes(s.name))).map((s) => s.name));
  // An agent outside the projects may name a skill of any of them, and the list has only this project's: the catalog knows them all.
  const unknownSkills = source?.problems.filter((p) => p.code === 'unknownSkill').map((p) => p.detail) ?? [];
  for (const name of source?.def.unimux?.skills ?? []) if (!unknownSkills.includes(name)) skillNames.add(name);
  const { off, elsewhere, onlyHere, outside } = skillNotes(form.skills.filter((name) => skillNames.has(name)), skills, form.scope === 'project');
  const skillsHint = [
    tr('Agent dostaje ich listę na początku nowej rozmowy i używa ich, gdy pasują do zadania. Może widzieć też inne umiejętności.'),
    ...(off.length > 0 ? [tr('Wyłączone, więc agent ich nie dostaje: {names}.', { names: off.join(', ') })] : []),
    ...(outside.length > 0 ? [tr('Link prowadzi poza projekt, więc agent ich nie dostaje: {names}.', { names: outside.join(', ') })] : []),
    ...(onlyHere.length > 0 ? [tr('Z plików tego projektu: {names}. W innym projekcie agent dostaje umiejętność o tej samej nazwie, jeśli projekt ją ma.', { names: onlyHere.join(', ') })] : []),
    ...(elsewhere.length > 0 ? [tr('Tu ich nie ma: {names}. Agent dostaje je w projektach, które mają umiejętności o tych nazwach.', { names: elsewhere.join(', ') })] : []),
  ].join(' ');
  const servers = settings.mcpServers?.map((server) => server.name) ?? [];
  const subagents = [...new Set(entries
    .filter((e) => e.editable && e.agentRef !== (isNew ? null : source?.agentRef) && (e.scope === 'unimux' || e.scope === 'user' || e.scope === form.scope))
    .map(agentName))];

  async function save(): Promise<AgentEntry | null> {
    if (isBusy) return null;
    setTried(true);
    const wrong = formProblems(form, taken);
    if (wrong.length > 0) {
      ({ [DESCRIPTION_PROBLEM]: descriptionField, [STARTERS_PROBLEM]: startersField }[wrong[0] as string] ?? nameField).current?.focus();
      return null;
    }
    setBusy('save');
    const agentRef = isNew ? refForForm(form, projectId) : source!.agentRef;
    const result = await request(() => window.mc.catalog.save(agentRef, definitionFromForm(form, source?.def ?? null, defaults), isNew ? null : source!.hash));
    setBusy(null);
    setFailure(result.ok ? null : result);
    return result.ok ? result.entry : null;
  }

  const saveAndClose = async () => { if (await save()) onClose(); };

  const mayDiscard = async () => !isDirty || await confirm({
    title: tr('Odrzucić niezapisane zmiany?'),
    message: tr('Zmiany w tym agencie nie zostały zapisane.'),
    confirmLabel: tr('Odrzuć zmiany'),
    tone: 'danger',
  });

  const close = async () => { if (await mayDiscard()) onClose(); };

  /** A copy is made of the file, so what was typed is saved first. */
  async function copyTo(scope: 'user' | 'project'): Promise<void> {
    const saved = isDirty ? await save() : source;
    if (!saved) return;
    const copy = await copyAgent(saved.agentRef, scope, projectId, confirm);
    if (copy || saved !== source) openAgentEditor({ agentRef: (copy ?? saved).agentRef, projectId });
  }

  async function remove(): Promise<void> {
    setBusy('remove');
    if (await removeAgent(source!.agentRef, confirm)) onClose();
    else setBusy(null);
  }

  async function choosePermission(level: PermissionLevel): Promise<void> {
    if (level !== 'full' || await confirmFullAccess(confirm)) change({ permission: level });
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (!matchesShortcut('modal.save', e.nativeEvent)) return;
    e.preventDefault();
    e.stopPropagation();
    void saveAndClose();
  }

  let notice: ReactNode = null;
  if (failure?.code === 'conflict') {
    notice = (
      <Callout tone="warning" title={tr('Plik zmienił się poza unimux.')} actions={<Button size="sm" onClick={onReload} testId="agent-editor-reload">{tr('Wczytaj ponownie')}</Button>} testId="agent-editor-conflict">
        {tr('Twoje zmiany nie są zapisane. Wczytanie pliku je odrzuci.')}
      </Callout>
    );
  } else if (failure) {
    notice = (
      <Callout tone="danger" title={tr(ERRORS[failure.code])} testId="agent-editor-error">
        {failure.problems && <ProblemList problems={failure.problems} />}
      </Callout>
    );
  } else if (!isNew && source && source.problems.length > 0) {
    notice = <Callout tone="warning" testId="agent-editor-problems"><ProblemList problems={source.problems} /></Callout>;
  }

  return (
    <Dialog
      open
      size="xl"
      onClose={() => void close()}
      dismissable={!isBusy}
      title={isNew ? tr('Nowy agent') : shownName(source!)}
      testId="agent-editor"
      className="catalog-editor"
      initialFocus={isNew ? nameField : descriptionField}
      onKeyDown={onKeyDown}
      footer={(
        <>
          {!isNew && source && (
            <IconButton
              className="catalog-editor__more"
              icon="more-horizontal"
              label={tr('Więcej')}
              aria-haspopup="menu"
              disabled={isBusy}
              testId="agent-editor-menu"
              onClick={(e) => openMenuAt(e.currentTarget, agentMenu({ scope: source.scope, broken: false }, {
                duplicate: () => void mayDiscard().then((may) => { if (may) openAgentEditor({ duplicateOf: source.agentRef, projectId }); }),
                copyTo: (scope) => void copyTo(scope),
                remove: () => void remove(),
              }))}
            />
          )}
          <Button disabled={isBusy} onClick={() => void close()} testId="agent-editor-cancel">{tr('Anuluj')}</Button>
          <Button variant="primary" loading={busy === 'save'} disabled={isBusy} onClick={() => void saveAndClose()} testId="agent-editor-save">{tr('Zapisz')}</Button>
        </>
      )}
    >
      {notice}
      <div className="catalog-editor__columns">
        <div className="catalog-editor__fields">
          {!isNew && source && <FileLine entry={source} />}
          {isNew && (
            <Field label={tr('Nazwa')} error={nameProblem ? tr(nameProblem) : null}>
              <Input ref={nameField} value={form.name} onChange={(name) => change({ name })} testId="agent-editor-name" />
            </Field>
          )}
          <Field label={tr('Opis')} error={shown.includes(DESCRIPTION_PROBLEM) ? tr(DESCRIPTION_PROBLEM) : null}>
            <Textarea
              ref={descriptionField}
              value={form.description}
              onChange={(description) => change({ description })}
              rows={2}
              autoGrow
              maxRows={6}
              placeholder={tr('Do czego służy ten agent')}
              testId="agent-editor-description"
            />
          </Field>
          <Field label={tr('Nazwa wyświetlana')} hint={tr('Widać ją na liście i w czacie zamiast nazwy pliku.')}>
            <Input value={form.displayName} onChange={(displayName) => change({ displayName })} placeholder={form.name} maxLength={MAX_DISPLAY_NAME} testId="agent-editor-display-name" />
          </Field>
          <Field label={tr('Czym się zajmuje')} hint={tr('Krótko, widać to pod nazwą. Puste pole: początek opisu.')}>
            <Input value={form.title} onChange={(title) => change({ title })} placeholder={jobOf(null, form.description)} maxLength={MAX_TITLE} testId="agent-editor-job" />
          </Field>
          <Field
            label={tr('Pierwsze zadania')}
            hint={tr('Po jednym w wierszu, najwyżej 3. Pusty czat z tym agentem pokaże je do kliknięcia.')}
            error={shown.includes(STARTERS_PROBLEM) ? tr(STARTERS_PROBLEM) : null}
          >
            <Textarea ref={startersField} value={form.starters} onChange={(starters) => change({ starters })} rows={3} autoGrow maxRows={6} testId="agent-editor-starters" />
          </Field>
          <FaceField form={form} claudeColor={source?.def.color ?? null} onChange={change} />
          <div className="catalog-editor__pair">
            <Field label={tr('Dostawca')}>
              <Select value={form.provider} onChange={(e) => setForm((now) => withProvider(now, e.target.value))} testId="agent-editor-provider">
                {providers.map((id) => <option key={id} value={id}>{providerDisplayName(id, settings)}</option>)}
              </Select>
            </Field>
            <ModelField provider={form.provider} model={agentModel(form)} onChange={(model) => setForm((now) => withModel(now, model))} testId="agent-editor-model" />
          </div>
          <div className="catalog-editor__stack">
            <span className="ui-field__label">{tr('Uprawnienia')}</span>
            <SegmentedControl
              wrap
              ariaLabel={tr('Uprawnienia')}
              value={form.permission}
              options={permissionOptions(form.scope, defaults.permission).map((value) => ({ value, label: tr(PERMISSION_LABELS[value]), testId: `agent-editor-permission-${value}` }))}
              onChange={(level) => void choosePermission(level)}
            />
            {form.scope === 'project' && <span className="ui-field__hint">{tr('Agent zapisany w projekcie nie dostaje pełnego dostępu ani więcej uprawnień niż Twoje domyślne.')}</span>}
          </div>
          <NameList
            label={tr('Umiejętności')}
            hint={skillsHint}
            names={form.skills}
            options={[...skillNames]}
            none={tr('Nie ma jeszcze umiejętności')}
            onChange={(names) => change({ skills: names })}
            testId="agent-editor-skills"
          />
          <NameList
            label={tr('Serwery MCP')}
            names={form.mcpServers}
            options={servers}
            none={tr('W ustawieniach nie ma jeszcze serwerów MCP.')}
            onChange={(mcpServers) => change({ mcpServers })}
            testId="agent-editor-mcp"
          />
          {isClaude && (
            <div className="catalog-editor__row">
              <span className="catalog-editor__switch-text">
                <span>{tr('Tylko te serwery MCP')}</span>
                <span className="ui-field__hint">{tr('Bez serwerów z konfiguracji Claude Code.')}</span>
              </span>
              <Switch checked={form.strictMcp} onChange={(strictMcp) => change({ strictMcp })} label={tr('Tylko te serwery MCP')} testId="agent-editor-strict-mcp" />
            </div>
          )}
          {(isClaude || form.subagents.length > 0) && (
            <NameList
              label={tr('Subagenci')}
              hint={tr('Agenci, których ten agent może sam uruchamiać: tylko w trybie Agent z Claude Code, nie w komórkach.')}
              names={form.subagents}
              options={subagents}
              none={tr('Nie ma jeszcze innych agentów.')}
              onChange={(names) => change({ subagents: names })}
              testId="agent-editor-subagents"
            />
          )}
          <details className="catalog-editor__claude" open={initial.tools !== '' || (!isClaude && initial.claudeModel !== '')}>
            <summary>{tr('Jako subagent Claude')}</summary>
            <Field label={tr('Narzędzia')} hint={tr('Puste pole: wszystkie, []: żadne.')}>
              <Input value={form.tools} onChange={(tools) => change({ tools })} placeholder="Read, Grep, Bash(git log:*)" testId="agent-editor-tools" />
            </Field>
            {!isClaude && <ModelField provider="claude" model={form.claudeModel} onChange={(claudeModel) => change({ claudeModel })} testId="agent-editor-claude-model" />}
          </details>
        </div>
        <div className="catalog-editor__text">
          <span className="ui-field__label" aria-hidden="true">{tr('Instrukcje')}</span>
          <LazyTextCodeEditor
            value={form.instructions}
            language="markdown"
            onChange={(instructions) => change({ instructions })}
            ariaLabel={tr('Instrukcje')}
            onKeyDown={onKeyDown}
          />
        </div>
      </div>
    </Dialog>
  );
}

export function AgentEditor({ agentRef, projectId, duplicateOf, onClose }: AgentEditorProps) {
  const permission = useStore((st) => agentModeSettingsOf(st.s.settings).defaultPermission);
  const [lists, setLists] = useState<{ entries: readonly AgentEntry[]; skills: readonly SkillEntry[] } | null>(null);
  /** Something typed or a request on its way: the files are not read again under it. */
  const hold = useRef(false);
  const [reads, setReads] = useState(0);
  const lastRead = useRef(0);
  const wanted = agentRef ?? duplicateOf;

  const read = useCallback(async (isForced: boolean): Promise<void> => {
    const id = ++lastRead.current;
    const result = await request(async () => {
      const [entries, skills] = await Promise.all([window.mc.catalog.list(projectId), window.mc.skills.list(projectId)]);
      return { ok: true as const, entries, skills };
    });
    if (id !== lastRead.current || (hold.current && !isForced)) return;
    const isThere = result.ok && (wanted === undefined || result.entries.some((e) => e.agentRef === wanted));
    if (!isThere) {
      toast(say(ERRORS[result.ok ? 'notFound' : result.code]), 'error');
      onClose();
      return;
    }
    if (isForced) setReads((n) => n + 1);
    setLists(result);
  }, [projectId, wanted]);

  useEffect(() => {
    void read(true);
    const off = window.mc.on('catalog:changed', () => { if (!hold.current) void read(false); });
    return () => {
      lastRead.current++;
      off();
    };
  }, [read]);

  if (lists === null) return null;
  const { entries, skills } = lists;
  const source = entries.find((e) => e.agentRef === wanted) ?? null;
  const builtin = entries.filter((e) => e.scope === 'builtin').map(agentName);
  const defaults: AgentDefaults = { provider: builtin.includes('claude') ? 'claude' : builtin[0] ?? 'claude', permission };
  const view = { projectId, defaults, hold, onClose };
  if (source && (!isReadable(source) || (agentRef !== undefined && !source.editable))) return <AgentDetails {...view} entry={source} />;
  // Another file on the disk, or the same one asked for again, fills the form anew.
  return <EditorForm {...view} key={`${source?.hash}:${reads}`} entries={entries} skills={skills} source={source} isNew={agentRef === undefined} onReload={() => void read(true)} />;
}
