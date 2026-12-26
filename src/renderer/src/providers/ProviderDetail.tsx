// The detail page of one provider in Settings > Dostawcy (1.3.0, plan 04): its status, accounts, models, environment, who
// updates it, its program path and diagnostics; the user's own commands and endpoints can also be edited and removed.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { ModelInfo, ModelList } from '../../../shared/chat';
import {
  hasUpdate, isAbsoluteProgramPath, normalizeDefaultModel, providerDisplayName, providerProgram, providerSignInMethods, statusBadge, updatesByOf,
  type ProviderId, type ProviderView,
} from '../../../shared/providers';
import { PROVIDER_REGISTRY } from '../../../shared/providers.gen';
import { removeOwnProvider, updateProviderPrefs } from '../../../shared/state';
import { offerInstall } from '../actions';
import { AccountsSettings } from '../components/AccountsSettings';
import { ProviderIcon } from '../components/ProviderIcons';
import { useI18n } from '../i18n';
import { update, useStore } from '../store';
import { Badge, Button, Callout, Card, Checkbox, Field, IconButton, SegmentedControl, Select, toast, useConfirm } from '../ui';
import { CustomProviderForm } from './CustomProviderForm';
import { DraftField } from './DraftField';
import { EndpointForm } from './EndpointForm';
import { EnvEditor } from './EnvEditor';
import { startProviderSignIn } from './signIn';
import { startProviderUpdate } from './updates';

const NO_SECRETS: readonly string[] = [];

/** The name under which Claude lists "no choice": it is no model, and the list has an entry of its own for that. */
const NO_CHOICE = 'default';

/** The models the provider reported, once Agent mode can list them (plan 05 adds `mc.chat`); null = no list. */
function useModels(id: ProviderId, wanted: boolean): ModelInfo[] | null {
  const [models, setModels] = useState<ModelInfo[] | null>(null);
  useEffect(() => {
    let alive = true;
    const chat = (window.mc as { chat?: { models?(id: ProviderId): Promise<ModelList> } }).chat;
    if (wanted) void chat?.models?.(id).then(({ models: all }) => {
      const list = all.filter((m) => m.id !== NO_CHOICE);
      if (alive) setModels(list.length ? list : null);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [id, wanted]);
  return models;
}

function ModelsCard({ view }: { view: ProviderView }) {
  const { tr } = useI18n();
  const prefs = useStore((st) => st.s.settings.providers?.[view.id]);
  const models = useModels(view.id, view.enabled);
  const saved = prefs?.defaultModel;
  const hidden = prefs?.hiddenModels ?? [];
  const setModel = (defaultModel: string | undefined) => update((s) => updateProviderPrefs(s, view.id, { defaultModel }));
  const show = (model: string, visible: boolean) => update((s) => {
    const rest = (s.settings.providers?.[view.id]?.hiddenModels ?? []).filter((m) => m !== model);
    const next = visible ? rest : [...rest, model];
    return updateProviderPrefs(s, view.id, { hiddenModels: next.length ? next : undefined });
  });
  if (!models) {
    return (
      <Card title={tr('Modele')}>
        <DraftField
          label={tr('Domyślny model')}
          error={tr('Nieprawidłowa nazwa modelu')}
          saved={saved}
          placeholder={tr('Domyślny model dostawcy')}
          parse={normalizeDefaultModel}
          onSave={setModel}
          testId="provider-model"
        />
      </Card>
    );
  }
  const offered = models.filter((m) => m.id === saved || !hidden.includes(m.id));
  return (
    <Card title={tr('Modele')}>
      <div className="providers-form">
        <Field label={tr('Domyślny model')}>
          <Select value={saved ?? ''} testId="provider-model" onChange={(e) => setModel(e.target.value || undefined)}>
            <option value="">{tr('Domyślny model dostawcy')}</option>
            {saved && !models.some((m) => m.id === saved) && <option value={saved}>{saved}</option>}
            {offered.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </Select>
        </Field>
        <div className="providers-choice" role="group" aria-label={tr('Widoczne modele')}>
          <span className="providers-choice-label">{tr('Widoczne modele')}</span>
          <div className="providers-models">
            {models.map((m) => <Checkbox key={m.id} checked={!hidden.includes(m.id)} label={m.label} onChange={(on) => show(m.id, on)} />)}
          </div>
          <span className="providers-note">{tr('Odznaczone modele nie pokazują się na listach wyboru.')}</span>
        </div>
      </div>
    </Card>
  );
}

/** Why Agent mode refuses the installed version: it is on the blocklist, or older than the oldest one it works with. */
function UpdateRequired({ view }: { view: ProviderView }) {
  const { tr } = useI18n();
  if (view.status !== 'updateRequired') return null;
  const minVersion = PROVIDER_REGISTRY.find((d) => d.id === view.id)?.agentMinVersion;
  if (view.blocked) {
    return <Callout tone="danger">{tr('Ta wersja jest zablokowana: {reason}. Tryb terminala działa, a tryb agenta wróci po aktualizacji.', { reason: view.blocked.reason })}</Callout>;
  }
  return minVersion ? <Callout tone="danger">{tr('Tryb agenta wymaga wersji {version} lub nowszej. Tryb terminala działa.', { version: minVersion })}</Callout> : null;
}

/** What the last "Aktualizuj" of this page means for the sessions that run. */
function UpdateNote({ view, update }: { view: ProviderView; update: 'started' | 'running' | null }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  // Sessions of other providers that run the same program count too: they are named by the program.
  const count = view.programSessions ?? view.runningSessions;
  const name = view.programSessions === undefined ? view.displayName : providerProgram(view.id, settings).name;
  if (!update || count === 0) return null;
  if (update === 'started') return <Callout tone="info">{tr('Działające sesje użyją nowej wersji po ponownym uruchomieniu.')}</Callout>;
  return <Callout tone="warning">{tr('Zatrzymaj działające sesje {name} ({count}), aby zaktualizować.', { count, name })}</Callout>;
}

function UpdatesCard({ id }: { id: ProviderId }) {
  const { tr } = useI18n();
  const prefs = useStore((st) => st.s.settings.providers?.[id]);
  const updatesBy = updatesByOf(id, prefs);
  return (
    <Card title={tr('Aktualizacje')}>
      <div className="providers-choice">
        <SegmentedControl
          value={updatesBy}
          ariaLabel={tr('Kto aktualizuje program')}
          options={[{ value: 'cli', label: tr('Przez CLI'), testId: 'provider-updates-cli' }, { value: 'unimux', label: tr('Przez unimux'), testId: 'provider-updates-unimux' }]}
          onChange={(next) => update((s) => updateProviderPrefs(s, id, { updatesBy: next }))}
        />
        <span className="providers-note">{tr(updatesBy === 'cli' ? 'Program aktualizuje się sam.' : 'Program nie aktualizuje się sam. Nowe wersje instalujesz w unimux.')}</span>
      </div>
    </Card>
  );
}

/** The sign-in and sign-out buttons; `keys`: the names of the secrets the vault has for the provider. */
function SignInButtons({ view, keys, onSignedOut }: { view: ProviderView; keys: readonly string[]; onSignedOut: () => Promise<void> }) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const { id, displayName: name } = view;
  const methods = providerSignInMethods(id, useStore((st) => st.s.settings.customProviders));
  const [leaving, setLeaving] = useState(false);
  if (!view.enabled || view.status === 'notInstalled' || view.status === 'error') return null;
  // Claude and Codex: the accounts below sign in and out.
  const accounts = methods.some((m) => m.kind === 'external');
  const command = !!PROVIDER_REGISTRY.find((d) => d.id === id)?.hasSignOut;
  const canLeave = command ? view.signedIn !== false : methods.some((m) => m.keyEnv !== null && keys.includes(m.keyEnv));

  const signOut = async () => {
    const confirmed = await confirm({
      title: tr('Wylogować z {name}?', { name }),
      message: command ? tr('To samo logowanie działa w terminalu, więc {name} wyloguje się także tam.', { name }) : tr('Zapisany klucz API zostanie usunięty.'),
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

  return <>
    {methods.length > 0 && !(accounts && view.signedIn !== false) && (
      <Button size="sm" variant={view.signedIn === false ? 'primary' : undefined} testId={`provider-signin-${id}`} onClick={(e) => startProviderSignIn(e.currentTarget, id, methods)}>
        {tr(view.signedIn ? 'Zaloguj ponownie' : 'Zaloguj')}
      </Button>
    )}
    {canLeave && <Button size="sm" loading={leaving} testId={`provider-signout-${id}`} onClick={() => void signOut()}>{tr('Wyloguj')}</Button>}
  </>;
}

export function ProviderDetail({ view, onBack, onChecked }: {
  view: ProviderView;
  onBack: () => void;
  /** "Sprawdź teraz" finished: the list is read again. */
  onChecked: () => Promise<void>;
}) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const { id } = view;
  const binaryPath = useStore((st) => st.s.settings.providers?.[id]?.binaryPath);
  const customs = useStore((st) => st.s.settings.customProviders);
  const custom = customs?.find((c) => c.id === id);
  const endpoint = useStore((st) => st.s.settings.endpoints?.find((e) => e.id === id));
  const [checking, setChecking] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [updated, setUpdated] = useState<'started' | 'running' | null>(null);
  const own = !!custom || !!endpoint;
  const [keys, setKeys] = useState<readonly string[]>(NO_SECRETS);
  /** The environment editor reads the secrets once: another number makes it read them again. */
  const [secretsRead, setSecretsRead] = useState(0);
  const readKeys = useCallback(() => window.mc.providers.secretNames(id).then(setKeys, () => undefined), [id]);
  useEffect(() => { void readKeys(); }, [readKeys]);
  /** The sign-in or the secrets changed: the buttons and the row follow. */
  const refresh = async () => { await Promise.all([readKeys(), onChecked()]); };
  const refreshAll = async () => { await refresh(); setSecretsRead((n) => n + 1); };
  const signingIn = useStore((st) => st.ui.modal?.kind === 'providerSignIn');
  const wasSigningIn = useRef(false);
  useEffect(() => {
    if (wasSigningIn.current && !signingIn) void refreshAll();
    wasSigningIn.current = signingIn;
  }, [signingIn]); // eslint-disable-line react-hooks/exhaustive-deps
  // "Aktualizuj" was busy when its window opened, so that window has nothing to give the keyboard back to.
  const updateButton = useRef<HTMLButtonElement>(null);
  const windowOpen = useStore((st) => st.ui.install?.cli === id);
  const hadWindow = useRef(false);
  useEffect(() => {
    if (hadWindow.current && !windowOpen && document.activeElement === document.body) updateButton.current?.focus();
    hadWindow.current = windowOpen;
  }, [windowOpen]);
  const badge = statusBadge(view, customs);
  const newer = view.newer ? view.latest : undefined;
  /** The newest version, also while nobody knows the installed one. */
  const newest = view.version ? newer : view.latest;
  const installed = view.enabled && !!view.updatable && view.status !== 'notInstalled' && view.status !== 'connecting' && view.status !== 'error';

  const check = async () => {
    setChecking(true);
    try {
      await window.mc.cliRecheck(id);
      // Looks the newest version up in the background; the list is read again when it changed.
      void window.mc.providers.latest(id, true).catch(() => undefined);
      await onChecked();
    } catch {
      toast({ tone: 'danger', text: tr('Nie udało się sprawdzić dostawcy.') });
    }
    setChecking(false);
  };

  const startUpdate = async () => {
    setUpdating(true);
    const result = await startProviderUpdate(id, { from: view.version, to: newer });
    // The note counts the sessions that run now.
    await onChecked();
    setUpdated(result === 'failed' ? null : result);
    setUpdating(false);
  };

  const copyDiagnostics = async () => {
    try {
      window.mc.clipboardWrite(await window.mc.providers.diagnostics(id));
      toast({ tone: 'ok', text: tr('Skopiowano diagnostykę') });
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
    setRemoving(true);
    try {
      for (const name of await window.mc.providers.secretNames(id)) {
        if (!(await window.mc.providers.setSecret(id, name, null)).ok) throw new Error('vault');
      }
    } catch {
      toast({ tone: 'danger', text: tr('Nie udało się usunąć sekretów tego dostawcy. Spróbuj ponownie.') });
      setRemoving(false);
      return;
    }
    update((s) => removeOwnProvider(s, id));
    onBack();
  };

  let ownActions: ReactNode = null;
  if (own) {
    ownActions = <>
      <Button size="sm" icon="edit" testId="provider-edit" onClick={() => setEditing(true)}>{tr('Edytuj')}</Button>
      <Button size="sm" variant="danger" icon="trash" loading={removing} testId="provider-remove" onClick={() => void remove()}>{tr('Usuń')}</Button>
    </>;
  }
  const closeForm = () => setEditing(false);

  return (
    <div className="providers-page" data-testid={`provider-detail-${id}`}>
      <header className="providers-detail-head">
        <IconButton icon="arrow-left" label={tr('Wróć do listy dostawców')} autoFocus testId="provider-back" onClick={onBack} />
        <ProviderIcon provider={id} size={24} />
        <h3 className="providers-detail-name">{view.displayName}</h3>
        <Badge tone={badge.tone}>{tr(badge.label)}</Badge>
        {view.version ? <span className="providers-version">{view.version}</span> : null}
        {newest ? <span className="providers-version">{tr('Najnowsza: {version}', { version: newest })}</span> : null}
        {endpoint ? <span className="providers-version">{tr('Działa w: {name}', { name: providerDisplayName(endpoint.runsIn, {}) })}</span> : null}
        <div className="providers-actions providers-detail-actions">
          {/* The user's own command has no installer. */}
          {view.status === 'notInstalled' && !custom && <Button size="sm" variant="primary" icon="download" testId={`provider-install-${id}`} onClick={() => offerInstall(id)}>{tr('Zainstaluj')}</Button>}
          {!endpoint && <SignInButtons view={view} keys={keys} onSignedOut={refreshAll} />}
          {installed && <Button ref={updateButton} size="sm" variant={newer || hasUpdate(view) ? 'primary' : undefined} icon="download" loading={updating} testId={`provider-update-${id}`} onClick={() => void startUpdate()}>{tr('Aktualizuj')}</Button>}
          <Button size="sm" icon="refresh" loading={checking} disabled={!view.enabled && view.status !== 'notInstalled'} testId="provider-check" onClick={() => void check()}>{tr('Sprawdź teraz')}</Button>
          {/* The app knows the documentation of built-in providers only. */}
          {own ? ownActions : <Button size="sm" variant="ghost" icon="external" testId="provider-docs" onClick={() => window.mc.cliOpenDocs(id)}>{tr('Instrukcja')}</Button>}
        </div>
      </header>
      <UpdateRequired view={view} />
      <UpdateNote view={view} update={updated} />
      {(id === 'claude' || id === 'codex') && <AccountsSettings provider={id} />}
      {/* An endpoint has one model, a part of its own settings ("Edytuj"). */}
      {!endpoint && <ModelsCard view={view} />}
      <Card title={tr('Środowisko')}>
        <EnvEditor key={`${id} ${endpoint?.secretEnv.join(' ')} ${secretsRead}`} id={id} secretNames={endpoint?.secretEnv ?? NO_SECRETS} onSecretsChanged={() => void refresh()} />
      </Card>
      {/* A custom command names its program itself and unimux never updates it. */}
      {!custom && <>
        <UpdatesCard id={id} />
        <Card>
          <DraftField
            label={tr('Ścieżka programu')}
            hint={tr('Puste pole: unimux sam znajduje program.')}
            error={tr('Podaj pełną ścieżkę do programu')}
            saved={binaryPath}
            parse={(path) => (isAbsoluteProgramPath(path, window.mc.platform) ? path : undefined)}
            onSave={(path) => update((s) => updateProviderPrefs(s, id, { binaryPath: path }))}
            testId="provider-binary-path"
          />
        </Card>
      </>}
      <div className="providers-actions">
        <Button icon="copy" testId="provider-diagnostics" onClick={() => void copyDiagnostics()}>{tr('Kopiuj diagnostykę')}</Button>
      </div>
      {editing && custom ? <CustomProviderForm provider={custom} onSaved={closeForm} onClose={closeForm} /> : null}
      {editing && endpoint ? <EndpointForm endpoint={endpoint} onSaved={closeForm} onClose={closeForm} /> : null}
    </div>
  );
}
