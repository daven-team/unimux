/** The choice of a model and its effort: a button that says what runs, and the list of the provider under it. */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { create } from 'zustand';
import type { ModelChoice, ModelInfo } from '../../../shared/chat';
import { foldText } from '../../../shared/noteTools';
import { isChatModel, providerDisplayName, providerSignInMethods, worksWithoutAccount, type ProviderId } from '../../../shared/providers';
import { realModels } from '../agent/headerLogic';
import { limitResetAt, limitTimeParts, windowsNow } from '../agent/nextStep';
import { chatProviders, useProviderView, useProviderViews, whyNotReady } from '../agent/providerReady';
import { ProviderIcon } from '../components/ProviderIcons';
import { useI18n } from '../i18n';
import { startProviderSignIn } from '../providers/signIn';
import { startProviderUpdate } from '../providers/updates';
import { openSettings } from '../settings/openSettings';
import { useLimitsHeardAt, useProviderLimits } from '../shell/extraLimits';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { cx } from '../ui/cx';
import { IconButton } from '../ui/IconButton';
import { Popover } from '../ui/Popover';
import { SearchField } from '../ui/SearchField';
import { Select } from '../ui/Select';
import { Skeleton } from '../ui/Skeleton';
import { useUsage } from '../usage';
import { useWaitClock } from '../waitClock';
import { effortOf, NO_CHOICE, rowOf, runningModel, useOwnDefault, withModel } from './choice';
import { effortName, modelLook, modelName, withVersion, type ModelLook } from './modelNames';
import { modelsOf, readModels, useModelList, useProjectModel, type ModelListUse } from './useModelList';
import './ModelPicker.css';

/** Fewer models need no search. */
const SEARCH_FROM = 8;
const MAX_ROWS = 100;
const LOADING_WORDS_MS = 3000;

/** The picker that something else on the screen opened: the row of a model that was refused. */
export const useModelPickerCall = create<{ key: string | null }>(() => ({ key: null }));
export const openModelPicker = (key: string): void => useModelPickerCall.setState({ key });

export interface ModelPickerProps {
  /** `pill`: in the head of a chat. `field`: a row of a form. */
  form: 'pill' | 'field';
  provider: ProviderId;
  choice: ModelChoice;
  /** What the session said it runs. */
  reported?: string | null;
  /** A session of it runs. */
  isReady?: boolean;
  /** The providers to offer beside `provider`; without it there is only that one. */
  offers?: (provider: ProviderId) => boolean;
  /** No session said what it runs: the list is read at the side, so the button can say the real model. */
  isNew?: boolean;
  /** Where the chat runs. */
  projectId?: string;
  /** Which chat it is, where one picker serves one after another. */
  chatKey?: string;
  /** The list starts with "Model domyślny": no model and no effort of the user. */
  canReset?: boolean;
  /** What the choice is for, said before the model: for a row that does not name it. */
  owner?: string;
  disabled?: boolean;
  /** What `openModelPicker` calls it by. */
  openKey?: string;
  testId?: string;
  /** Every click counts at once. */
  onChange: (choice: ModelChoice, provider: ProviderId) => void;
}

/** What runs, in the words of the button. */
export function useModelWords(provider: ProviderId, choice: ModelChoice, reported?: string | null, use: ModelListUse = {}): { name: string; effort: string | null; running: string | null } {
  const { tr } = useI18n();
  const models = modelsOf(useModelList(provider, use));
  const preset = useStore((st) => st.s.settings.providers?.[provider]?.defaultModel);
  const project = useProjectModel(provider, use.projectId);
  const own = useOwnDefault(provider);
  const running = runningModel(models, { chosen: choice.model, preset, reported, project, own });
  const effort = effortOf(rowOf(models, choice.model, running), choice.effort);
  const id = running === null ? null : withVersion(running, reported ?? null);
  const label = models.find((m) => m.id === id)?.label;
  return { name: id === null ? tr('Model domyślny') : modelName(provider, id, label), effort: effort && effortName(effort), running };
}

export function ModelPicker({ form, provider, choice, reported = null, isReady = false, isNew = false, projectId, chatKey, offers, canReset = false, owner, disabled = false, openKey, testId = 'chat-model', onChange }: ModelPickerProps) {
  const { tr } = useI18n();
  const trigger = useRef<HTMLButtonElement>(null);
  const [isOpen, setOpen] = useState(false);
  const { name, effort, running } = useModelWords(provider, choice, reported, { isReady, isNew: isNew && !disabled, projectId, chatKey });
  const isWanted = useModelPickerCall(({ key }) => key !== null && key === openKey);
  useEffect(() => {
    if (!isWanted) return;
    useModelPickerCall.setState({ key: null });
    if (!disabled) setOpen(true);
  }, [isWanted, disabled]);

  const close = (isBack: boolean) => {
    setOpen(false);
    if (isBack) trigger.current?.focus();
  };
  const words = running === null ? name : effort ? tr('Model: {name}, wysiłek: {effort}', { name, effort }) : tr('Model: {name}', { name });
  const label = owner ? `${owner}, ${words}` : words;
  const value = (
    <>
      <ProviderIcon provider={provider} size={14} />
      <span className="model-pill__name">{name}</span>
      {effort && <span className="model-pill__effort">{effort}</span>}
    </>
  );
  return (
    <>
      <Button
        ref={trigger}
        variant={form === 'pill' ? 'ghost' : 'secondary'}
        className={form === 'pill' ? 'model-pill' : 'model-field'}
        iconRight="chevron-down"
        disabled={disabled}
        aria-label={label}
        // The name for people cuts what a report of a bug needs.
        title={running === null || running === name ? label : `${label}\n${running}`}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        testId={testId}
        onClick={() => (isOpen ? close(true) : setOpen(true))}
      >
        {form === 'field' && <span className="model-field__label">{tr('Model')}</span>}
        {value}
      </Button>
      <Popover open={isOpen} anchor={trigger.current} placement={form === 'pill' ? 'bottom-end' : 'bottom-start'} ariaLabel={tr('Wybór modelu')} className="model-picker" testId="model-picker" onClose={() => close(!!document.activeElement?.closest('.model-picker'))}>
        {isOpen && <PickerBody provider={provider} choice={choice} running={running} projectId={projectId} offers={offers} canReset={canReset} onChange={onChange} onDone={() => close(true)} />}
      </Popover>
    </>
  );
}

interface Tab {
  id: ProviderId;
  name: string;
  /** No chat can start with it now. */
  isOff: boolean;
}

type BodyProps = Pick<ModelPickerProps, 'provider' | 'choice' | 'projectId' | 'offers' | 'canReset' | 'onChange'> & { running: string | null; onDone: () => void };

function PickerBody({ provider, choice, running, projectId, offers, canReset = false, onChange, onDone }: BodyProps) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const views = useProviderViews();
  /** The provider whose models are shown; a click in the rail alone changes nothing. */
  const [shown, setShown] = useState(provider);
  const panelId = useId();
  const others = offers ? chatProviders(views ?? []).filter((v) => v.id === provider || v.status !== 'notInstalled' && offers(v.id)) : [];
  const own = views?.find((v) => v.id === provider);
  // Its own provider is always there, also one that was turned off since: the way back leads over it.
  const rail: Tab[] = (others.some((v) => v.id === provider) ? [] : [{ id: provider, name: providerDisplayName(provider, settings), isOff: !own || whyNotReady(own) !== null }])
    .concat(others.map((view) => ({ id: view.id, name: view.displayName, isOff: whyNotReady(view) !== null })));
  const hasRail = rail.length > 1;
  const at = Math.max(0, rail.findIndex((tab) => tab.id === shown));

  function walk(e: KeyboardEvent): void {
    const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    const next = rail[(at + step + rail.length) % rail.length].id;
    setShown(next);
    e.currentTarget.querySelector<HTMLElement>(`[data-provider="${next}"]`)?.focus();
  }

  return (
    <>
      {hasRail && (
        <div className="model-picker__rail">
          <div className="model-picker__tabs" role="tablist" aria-orientation="vertical" aria-label={tr('Dostawca')} onKeyDown={walk}>
            {rail.map(({ id, name, isOff }, i) => (
              <Button
                key={id}
                variant="ghost"
                role="tab"
                className={cx('model-picker__tab', isOff && 'is-off')}
                aria-selected={id === shown}
                aria-controls={panelId}
                aria-label={name}
                title={name}
                tabIndex={i === at ? 0 : -1}
                data-provider={id}
                testId={`model-provider-${id}`}
                onClick={() => setShown(id)}
              >
                <ProviderIcon provider={id} size={18} />
              </Button>
            ))}
          </div>
          <IconButton icon="plus" label={tr('Dodaj dostawcę')} testId="model-provider-add" onClick={() => { onDone(); openSettings('providers'); }} />
        </div>
      )}
      <div id={panelId} className="model-picker__main" role={hasRail ? 'tabpanel' : undefined} aria-label={hasRail ? providerDisplayName(shown, settings) : undefined}>
        <ModelList
          key={shown}
          provider={shown}
          choice={shown === provider ? choice : null}
          running={shown === provider ? running : null}
          projectId={projectId}
          canReset={canReset}
          takesFocus={shown === provider && !document.activeElement?.closest('.model-picker__rail')}
          onChange={(next) => onChange(next, shown)}
          onDone={onDone}
        />
      </div>
    </>
  );
}

interface Row {
  model: ModelInfo;
  look: ModelLook;
  /** Not in the list of the provider. */
  isLost: boolean;
}

/** The id of the row that takes the choice back; no model has it. */
const NO_MODEL = '';
const rowFor = (provider: ProviderId, model: ModelInfo, isLost = false): Row => ({ model, look: modelLook(provider, model), isLost });

interface ModelListProps {
  provider: ProviderId;
  /** What the chat has; `null` while another provider is looked at. */
  choice: ModelChoice | null;
  running: string | null;
  projectId?: string;
  canReset: boolean;
  takesFocus: boolean;
  onChange: (choice: ModelChoice) => void;
  onDone: () => void;
}

function ModelList({ provider, choice, running, projectId, canReset, takesFocus, onChange, onDone }: ModelListProps) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const state = useModelList(provider, { isOpen: true, projectId });
  const { list, isReading } = state;
  const models = useMemo(() => realModels(list?.models ?? []), [list]);
  const own = useOwnDefault(provider);
  const byItself = runningModel(models, { chosen: null, project: useProjectModel(provider, projectId), own });
  const noChoice = byItself === null ? tr('Model domyślny') : tr('Model domyślny ({name})', { name: modelName(provider, byItself, models.find((m) => m.id === byItself)?.label) });
  const [query, setQuery] = useState('');
  const id = useId();
  const listBox = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);

  const isLoading = models.length === 0 && (list === null || isReading);
  const isUnread = !isLoading && models.length === 0;
  const chosen = rowOf(models, choice?.model ?? null, running);
  const wanted = foldText(query.trim());
  const { groups, rows, isCut } = useMemo(() => {
    const own: Row[] = canReset ? [{ model: { id: NO_MODEL, label: '' }, look: { name: noChoice, house: null, isFree: false }, isLost: false }] : [];
    // Never switched behind the back of the user: it stands first and stays chosen.
    if (choice?.model && !chosen) own.push(rowFor(provider, { id: choice.model, label: choice.model }, models.length > 0));
    const offered = models.filter((m) => !m.hidden || m === chosen).map((model) => rowFor(provider, model));
    // What works for everybody comes first.
    if (worksWithoutAccount(provider)) offered.sort((a, b) => Number(b.look.isFree) - Number(a.look.isFree));
    const found = [...own, ...offered].filter(({ model, look }) => !wanted || [model.id, model.label, look.name].some((text) => foldText(text).includes(wanted)));
    // The models of one house stand together, the houses in the order of the provider.
    const houses = [...new Set(found.map(({ look }) => look.house))];
    const all = houses.map((house) => ({ house, rows: found.filter(({ look }) => look.house === house) }));
    const rows = all.flatMap((group) => group.rows);
    return { groups: all, rows: rows.slice(0, MAX_ROWS), isCut: rows.length > MAX_ROWS };
  }, [models, chosen, choice?.model, wanted, provider, canReset, noChoice]);
  const isChosen = ({ model }: Row): boolean => (canReset && choice?.model === null ? model.id === NO_MODEL : chosen ? model === chosen : model.id === choice?.model);
  const typed = query.trim();
  const canType = typed !== '' && isChatModel(typed) && !rows.some(({ model }) => model.id === typed) && (isUnread || rows.length === 0);
  const optionCount = rows.length + (canType ? 1 : 0);

  const [active, setActive] = useState<number | null>(null);
  const at = Math.min(active ?? Math.max(0, rows.findIndex(isChosen)), optionCount - 1);
  const hasSearch = models.length >= SEARCH_FROM || isUnread;

  // The panel is hidden until it is placed, and nothing hidden takes the focus.
  useEffect(() => {
    if (!takesFocus) return;
    const frame = requestAnimationFrame(() => {
      const el = search.current ?? listBox.current;
      if (el && !el.closest('.model-picker')?.contains(document.activeElement)) el.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [takesFocus, hasSearch, isLoading]);

  // The chosen row is in view at first and stays where it is when another list takes the place of the last one.
  const before = useRef<number | null>(null);
  useLayoutEffect(() => {
    const box = listBox.current;
    const top = box?.querySelector<HTMLElement>('[aria-selected="true"]')?.offsetTop ?? null;
    if (box && top !== null) box.scrollTop = before.current === null ? Math.max(0, top - box.clientHeight / 2) : box.scrollTop + top - before.current;
    before.current = top;
  }, [models]);

  function pick(index: number): void {
    const row = rows[index];
    if (row?.model.id === NO_MODEL) onChange(NO_CHOICE);
    else if (row) onChange(withModel(row.model, choice?.effort ?? null));
    else if (canType) onChange({ model: typed, effort: null });
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (e.nativeEvent.isComposing) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step !== undefined && optionCount > 0) {
      e.preventDefault();
      const next = (at + step + optionCount) % optionCount;
      setActive(next);
      document.getElementById(`${id}-${next}`)?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && optionCount > 0) {
      e.preventDefault();
      pick(at);
      onDone();
    }
  }

  const efforts = chosen?.efforts ?? [];
  const effort = effortOf(chosen, choice?.effort);

  const option = (row: Row) => {
    const { model, look: { name, isFree }, isLost } = row;
    const index = rows.indexOf(row);
    if (index < 0) return null;
    const word = isLost ? tr('niedostępny na liście') : isFree ? tr('Darmowy') : model.default ? tr('domyślny') : null;
    return (
      <Option key={model.id} id={`${id}-${index}`} title={model.id || undefined} testId={`model-option-${model.id || 'default'}`} isChosen={isChosen(row)} isActive={index === at} onEnter={() => setActive(index)} onPick={() => { setActive(index); pick(index); }}>
        <span className="model-option__name">{name}</span>
        {word && <span className="model-option__word">{word}</span>}
      </Option>
    );
  };

  return (
    <>
      <PickerHead provider={provider} model={running} />
      <PickerNote provider={provider} state={state} hasModels={models.length > 0} />
      {hasSearch && (
        <SearchField
          ref={search}
          className="model-picker__search"
          value={query}
          placeholder={tr('Szukaj modelu')}
          aria-label={tr('Szukaj modelu')}
          role="combobox"
          aria-expanded={optionCount > 0}
          aria-controls={optionCount > 0 ? `${id}-list` : undefined}
          aria-activedescendant={optionCount > 0 ? `${id}-${at}` : undefined}
          testId="model-search"
          onChange={(next) => { setQuery(next); setActive(next.trim() ? 0 : null); }}
          onKeyDown={onKeyDown}
        />
      )}
      {optionCount > 0 && (
        <div
          ref={listBox}
          id={`${id}-list`}
          className="model-picker__list"
          role="listbox"
          aria-label={tr('Model')}
          tabIndex={0}
          aria-activedescendant={`${id}-${at}`}
          onKeyDown={onKeyDown}
        >
          {groups.length < 2 ? rows.map(option) : groups.map(({ house, rows: own }) => own.some((row) => rows.includes(row)) && (
            <div key={house ?? ''} role="group" aria-label={house ?? providerDisplayName(provider, settings)}>
              {house && <div className="model-picker__house" aria-hidden="true">{house}</div>}
              {own.map(option)}
            </div>
          ))}
          {canType && (
            <Option id={`${id}-${rows.length}`} testId="model-typed" isChosen={false} isActive={at === rows.length} onEnter={() => setActive(rows.length)} onPick={() => pick(rows.length)}>
              <span className="model-option__name">{tr('Użyj „{name}”', { name: typed })}</span>
            </Option>
          )}
        </div>
      )}
      {isLoading && <Loading />}
      {!isLoading && rows.length === 0 && wanted !== '' && !isUnread && <p className="model-picker__note" role="status">{tr('Brak modelu „{query}”', { query: typed })}</p>}
      {isCut && <p className="model-picker__note">{tr('Wpisz część nazwy, aby zawęzić listę')}</p>}
      <MoreModels provider={provider} models={models} />
      {choice && chosen && efforts.length > 0 && (
        <div className="model-picker__effort">
          <span id={`${id}-effort`}>{tr('Wysiłek')}</span>
          <Select
            aria-labelledby={`${id}-effort`}
            value={effort ?? ''}
            testId="model-effort"
            onChange={(e) => { if (e.target.value && e.target.value !== effort) onChange({ model: chosen.id, effort: e.target.value }); }}
          >
            {effort === null && <option value="">{tr('Automatycznie')}</option>}
            {efforts.map((level) => <option key={level} value={level}>{effortName(level)}</option>)}
          </Select>
        </div>
      )}
    </>
  );
}

interface OptionProps {
  id: string;
  title?: string;
  testId: string;
  isChosen: boolean;
  isActive: boolean;
  onEnter: () => void;
  onPick: () => void;
  children: ReactNode;
}

function Option({ id, title, testId, isChosen, isActive, onEnter, onPick, children }: OptionProps) {
  return (
    <div id={id} role="option" className={cx('model-option', isActive && 'is-active')} aria-selected={isChosen} title={title} data-testid={testId} onPointerMove={onEnter} onClick={onPick}>
      <span className="model-option__mark" aria-hidden="true" />
      {children}
    </div>
  );
}

/** Whose models these are; with several accounts also which of them is used, and a limit that is used up. */
function PickerHead({ provider, model }: { provider: ProviderId; model: string | null }) {
  const { tr, language } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const usage = useUsage();
  const now = useWaitClock(true);
  const accounts = usage.providers.filter((card) => card.provider === provider && card.status !== 'signedOut');
  const email = accounts.length > 1 ? accounts.find((card) => card.active)?.email : undefined;
  const resetAt = limitResetAt(windowsNow(usage, provider, useProviderLimits()[provider], useLimitsHeardAt(provider)), now, model);
  const when = resetAt === null ? null : limitTimeParts(resetAt, now, language);
  const name = providerDisplayName(provider, settings);
  return (
    <div className="model-picker__head">
      <span className="model-picker__provider">{email ? `${name} · ${email}` : name}</span>
      {when && <span className="model-picker__limit" data-testid="model-limit">{tr('Limit do {time}', { time: [when.day, when.time].filter(Boolean).join(' ') })}</span>}
    </div>
  );
}

/** What stands in the way of the list, with the one button that helps. */
function PickerNote({ provider, state: { list, isReading }, hasModels }: { provider: ProviderId; state: ReturnType<typeof useModelList>; hasModels: boolean }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const view = useProviderView(provider);
  const obstacle = view ? whyNotReady(view) : null;
  const methods = providerSignInMethods(provider, settings.customProviders);
  const note = (text: string, button: ReactNode) => <div className="model-picker__note" role="status" data-testid="model-note"><span>{text}</span>{button}</div>;

  if (obstacle === 'signedOut' || list?.problem === 'signedOut') {
    // Some lists are known without a sign-in.
    const text = hasModels ? tr('Zaloguj się do {provider}, żeby zacząć.', { provider: providerDisplayName(provider, settings) }) : tr('Zaloguj się, aby wybrać model.');
    return note(text, (
      <Button size="sm" testId="model-sign-in" onClick={(e) => (methods.length > 0 ? startProviderSignIn(e.currentTarget, provider, methods) : openSettings('providers', { provider }))}>{tr('Zaloguj się')}</Button>
    ));
  }
  if (obstacle === 'versionTooOld' || list?.problem === 'tooOld') {
    const update = async () => { if (await startProviderUpdate(provider) === 'running') openSettings('providers', { provider }); };
    return note(tr('{name} wymaga aktualizacji.', { name: providerDisplayName(provider, settings) }), <Button size="sm" testId="model-update" onClick={() => void update()}>{tr('Zaktualizuj')}</Button>);
  }
  if (isReading || list === null || (hasModels && !list.problem)) return null;
  return note(tr('Nie udało się wczytać listy modeli.'), <Button size="sm" testId="model-retry" onClick={() => void readModels(provider, { refresh: true })}>{tr('Spróbuj ponownie')}</Button>);
}

/** Without an account the provider lists its free models only: the sign-in is an offer below them. */
function MoreModels({ provider, models }: { provider: ProviderId; models: readonly ModelInfo[] }) {
  const { tr } = useI18n();
  const view = useProviderView(provider);
  const isDue = worksWithoutAccount(provider) && models.length > 0 && view?.signedIn !== true && models.every((model) => modelLook(provider, model).isFree);
  if (!isDue) return null;
  return (
    <div className="model-picker__note" data-testid="model-more">
      <span>{tr('Po zalogowaniu dojdą płatne modele.')}</span>
      <Button size="sm" variant="ghost" testId="model-more-sign-in" onClick={(e) => startProviderSignIn(e.currentTarget, provider, providerSignInMethods(provider))}>{tr('Zaloguj się')}</Button>
    </div>
  );
}

function Loading() {
  const { tr } = useI18n();
  const [isLong, setLong] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setLong(true), LOADING_WORDS_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <div className="model-picker__loading" data-testid="model-loading">
      {[180, 140, 160].map((width) => <Skeleton key={width} width={width} height={14} />)}
      {isLong && <span className="model-picker__provider" role="status">{tr('Wczytuję modele…')}</span>}
    </div>
  );
}
