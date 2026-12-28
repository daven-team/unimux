// The page of one provider in Settings: the account, the model, the API key and the version, a row each. What few people need is
// behind "Zaawansowane", what is done once in a while in the menu.
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { MessageKey } from '../../../shared/i18n';
import { envAroundKey, goesToGateway } from '../../../shared/providerEnv';
import {
  apiKeyName, hasUpdate, isAbsoluteProgramPath, isCustomOrEndpointKey, providerDisplayName, providerSignInMethods, STATUS_LABEL_KEYS, updatesByOf, worksWithoutAccount,
  type ProviderId, type ProviderView,
} from '../../../shared/providers';
import { PROVIDER_REGISTRY } from '../../../shared/providers.gen';
import { removeOwnProvider, setProviderEnabled, updateProviderPrefs } from '../../../shared/state';
import { offerInstall } from '../actions';
import { hasChat } from '../agent/providerReady';
import { AccountsSettings } from '../components/AccountsSettings';
import { ProviderIcon } from '../components/ProviderIcons';
import { SettingsCard } from '../components/SettingRow';
import { useI18n } from '../i18n';
import { update, useStore } from '../store';
import { Button, Callout, Icon, IconButton, SegmentedControl, toast, useConfirm, type MenuItem } from '../ui';
import { MoreButton } from '../ui/MoreButton';
import { useUsage } from '../usage';
import { ApiKeyRow } from './ApiKeyRow';
import { CustomProviderForm } from './CustomProviderForm';
import { DetailRow } from './DetailRow';
import { DraftField } from './DraftField';
import { EndpointForm } from './EndpointForm';
import { EnvEditor } from './EnvEditor';
import { ProviderModel } from './ModelChoice';
import { startProviderSignIn, tellKeySaved } from './signIn';
import { turnOn } from './turnOn';
import { runningWords, startProviderUpdate } from './updates';
import { useFocusBack } from './useFocusBack';
import type { useOnDisk } from './useProviders';

const NO_SECRETS: readonly string[] = [];
/** `LatestVersion.source` of a program whose newest version nobody publishes. */
const NO_SOURCE = 'none';
const isClaudeOrCodex = (id: ProviderId): id is 'claude' | 'codex' => id === 'claude' || id === 'codex';

/** Why Agent mode refuses the installed version: it is on the blocklist, or older than the oldest one it works with. */
function UpdateRequired({ view, action }: { view: ProviderView; action: ReactNode }) {
  const { tr } = useI18n();
  const minVersion = PROVIDER_REGISTRY.find((d) => d.id === view.id)?.agentMinVersion;
  if (!view.blocked && !minVersion) return null;
  return (
    <Callout tone="danger" actions={action}>
      {view.blocked
        ? tr('Ta wersja jest zablokowana: {reason}. Tryb terminala działa, a tryb agenta wróci po aktualizacji.', { reason: view.blocked.reason })
        : tr('Tryb agenta wymaga wersji {version} lub nowszej. Tryb terminala działa.', { version: minVersion! })}
    </Callout>
  );
}

/** What only few people look for: closed, with how much of it is set. `isOpenFirst`: something in it has to be looked at. */
function Advanced({ id, secrets, isOpenFirst, children }: { id: ProviderId; secrets: number; isOpenFirst: boolean; children: ReactNode }) {
  const { tr } = useI18n();
  const prefs = useStore((st) => st.s.settings.providers?.[id]);
  const [chosen, setChosen] = useState<boolean | null>(null);
  const isOpen = chosen ?? isOpenFirst;
  const bodyId = useId();
  const count = secrets + (prefs?.env?.length ?? 0) + (prefs?.binaryPath ? 1 : 0) + (updatesByOf(id, prefs) === updatesByOf(id, undefined) ? 0 : 1);
  return <>
    <div className="setting-row">
      <Button variant="ghost" className="setting-disclosure" aria-expanded={isOpen} aria-controls={isOpen ? bodyId : undefined} testId="provider-advanced" onClick={() => setChosen(!isOpen)}>
        <Icon name={isOpen ? 'chevron-down' : 'chevron-right'} size={14} />{tr('Zaawansowane')}
      </Button>
      {count > 0 && <span className="setting-value">{tr('ustawiono {count}', { count })}</span>}
    </div>
    {isOpen && <div id={bodyId} className="provider-advanced">{children}</div>}
  </>;
}

/** The account of a provider beyond Claude and Codex. With a key in its row the program does not ask for the account. */
function AccountRow({ view, isAsked, isQuiet, methods, hasKeyRow, isKeySaved, onSignedOut }: {
  view: ProviderView;
  /** Its program answered who is signed in, or could not. */
  isAsked: boolean;
  /** Something else has to be done first. */
  isQuiet: boolean;
  methods: ReturnType<typeof providerSignInMethods>;
  hasKeyRow: boolean;
  isKeySaved: boolean;
  onSignedOut: () => Promise<void>;
}) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const [leaving, setLeaving] = useState(false);
  const { id, displayName: name, signedIn } = view;

  const signOut = async () => {
    const confirmed = await confirm({
      title: tr('Wylogować z {name}?', { name }),
      message: tr('To samo logowanie działa w terminalu, więc {name} wyloguje się także tam.', { name }),
      confirmLabel: tr('Wyloguj'),
      tone: 'danger',
    });
    if (!confirmed) return;
    setLeaving(true);
    const ok = await window.mc.providers.signOut(id).then((answer) => answer.ok, () => false);
    toast(ok ? { tone: 'ok', text: tr('Wylogowano z {name}', { name }) } : { tone: 'danger', text: tr('Nie udało się wylogować z {name}', { name }) });
    await onSignedOut();
    setLeaving(false);
  };

  const isOptional = worksWithoutAccount(id);
  let action: ReactNode = null;
  if (signedIn && !isKeySaved) {
    // Only some programs can be told to sign out.
    if (PROVIDER_REGISTRY.find((d) => d.id === id)?.hasSignOut) action = <Button size="sm" loading={leaving} keepsFocus testId={`provider-signout-${id}`} onClick={() => void signOut()}>{tr('Wyloguj')}</Button>;
  } else if (!isKeySaved) {
    action = <Button size="sm" variant={signedIn === null || isOptional ? 'ghost' : isQuiet ? undefined : 'primary'} testId={`provider-signin-${id}`} onClick={(e) => startProviderSignIn(e.currentTarget, id, methods, undefined, hasKeyRow)}>{tr('Zaloguj się')}</Button>;
  }
  const words = isKeySaved ? tr('Nieużywane') : signedIn ? tr('Zalogowano') : isOptional ? tr('Darmowe modele działają bez konta') : signedIn === false ? tr(STATUS_LABEL_KEYS.signInNeeded) : isAsked ? tr('Stan logowania nieznany') : tr('Sprawdzam…');
  return <DetailRow title={tr('Konto')} testId="provider-account" action={action}>{words}</DetailRow>;
}

/** The account of Claude or Codex while nobody is signed in to it: the saved ones alone do not help. */
function MainAccountRow({ id, isQuiet, saved }: { id: 'claude' | 'codex'; isQuiet: boolean; saved: readonly string[] }) {
  const { tr } = useI18n();
  return (
    <DetailRow title={tr('Konto')} testId="provider-account" note={saved.length > 0 ? tr('Zapisane konta: {emails}', { emails: saved.join(', ') }) : null} action={<Button size="sm" variant={isQuiet ? undefined : 'primary'} testId={`provider-signin-${id}`} onClick={(e) => startProviderSignIn(e.currentTarget, id, [])}>{tr('Zaloguj się')}</Button>}>
      {tr(STATUS_LABEL_KEYS.signInNeeded)}
    </DetailRow>
  );
}

export function ProviderDetail({ view, onDisk, onBack, onChecked }: {
  view: ProviderView;
  /** Whether its program lies on this disk, also while the provider is off (`useOnDisk`). */
  onDisk: ReturnType<typeof useOnDisk>;
  onBack: () => void;
  /** Reads the list again. */
  onChecked: () => Promise<void>;
}) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const { id } = view;
  const prefs = useStore((st) => st.s.settings.providers?.[id]);
  const customs = useStore((st) => st.s.settings.customProviders);
  const endpoints = useStore((st) => st.s.settings.endpoints);
  const custom = customs?.find((c) => c.id === id);
  const endpoint = endpoints?.find((e) => e.id === id);
  const isOwn = isCustomOrEndpointKey(id);
  const { providers: usageCards } = useUsage(isClaudeOrCodex(id));
  const [checking, setChecking] = useState(false);
  /** What the last "Sprawdź" found: a newer version shows by itself. `program`: nobody publishes the versions of this one. */
  const [checked, setChecked] = useState<'newest' | 'unknown' | 'program' | null>(null);
  /** The search found it where the look at the disk did not. */
  const [isFoundHere, setFoundHere] = useState(false);
  const [editing, setEditing] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [updated, setUpdated] = useState<'started' | 'running' | null>(null);
  /** The names of the secrets, null until the vault answered. */
  const [keys, setKeys] = useState<readonly string[] | 'unread' | null>(null);
  /** The environment editor reads the secrets once: another number makes it read them again. */
  const [secretsRead, setSecretsRead] = useState(0);
  const readKeys = useCallback(() => window.mc.providers.secretNames(id).then(setKeys, () => setKeys('unread')), [id]);
  useEffect(() => { void readKeys(); }, [readKeys]);
  /** The sign-in or the secrets changed: the rows follow. */
  const refresh = async () => { await Promise.all([readKeys(), onChecked()]); };
  const refreshAll = async () => { await refresh(); setSecretsRead((n) => n + 1); };
  const signingIn = useStore((st) => st.ui.modal?.kind === 'providerSignIn');
  const wasSigningIn = useRef(false);
  useEffect(() => {
    if (wasSigningIn.current && !signingIn) void refreshAll();
    wasSigningIn.current = signingIn;
  }, [signingIn]); // eslint-disable-line react-hooks/exhaustive-deps

  const isMissing = view.status === 'notInstalled';
  const isInstalling = useStore((st) => st.ui.install?.cli === id);
  const [isTurningOn, setTurningOn] = useState(false);
  /** The search for the program of a provider in use runs. */
  const isSearching = view.enabled && view.status === 'connecting' && !view.version;
  /** Nobody searches for one that is off: the look at the disk tells, but not of a program that only the shell of the user knows. */
  const isElsewhere = !view.enabled && !isOwn && !isFoundHere && !(Array.isArray(onDisk) && onDisk.includes(id));
  const isUnread = isElsewhere && onDisk === null;
  // One turned on for its install stays what it was until the search ends.
  const isUnfound = isMissing || (isElsewhere && !isUnread) || (isSearching && (isTurningOn || isInstalling));
  const isOff = !view.enabled && !isUnfound && !isUnread;
  const isReady = view.enabled && !isUnfound;

  const methods = providerSignInMethods(id, customs);
  const keyName = apiKeyName(id, endpoints);
  const secrets = keys === null || keys === 'unread' ? NO_SECRETS : keys;
  const isKeySaved = keyName !== null && secrets.includes(keyName);
  const hasGateway = goesToGateway(keyName, [...(prefs?.env ?? []), ...secrets.map((name) => ({ name }))]);
  /** Saves the API key, or removes it (null). An error is not told as it came: it could quote the key. */
  const storeKey = async (value: string | null): Promise<boolean> => {
    if (keyName === null) return false;
    const ok = await window.mc.providers.setSecret(id, keyName, value).then((answer) => answer.ok, () => false);
    if (!ok) return false;
    update((s) => {
      const env = s.settings.providers?.[id]?.env ?? [];
      const next = envAroundKey(env, keyName, value !== null, secrets);
      return next.length === env.length ? s : updateProviderPrefs(s, id, { env: next.length ? next : undefined });
    });
    tellKeySaved(id);
    await refresh();
    return true;
  };
  const hasAccount = methods.some((method) => method.kind !== 'apiKey');
  const hasSignIn = isReady && !isClaudeOrCodex(id) && hasAccount;
  const accounts = usageCards.filter((card) => card.provider === id && card.status !== 'signedOut');

  // Only its program knows whether somebody signed in or out in a terminal meanwhile.
  const asked = useRef(false);
  const [isAsked, setAsked] = useState(false);
  useEffect(() => {
    if (!hasSignIn || asked.current) return;
    asked.current = true;
    void window.mc.cliRecheck(id).then(onChecked, () => undefined).then(() => setAsked(true));
  }, [hasSignIn, id]); // eslint-disable-line react-hooks/exhaustive-deps

  const head = useRef<HTMLElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const accountRow = useRef<HTMLDivElement>(null);
  const versionRow = useRef<HTMLDivElement>(null);
  /** The row whose button opened the last window. */
  const acted = useRef(versionRow);
  useFocusBack(() => acted.current.current?.querySelector<HTMLElement>('button:not(:disabled)') ?? back.current);

  const newer = view.newer ? view.latest : undefined;
  /** What an update brings, also while nobody knows the installed version. */
  const next = view.version ? newer : view.latest;
  const canUpdate = isReady && !!view.updatable && view.status !== 'connecting' && view.status !== 'error';

  const check = async () => {
    setChecking(true);
    setChecked(null);
    try {
      const program = (await window.mc.cliRecheck(id))[id]?.state;
      if (isUnfound && program !== 'found') {
        toast(program === 'missing' ? { tone: 'neutral', text: tr('Nadal nie znaleziono: {name}', { name: view.displayName }) } : { tone: 'danger', text: tr('Nie udało się sprawdzić dostawcy.') });
      } else if (!view.enabled) setFoundHere(true);
      else {
        const started = Date.now();
        const newest = (await window.mc.providers.latest(id, true))[id];
        // A lookup that failed leaves the version of an earlier one.
        setChecked(newest?.source === NO_SOURCE ? 'program' : newest?.version && newest.checkedAt >= started ? 'newest' : 'unknown');
      }
      await onChecked();
    } catch {
      toast({ tone: 'danger', text: tr('Nie udało się sprawdzić dostawcy.') });
    }
    setChecking(false);
  };

  const startUpdate = async () => {
    acted.current = versionRow;
    setUpdating(true);
    const result = await startProviderUpdate(id, { from: view.version, to: newer });
    // The note counts the sessions that run now.
    await onChecked();
    setUpdated(result === 'failed' ? null : result);
    setUpdating(false);
  };

  // The button that found it is gone.
  useEffect(() => {
    if (isFoundHere && document.activeElement === document.body) versionRow.current?.querySelector<HTMLElement>('button')?.focus();
  }, [isFoundHere]);

  /** What the settings said before the install turned it on: they say it again when nothing came of it. */
  const beforeInstall = useRef<{ enabled: boolean | undefined } | null>(null);
  const install = async () => {
    acted.current = versionRow;
    beforeInstall.current = view.enabled ? null : { enabled: prefs?.enabled };
    setTurningOn(true);
    await turnOn(view);
    offerInstall(id);
    setTurningOn(false);
  };
  const wasInstalling = useRef(false);
  useEffect(() => {
    const before = beforeInstall.current;
    if (wasInstalling.current && !isInstalling && before) {
      beforeInstall.current = null;
      void window.mc.providers.list().then((views) => {
        if (views.find((v) => v.id === id)?.status === 'notInstalled') update((s) => (s.settings.providers?.[id]?.enabled === before.enabled ? s : updateProviderPrefs(s, id, before)));
      }).catch(() => undefined);
    }
    wasInstalling.current = isInstalling;
  }, [isInstalling, id]);

  const copyDiagnostics = async () => {
    try {
      window.mc.clipboardWrite(await window.mc.providers.diagnostics(id));
      toast({ tone: 'ok', text: tr('Skopiowano') });
    } catch {
      toast({ tone: 'danger', text: tr('Nie udało się odczytać diagnostyki.') });
    }
  };

  /** The secrets go first: the app changes the vault only for providers the settings still list. */
  const remove = async () => {
    const confirmed = await confirm({
      title: tr('Usunąć dostawcę „{name}”?', { name: view.displayName }),
      message: tr('Jego ustawienia i zapisane sekrety też zostaną usunięte. Komórki, które go używają, uruchomią zwykłą powłokę.'),
      confirmLabel: tr('Usuń'),
      tone: 'danger',
    });
    if (!confirmed) return;
    try {
      for (const name of await window.mc.providers.secretNames(id)) {
        if (!(await window.mc.providers.setSecret(id, name, null)).ok) throw new Error('vault');
      }
    } catch {
      toast({ tone: 'danger', text: tr('Nie udało się usunąć sekretów tego dostawcy. Spróbuj ponownie.') });
      return;
    }
    update((s) => removeOwnProvider(s, id));
    onBack();
  };

  const isBusy = view.runningSessions > 0;
  const menu: MenuItem[] = [
    ...(isOwn ? [{ id: 'edit', label: tr('Edytuj'), testId: 'provider-edit', onSelect: () => setEditing(true) }] : []),
    // The app knows the documentation of built-in providers only.
    ...(isOwn ? [] : [{ id: 'docs', label: tr('Instrukcja'), testId: 'provider-docs', onSelect: () => window.mc.cliOpenDocs(id) }]),
    { id: 'diagnostics', label: tr('Kopiuj diagnostykę'), testId: 'provider-diagnostics', onSelect: () => void copyDiagnostics() },
    // Nobody can tell the newest version: the program may know a newer one.
    ...(canUpdate && !view.latest ? [{ id: 'update', label: tr('Zaktualizuj'), testId: `provider-update-${id}`, onSelect: () => void startUpdate() }] : []),
    ...(hasSignIn && view.signedIn && !isKeySaved ? [{ id: 'signin', label: tr('Zaloguj ponownie'), testId: `provider-signin-${id}`, onSelect: () => startProviderSignIn(head.current!.querySelector<HTMLElement>('[aria-haspopup="menu"]')!, id, methods, undefined, keyName !== null) }] : []),
    ...(view.enabled ? [{
      id: 'off', label: tr('Nie używaj'), testId: `provider-off-${id}`, disabled: isBusy,
      description: isBusy ? tr('Zatrzymaj sesje tego dostawcy, aby go wyłączyć.') : undefined,
      onSelect: () => update((s) => setProviderEnabled(s, id, false)),
    }] : []),
    ...(isOwn ? [{ id: 'remove', label: tr('Usuń'), danger: true, testId: 'provider-remove', onSelect: () => void remove() }] : []),
  ];

  const mustUpdate = isReady && view.status === 'updateRequired';
  const updateButton = canUpdate && (next || hasUpdate(view)) && (
    <Button size="sm" variant={mustUpdate || !(hasSignIn || isClaudeOrCodex(id)) || view.signedIn !== false ? 'primary' : undefined} loading={updating} keepsFocus testId={`provider-update-${id}`} onClick={() => void startUpdate()}>
      {next ? tr('Zaktualizuj do {version}', { version: next }) : tr('Zaktualizuj')}
    </Button>
  );

  const checkButton = (label: MessageKey) => <Button size="sm" variant={isUnfound ? 'ghost' : undefined} loading={checking} keepsFocus testId="provider-check" onClick={() => void check()}>{tr(label)}</Button>;
  let versionAction: ReactNode = null;
  if (isUnfound) {
    versionAction = <>
      {checkButton('Sprawdź ponownie')}
      {/* The user's own command has no installer: its address is what can be wrong. */}
      {custom ? <Button size="sm" testId="provider-edit-command" onClick={() => setEditing(true)}>{tr('Edytuj')}</Button>
        : <Button size="sm" variant="primary" testId={`provider-install-${id}`} onClick={() => void install()}>{tr('Zainstaluj')}</Button>}
    </>;
  } else if (isOff) {
    versionAction = <Button size="sm" variant="primary" testId={`provider-use-${id}`} onClick={() => void turnOn(view)}>{tr('Użyj')}</Button>;
  } else if (updateButton && !mustUpdate) versionAction = updateButton;
  else if (!isUnread && !isSearching) versionAction = checkButton('Sprawdź');

  const versionWords = (): string => {
    if (isUnread) return tr('Sprawdzam…');
    if (isUnfound && !isMissing && onDisk === 'unread') return tr('Nie udało się sprawdzić dostawcy.');
    if (isUnfound) return custom ? tr('Nie znaleziono programu') : tr(STATUS_LABEL_KEYS.notInstalled);
    if (isOff) return isOwn ? tr('Wyłączony') : tr('Jest na tym komputerze');
    if (view.status === 'error') return tr(STATUS_LABEL_KEYS.error);
    return view.version ?? (isSearching ? tr(STATUS_LABEL_KEYS.connecting) : custom ? tr('Zainstalowany') : tr('Nieznana'));
  };
  const versionNote = (): string | null => {
    if (!isReady) return null;
    if (updated && (view.programSessions ?? view.runningSessions) > 0) return updated === 'running' ? runningWords(view) : tr('Działające sesje użyją nowej wersji po ponownym uruchomieniu.');
    if (next && !canUpdate) return tr('Najnowsza: {version}', { version: next });
    if (checked === 'newest' && !next && view.version) return tr('To najnowsza wersja');
    if (checked === 'program') return tr('Sprawdzono');
    if (checked === 'unknown' && !next) return tr('Nie udało się sprawdzić, czy jest nowsza');
    return endpoint ? tr('Działa w: {name}', { name: providerDisplayName(endpoint.runsIn, {}) }) : null;
  };

  const closeForm = () => setEditing(false);
  const updatesBy = updatesByOf(id, prefs);

  return (
    <div className="provider-page" data-testid={`provider-detail-${id}`}>
      <header ref={head} className="provider-head">
        <IconButton ref={back} icon="arrow-left" label={tr('Wróć do listy dostawców')} autoFocus testId="provider-back" onClick={onBack} />
        <ProviderIcon provider={id} size={24} />
        <h2 className="provider-head__name">{view.displayName}</h2>
        <MoreButton items={menu} testId="provider-more" />
      </header>
      {mustUpdate && <UpdateRequired view={view} action={updateButton || null} />}
      <SettingsCard>
        {isReady && isClaudeOrCodex(id) && <div ref={accountRow} onClickCapture={() => { acted.current = accountRow; }}>
          {view.signedIn === false ? <MainAccountRow id={id} isQuiet={mustUpdate} saved={accounts.filter((card) => !card.active).map((card) => card.email || view.displayName)} /> : <AccountsSettings provider={id} />}
        </div>}
        {hasSignIn && <div ref={accountRow} onClickCapture={() => { acted.current = accountRow; }}>
          <AccountRow view={view} isAsked={isAsked} isQuiet={mustUpdate} methods={methods} hasKeyRow={keyName !== null} isKeySaved={isKeySaved} onSignedOut={refreshAll} />
        </div>}
        {isReady && hasChat(id) && <DetailRow title={tr('Model')} testId="provider-model-row"><ProviderModel id={id} testId="provider-model" /></DetailRow>}
        {isReady && keyName !== null && <ApiKeyRow isSaved={keys === null || keys === 'unread' ? keys : isKeySaved} hasAccount={hasAccount || isClaudeOrCodex(id)} hasGateway={hasGateway} onStore={async (value) => {
          const ok = await storeKey(value);
          if (ok) setSecretsRead((n) => n + 1);
          return ok;
        }} />}
        <DetailRow ref={versionRow} title={custom ? tr('Program') : tr('Wersja')} testId="provider-version" note={versionNote()} action={versionAction}>{versionWords()}</DetailRow>
        <Advanced id={id} secrets={secrets.filter((name) => name !== keyName).length} isOpenFirst={isMissing && !!prefs?.binaryPath}>
          <section className="provider-advanced__part">
            <h3 className="provider-advanced__title">{tr('Środowisko')}</h3>
            <EnvEditor key={`${id} ${endpoint?.secretEnv.join(' ')} ${secretsRead}`} id={id} keyName={keyName} isKeySaved={isKeySaved} onRemoveKey={() => storeKey(null)} secretNames={endpoint?.secretEnv.slice(1) ?? NO_SECRETS} onSecretsChanged={() => void refresh()} />
          </section>
          {/* A custom command names its program itself and unimux never updates it. */}
          {!custom && <>
            <DraftField
              label={tr('Ścieżka programu')}
              hint={tr('Puste pole: unimux sam znajduje program.')}
              error={tr('Podaj pełną ścieżkę do programu')}
              saved={prefs?.binaryPath}
              parse={(path) => (isAbsoluteProgramPath(path, window.mc.platform) ? path : undefined)}
              onSave={(path) => update((s) => updateProviderPrefs(s, id, { binaryPath: path }))}
              testId="provider-binary-path"
            />
            <div className="provider-advanced__part">
              <span className="provider-advanced__title">{tr('Kto aktualizuje program')}</span>
              <SegmentedControl
                value={updatesBy}
                ariaLabel={tr('Kto aktualizuje program')}
                options={[{ value: 'cli', label: tr('Sam program'), testId: 'provider-updates-cli' }, { value: 'unimux', label: 'unimux', testId: 'provider-updates-unimux' }]}
                onChange={(next) => update((s) => updateProviderPrefs(s, id, { updatesBy: next }))}
              />
            </div>
          </>}
        </Advanced>
      </SettingsCard>
      {editing && custom ? <CustomProviderForm provider={custom} onSaved={closeForm} onClose={closeForm} /> : null}
      {editing && endpoint ? <EndpointForm endpoint={endpoint} onSaved={closeForm} onClose={closeForm} /> : null}
    </div>
  );
}
