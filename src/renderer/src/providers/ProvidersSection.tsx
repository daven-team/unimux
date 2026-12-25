// Settings > Dostawcy (1.3.0, plan 04): the default provider, the connected providers and all the others, each with its
// status, version and on/off switch.
import { useEffect, useId, useRef, useState, type Ref } from 'react';
import {
  groupProviders, hasUpdate, normalizeDefaultModel, providerDisplayName, statusBadge,
  type ProviderId, type ProviderNameSource, type ProviderView,
} from '../../../shared/providers';
import { ensureProviderProfile } from '../../../shared/profiles';
import { setProviderEnabled, updateSettings } from '../../../shared/state';
import { AccountsSettings } from '../components/AccountsSettings';
import { ProviderIcon } from '../components/ProviderIcons';
import { useFeature } from '../features';
import { useI18n } from '../i18n';
import { update, useStore } from '../store';
import { Badge, Button, Card, EmptyState, Field, IconButton, Item, PanelList, SearchField, Select, Skeleton, Switch, Tooltip } from '../ui';
import { CustomProviderForm } from './CustomProviderForm';
import { DraftField } from './DraftField';
import { EndpointForm } from './EndpointForm';
import { ProviderDetail } from './ProviderDetail';
import { useUpdateAll } from './updates';
import { useProviders } from './useProviders';
import './providers.css';

/** The `data-settings-row` and test id of one searchable row (settings/registry.ts). */
const settingsRow = (id: string) => ({ 'data-settings-row': `providers.${id}`, 'data-testid': `settings-row-providers.${id}` });

/** New cells start with the first profile of the default provider, so choosing one makes sure it has a profile. */
const chooseDefaultProvider = (id: ProviderId) =>
  update((s) => updateSettings(ensureProviderProfile(s, id), { defaultProvider: id }));

/** Saves the default model; an empty one removes the setting (the provider's own default). */
const saveDefaultModel = (model: string | undefined) => update((s) => {
  if (s.settings.defaultModel === model) return s;
  if (model !== undefined) return updateSettings(s, { defaultModel: model });
  const { defaultModel: _removed, ...settings } = s.settings;
  return { ...s, settings };
});

function DefaultModelField() {
  const { tr } = useI18n();
  const saved = useStore((st) => st.s.settings.defaultModel);
  return (
    <DraftField
      label={tr('Model')}
      error={tr('Nieprawidłowa nazwa modelu')}
      saved={saved}
      placeholder={tr('Domyślny model dostawcy')}
      parse={normalizeDefaultModel}
      onSave={saveDefaultModel}
      testId="provider-default-model"
    />
  );
}

function DefaultProviderCard({ views, loading }: { views: ProviderView[]; loading: boolean }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  // Absent = Claude (Settings.defaultProvider). A default that is turned off or unknown stays listed, so the choice is visible.
  const current = settings.defaultProvider ?? 'claude';
  const enabled = views.filter((view) => view.enabled);
  const listed = enabled.some((view) => view.id === current);
  const name = providerDisplayName(current, settings as ProviderNameSource);
  return (
    <Card title={tr('Domyślny dostawca')} data-settings-row="providers.default" testId="settings-row-providers.default">
      <div className="providers-default">
        <Field label={tr('Dostawca')} hint={tr('Nowe komórki i nowi agenci zaczynają od tego dostawcy.')}>
          <Select value={current} testId="provider-default-select" onChange={(e) => chooseDefaultProvider(e.target.value)}>
            {!listed && <option value={current}>{loading ? name : tr('{name} (niedostępny)', { name })}</option>}
            {enabled.map((view) => <option key={view.id} value={view.id}>{view.displayName}</option>)}
          </Select>
        </Field>
        <DefaultModelField />
      </div>
    </Card>
  );
}

/** The on/off switch of a provider; one with running sessions cannot be turned off and says why. */
function EnableSwitch({ view }: { view: ProviderView }) {
  const { tr } = useI18n();
  const locked = view.enabled && view.runningSessions > 0;
  const reason = tr('Zatrzymaj sesje tego dostawcy, aby go wyłączyć.');
  const control = (
    <Switch
      checked={view.enabled}
      disabled={locked}
      label={tr('Włącz {name}', { name: view.displayName })}
      aria-description={locked ? reason : undefined}
      testId={`provider-enable-${view.id}`}
      onChange={(on) => update((s) => setProviderEnabled(s, view.id, on))}
    />
  );
  // The tooltip sits on a wrapper: a disabled button gets no pointer events of its own.
  return locked ? <Tooltip content={reason}><span className="providers-switch">{control}</span></Tooltip> : <span className="providers-switch">{control}</span>;
}

/** What the rows of both lists share: `onOpen` opens a detail page, `returnRef` gets the chevron of the row `returnTo`. */
interface RowOptions { onOpen: (id: ProviderId) => void; returnTo: ProviderId | null; returnRef: Ref<HTMLButtonElement> }

function ProviderRow({ view, onOpen, returnTo, returnRef }: { view: ProviderView } & RowOptions) {
  const { tr } = useI18n();
  const open = () => onOpen(view.id);
  const badge = statusBadge(view, useStore((st) => st.s.settings.customProviders));
  return (
    <Item
      className="providers-row"
      testId={`provider-row-${view.id}`}
      media={<ProviderIcon provider={view.id} size={20} />}
      title={view.displayName}
      meta={<>
        {view.version ? <span className="providers-version">{view.version}</span> : null}
        <Badge tone={badge.tone}>{tr(badge.label)}</Badge>
      </>}
      actions={<>
        <EnableSwitch view={view} />
        <IconButton ref={view.id === returnTo ? returnRef : undefined} icon="chevron-right" label={tr('Szczegóły')} size="sm" testId={`provider-open-${view.id}`} onClick={open} />
      </>}
      onClick={open}
    />
  );
}

function ProviderList({ label, views, ...row }: { label: string; views: ProviderView[] } & RowOptions) {
  return (
    <Card padding="none">
      <PanelList ariaLabel={label}>
        {views.map((view) => <ProviderRow key={view.id} view={view} {...row} />)}
      </PanelList>
    </Card>
  );
}

/** Placeholder rows until the first list arrives. */
function LoadingRows() {
  return (
    <Card>
      <div className="providers-loading">
        {[0, 1, 2].map((i) => <Skeleton key={i} height={28} />)}
      </div>
    </Card>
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
  const customs = useStore((st) => st.s.settings.customProviders);
  const endpoints = useStore((st) => st.s.settings.endpoints);
  // The user's own commands and endpoints run only with the providers feature, like every provider beyond Claude and Codex.
  const ownOn = useFeature('providers');
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState<'custom' | 'endpoint' | null>(null);
  /** The provider whose detail page is open, and the one whose page was open last. */
  const [opened, setOpened] = useState<ProviderId | null>(null);
  const [returnTo, setReturnTo] = useState<ProviderId | null>(null);
  const returnRef = useRef<HTMLButtonElement>(null);
  // Back from the detail page: the focus returns to the row it was opened from. Only then, never when that row mounts again
  // (a search, or a switch that moves it to the other list).
  useEffect(() => { if (opened === null) returnRef.current?.focus(); }, [opened]);
  // A deep link opens the page of its provider; one to a row of this section (the account switcher, say) leaves the detail
  // page: the rows are on the list.
  const link = useStore((st) => st.ui.settingsSection);
  useEffect(() => {
    if (!link || link.seq === followedLink) return;
    followedLink = link.seq;
    setOpened(link.provider ?? null);
    setReturnTo(link.provider ?? null);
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
  const { connected, others } = groupProviders(views, query);
  const nothing = !connected.length && !others.length;
  const open = (id: ProviderId) => { setAdding(null); setOpened(id); setReturnTo(id); };
  const rows: RowOptions = { onOpen: open, returnTo, returnRef };

  const added = [...(customs ?? []), ...(endpoints ?? [])].find((own) => own.id === opened);
  const shown = views.find((view) => view.id === opened) ?? (added && addedView(added.id, added.name));
  if (shown) return <ProviderDetail key={shown.id} view={shown} onBack={() => setOpened(null)} onChecked={refresh} />;

  const connectedBody = () => {
    if (loading) return <LoadingRows />;
    if (failed && !views.length) {
      return <EmptyState icon="plug" title={tr('Nie udało się wczytać dostawców.')} actions={<Button onClick={() => void refresh()}>{tr('Spróbuj ponownie')}</Button>} />;
    }
    if (connected.length) return <ProviderList label={tr('Połączeni')} views={connected} {...rows} />;
    if (!searched) return <EmptyState icon="plug" title={tr('Nie masz jeszcze połączonych dostawców')} description={tr('Włącz dostawcę z listy poniżej.')} />;
    return nothing ? <EmptyState icon="search" title={tr('Brak wyników dla „{query}”', { query: searched })} /> : null;
  };

  return <>
    <div className="providers-page">
      <DefaultProviderCard views={views} loading={loading} />
      <section className="providers-group" aria-labelledby={`${headingId}-connected`} {...settingsRow('connected')}>
        <div className="providers-head">
          <h3 id={`${headingId}-connected`} className="providers-title">{tr('Połączeni')}</h3>
          <div className="providers-actions providers-tools">
            {views.some((view) => view.enabled && hasUpdate(view)) && <Button icon="download" loading={startingAll} testId="provider-update-all" onClick={() => void startAll()}>{tr('Aktualizuj wszystkie')}</Button>}
            <SearchField className="providers-search" value={query} placeholder={tr('Szukaj dostawcy')} aria-label={tr('Szukaj dostawcy')} testId="provider-search" onChange={setQuery} />
          </div>
        </div>
        {connectedBody()}
      </section>
      {(others.length > 0 || (ownOn && !searched && !loading)) && (
        <section className="providers-group" aria-labelledby={`${headingId}-others`} {...settingsRow('others')}>
          <h3 id={`${headingId}-others`} className="providers-title">{tr('Inni dostawcy')}</h3>
          {/* The user's own commands and endpoints come last in the list. */}
          <div className="providers-group" {...settingsRow('custom')}>
            {ownOn && (
              <div className="providers-actions">
                <Button size="sm" icon="plus" testId="provider-add-custom" onClick={() => setAdding('custom')}>{tr('Dodaj własne polecenie')}</Button>
                <Button size="sm" icon="plus" testId="provider-add-endpoint" onClick={() => setAdding('endpoint')}>{tr('Dodaj punkt końcowy')}</Button>
              </div>
            )}
            {others.length > 0 && <ProviderList label={tr('Inni dostawcy')} views={others} {...rows} />}
          </div>
        </section>
      )}
      {adding === 'custom' && <CustomProviderForm onSaved={open} onClose={() => setAdding(null)} />}
      {adding === 'endpoint' && <EndpointForm onSaved={open} onClose={() => setAdding(null)} />}
    </div>
    <section className="settings-group settings-group-head">
      <h3 className="settings-group-title">{tr('Konta i limity')}</h3>
    </section>
    <AccountsSettings />
  </>;
}
