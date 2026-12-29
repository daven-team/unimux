// Settings > Dostawcy i konta: what new chats start with, the providers in use with at most one button each, and those that can
// be added. A click opens the page of one.
import { useEffect, useId, useRef, useState, type Ref } from 'react';
import {
  groupProviders, hasUpdate, isCustomOrEndpointKey, providerDisplayName, providerSignInMethods, STATUS_LABEL_KEYS,
  type ProviderId, type ProviderView,
} from '../../../shared/providers';
import { ensureProviderProfile } from '../../../shared/profiles';
import { updateSettings } from '../../../shared/state';
import { offerInstall } from '../actions';
import { hasChat, noteProviderViews, usualProvider } from '../agent/providerReady';
import { ProviderIcon } from '../components/ProviderIcons';
import { SettingLink, SettingRow, SettingsCard } from '../components/SettingRow';
import { useFeature } from '../features';
import { useI18n } from '../i18n';
import { update, useStore } from '../store';
import { Button, Card, EmptyState, Icon, IconButton, Item, ItemButton, PanelList, SearchField, Select, Skeleton, toast } from '../ui';
import { useUsage } from '../usage';
import { CustomProviderForm } from './CustomProviderForm';
import { EndpointForm } from './EndpointForm';
import { ProviderModel } from './ModelChoice';
import { ProviderDetail } from './ProviderDetail';
import { startProviderSignIn } from './signIn';
import { turnOn } from './turnOn';
import { runningWords, startProviderUpdate, useUpdateAll } from './updates';
import { useFocusBack } from './useFocusBack';
import { useOnDisk, useProviders } from './useProviders';
import './providers.css';

/** The `data-settings-row` and test id of one searchable row (settings/registry.ts). */
const settingsRow = (id: string) => ({ 'data-settings-row': `providers.${id}`, 'data-testid': `settings-row-providers.${id}` });

/** With fewer to add nobody needs a search. */
const SEARCH_FROM = 5;

/** What new agents, chats and cells start with: the provider, and the model of its chats. `inUse` is empty until the list is read. */
function DefaultRow({ inUse }: { inUse: readonly ProviderView[] }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  // Absent = Claude (Settings.defaultProvider).
  const chosen = settings.defaultProvider ?? 'claude';
  const used = usualProvider(inUse, chosen);
  const isInUse = (id: ProviderId) => inUse.some((view) => view.id === id);
  // One that was turned off or is gone decides nothing any more.
  const shown = !inUse.length || isInUse(chosen) ? chosen : isInUse(used) ? used : null;
  const title = tr('Nowi agenci, czaty i komórki');
  const name = shown === null ? tr('Wybierz dostawcę') : providerDisplayName(shown, settings);
  // New cells start with the first profile of the default provider, so choosing one makes sure it has a profile.
  const choose = (id: ProviderId) => { if (id && id !== settings.defaultProvider) update((s) => updateSettings(ensureProviderProfile(s, id), { defaultProvider: id })); };
  return (
    <SettingRow rowId="default" title={title} htmlFor="settings-default-provider" hint={isInUse(used) && used !== shown ? tr('Nowi agenci i czaty zaczynają teraz od: {name}', { name: providerDisplayName(used, settings) }) : undefined}>
      <Select id="settings-default-provider" aria-label={`${title}: ${name}`} value={shown ?? ''} testId="provider-default" onChange={(e) => choose(e.target.value)}>
        {(shown === null || !isInUse(shown)) && <option value={shown ?? ''}>{name}</option>}
        {inUse.map(({ id, displayName }) => <option key={id} value={id}>{displayName}</option>)}
      </Select>
      {shown !== null && hasChat(shown) && <ProviderModel key={shown} id={shown} owner={`${title}: ${name}`} testId="provider-default-model" />}
    </SettingRow>
  );
}

/** A provider in use: quiet while all is well, else what is to be done and the one button for it. */
function ProviderRow({ view, email, onOpen, onAct, onChecked, openRef }: { view: ProviderView; email?: string; onOpen: () => void; /** Its button opens a window. */ onAct: () => void; onChecked: () => Promise<void>; openRef?: Ref<HTMLButtonElement> }) {
  const { tr } = useI18n();
  const customs = useStore((st) => st.s.settings.customProviders);
  const [isStarting, setStarting] = useState(false);
  const { id, status } = view;
  const methods = providerSignInMethods(id, customs);

  const startUpdate = async () => {
    onAct();
    setStarting(true);
    if (await startProviderUpdate(id, { from: view.version, to: view.newer ? view.latest : undefined }) === 'running') toast({ tone: 'neutral', text: runningWords(view) });
    setStarting(false);
  };

  const check = async () => {
    setStarting(true);
    try {
      await window.mc.cliRecheck(id);
      await onChecked();
    } catch {
      toast({ tone: 'danger', text: tr('Nie udało się sprawdzić dostawcy.') });
    }
    setStarting(false);
  };

  let words = email;
  let action = null;
  /** The words of a button are the same in every row: whose it is has to be heard. */
  const nameOf = (label: string) => `${label}: ${view.displayName}`;
  if (status === 'notInstalled') {
    const isCustom = id.startsWith('custom-');
    words = isCustom ? tr('Nie znaleziono programu') : tr(STATUS_LABEL_KEYS[status]);
    if (!isCustom) action = <Button aria-label={nameOf(tr('Zainstaluj'))} testId={`provider-install-${id}`} onClick={() => { onAct(); offerInstall(id); }}>{tr('Zainstaluj')}</Button>;
  } else if (status === 'signInNeeded') {
    words = tr(STATUS_LABEL_KEYS[status]);
    if (methods.length || !isCustomOrEndpointKey(id)) action = <Button aria-label={nameOf(tr('Zaloguj się'))} testId={`provider-signin-${id}`} onClick={(e) => { onAct(); startProviderSignIn(e.currentTarget, id, methods); }}>{tr('Zaloguj się')}</Button>;
  } else if (hasUpdate(view)) {
    words = tr(STATUS_LABEL_KEYS[status]);
    if (view.updatable) action = <Button aria-label={nameOf(tr('Zaktualizuj'))} loading={isStarting} keepsFocus testId={`provider-update-${id}`} onClick={() => void startUpdate()}>{tr('Zaktualizuj')}</Button>;
  } else if (status === 'connecting') words = tr(STATUS_LABEL_KEYS[status]);
  else if (status === 'error') {
    words = tr(STATUS_LABEL_KEYS[status]);
    action = <Button aria-label={nameOf(tr('Sprawdź'))} loading={isStarting} keepsFocus testId={`provider-check-${id}`} onClick={() => void check()}>{tr('Sprawdź')}</Button>;
  }

  return (
    <Item
      density="setting"
      keepsActions
      testId={`provider-row-${id}`}
      media={<ProviderIcon provider={id} size={20} />}
      title={view.displayName}
      description={words}
      actions={<>
        {action}
        <IconButton ref={openRef} icon="chevron-right" label={nameOf(tr('Szczegóły'))} testId={`provider-open-${id}`} onClick={onOpen} />
      </>}
      onClick={onOpen}
    />
  );
}

/** A provider that can be added: the click opens its page, and one that is on this disk is used at once. */
function ProviderToAdd({ view, isHere, onOpen, onUse, openRef }: { view: ProviderView; isHere: boolean; onOpen: () => void; onUse: () => void; openRef?: Ref<HTMLButtonElement> }) {
  const { tr } = useI18n();
  return (
    <Item
      density="setting"
      keepsActions
      testId={`provider-row-${view.id}`}
      media={<ProviderIcon provider={view.id} size={20} />}
      title={view.displayName}
      actions={<>
        {isHere && <Button aria-label={`${tr('Użyj')}: ${view.displayName}`} testId={`provider-use-${view.id}`} onClick={onUse}>{tr('Użyj')}</Button>}
        <IconButton ref={openRef} icon="chevron-right" label={`${tr('Szczegóły')}: ${view.displayName}`} testId={`provider-open-${view.id}`} onClick={onOpen} />
      </>}
      onClick={onOpen}
    />
  );
}

/** A provider that was just added, until the app lists it. */
const addedView = (id: ProviderId, displayName: string): ProviderView =>
  ({ id, displayName, status: 'connecting', enabled: true, signedIn: null, agentReady: false, installMethods: [], runningSessions: 0 });

/** The deep link followed last: this section mounts again on every visit, and a link counts once. */
let followedLink = 0;

export default function ProvidersSection() {
  const { tr } = useI18n();
  const { views, loading, failed, refresh } = useProviders();
  const onDisk = useOnDisk();
  const { providers: usageCards } = useUsage();
  const customs = useStore((st) => st.s.settings.customProviders);
  const endpoints = useStore((st) => st.s.settings.endpoints);
  // The user's own commands and endpoints run only with the providers feature, like every provider beyond Claude and Codex.
  const ownOn = useFeature('providers');
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState<'custom' | 'endpoint' | null>(null);
  /** The provider whose page is open, and the one that has the keyboard when the list is back. */
  const [opened, setOpened] = useState<ProviderId | null>(null);
  const [returnTo, setReturnTo] = useState<{ id: ProviderId | null }>({ id: null });
  const returnRef = useRef<HTMLButtonElement>(null);
  // Back from a page the focus returns to the row it was opened from, and "Użyj" takes it to the row that came. Only then,
  // never when that row mounts again for another reason (a search).
  useEffect(() => { if (opened === null) returnRef.current?.focus(); }, [opened, returnTo]);
  // The button of a row that opened a window may be gone after it; the row is still there.
  const acted = useRef<ProviderId | null>(null);
  const root = useRef<HTMLDivElement>(null);
  useFocusBack(() => (acted.current ? root.current?.querySelector<HTMLElement>(`[data-testid="provider-open-${acted.current}"]`) : null));
  // The picker of the models reads the providers from here too.
  useEffect(() => { if (views.length) noteProviderViews(views); }, [views]);
  // A deep link opens the page of its provider; one to a row of this section leaves it.
  const link = useStore((st) => st.ui.settingsSection);
  useEffect(() => {
    if (!link || link.seq === followedLink) return;
    followedLink = link.seq;
    setOpened(link.provider ?? null);
    setReturnTo({ id: link.provider ?? null });
  }, [link]);
  const updateAll = useUpdateAll(views);
  const [startingAll, setStartingAll] = useState(false);
  const startAll = async () => {
    setStartingAll(true);
    await updateAll();
    setStartingAll(false);
  };
  const headingId = useId();
  const searched = query.trim();
  const found = Array.isArray(onDisk) ? onDisk : [];
  const { inUse, toAdd } = groupProviders(views, found, query);
  const canSearch = views.filter((view) => !view.enabled).length >= SEARCH_FROM;
  const open = (id: ProviderId) => { setAdding(null); setOpened(id); setReturnTo({ id }); };
  const use = (view: ProviderView) => { void turnOn(view); setReturnTo({ id: view.id }); };
  const refOf = (id: ProviderId) => (id === returnTo.id ? returnRef : undefined);

  const added = [...(customs ?? []), ...(endpoints ?? [])].find((own) => own.id === opened);
  const shown = views.find((view) => view.id === opened) ?? (added && addedView(added.id, added.name));
  if (shown) return <ProviderDetail key={shown.id} view={shown} onDisk={onDisk} onBack={() => setOpened(null)} onChecked={refresh} />;

  const inUseBody = () => {
    if (loading) return <Card><div className="providers-loading">{[0, 1, 2].map((i) => <Skeleton key={i} height={28} />)}</div></Card>;
    if (failed && !views.length) {
      return <EmptyState icon="plug" title={tr('Nie udało się wczytać dostawców.')} actions={<Button onClick={() => void refresh()}>{tr('Spróbuj ponownie')}</Button>} />;
    }
    if (!inUse.length) return <EmptyState icon="plug" title={tr('Nie ma tu jeszcze żadnego dostawcy')} />;
    return (
      <Card padding="rows">
        <PanelList ariaLabel={tr('Twoi dostawcy')}>
          {inUse.map((view) => (
            <ProviderRow
              key={view.id}
              view={view}
              email={usageCards.find((card) => card.provider === view.id && card.active && card.status !== 'signedOut')?.email}
              onOpen={() => open(view.id)}
              onAct={() => { acted.current = view.id; }}
              onChecked={refresh}
              openRef={refOf(view.id)}
            />
          ))}
        </PanelList>
      </Card>
    );
  };

  return (
    <div ref={root} className="providers-page">
      {(loading || inUse.length > 0) && <SettingsCard><DefaultRow inUse={inUse} /></SettingsCard>}
      <section className="providers-group" aria-labelledby={`${headingId}-connected`} {...settingsRow('connected')}>
        <div className="providers-head">
          <h3 id={`${headingId}-connected`} className="settings-group-title">{tr('Twoi dostawcy')}</h3>
          {inUse.filter(hasUpdate).length > 1 && <Button loading={startingAll} keepsFocus testId="provider-update-all" onClick={() => void startAll()}>{tr('Zaktualizuj wszystkie')}</Button>}
        </div>
        {inUseBody()}
      </section>
      {!loading && (
        <section className="providers-group" aria-labelledby={`${headingId}-others`} {...settingsRow('others')}>
          <div className="providers-head">
            <h3 id={`${headingId}-others`} className="settings-group-title">{tr('Dodaj dostawcę')}</h3>
            {canSearch && <SearchField className="providers-search" value={query} placeholder={tr('Szukaj')} aria-label={tr('Szukaj dostawcy')} testId="provider-search" onChange={setQuery} />}
          </div>
          {!toAdd.length && searched !== '' && <p className="providers-note" role="status">{tr('Brak wyników dla „{query}”', { query: searched })}</p>}
          {(toAdd.length > 0 || ownOn) && (
            <Card padding="rows">
              {toAdd.length > 0 && (
                <PanelList ariaLabel={tr('Dodaj dostawcę')}>
                  {toAdd.map((view) => (
                    <ProviderToAdd key={view.id} view={view} isHere={found.includes(view.id) || isCustomOrEndpointKey(view.id)} onOpen={() => open(view.id)} onUse={() => use(view)} openRef={refOf(view.id)} />
                  ))}
                </PanelList>
              )}
              {ownOn && (
                <div className="ui-card__rows" {...settingsRow('custom')}>
                  <ItemButton media={<Icon name="plus" size={20} />} title={tr('Własne polecenie')} iconRight={null} testId="provider-add-custom" onClick={() => setAdding('custom')} />
                  <ItemButton media={<Icon name="plus" size={20} />} title={tr('Własny adres API')} iconRight={null} testId="provider-add-endpoint" onClick={() => setAdding('endpoint')} />
                </div>
              )}
            </Card>
          )}
        </section>
      )}
      <SettingsCard><SettingLink rowId="accounts" title={tr('Konta i limity')} page="accounts" /></SettingsCard>
      {adding === 'custom' && <CustomProviderForm onSaved={open} onClose={() => setAdding(null)} />}
      {adding === 'endpoint' && <EndpointForm onSaved={open} onClose={() => setAdding(null)} />}
    </div>
  );
}
