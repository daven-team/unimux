/** The middle of Agent mode while no agent can work: what the agents of the user run on, with the one step it takes for each. */
import { useEffect, useId, useState } from 'react';
import { providerDisplayName, type ProviderId, type ProviderView } from '../../../shared/providers';
import type { CliId } from '../../../shared/cliStatus';
import { offerInstall } from '../actions';
import { ProviderIcon } from '../components/ProviderIcons';
import { useI18n } from '../i18n';
import { startProviderUpdate } from '../providers/updates';
import { openSettings } from '../settings/openSettings';
import { getS, setUi, useStore } from '../store';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { BUILTIN } from './agentDirectory';
import { openDraft, providerOfRef, useAgentUi, useIsChatInFront } from './agentUi';
import { draftKey, isEmptyContent, useContents } from './composerContent';
import { focusComposer } from './focusComposer';
import { chatProviders, useProviderViews, whyNotReady } from './providerReady';

const OFFERED: readonly ProviderId[] = ['claude', 'codex'];
/** How long after its window the list may need to say that a provider is ready. */
const READY_WAIT_MS = 10_000;

const canWork = (view: ProviderView): boolean => view.status !== 'connecting' && whyNotReady(view) === null;

/**
 * Whether the middle asks what the agents run on: no provider can work, and the user has begun nothing yet. `onPick` remembers the
 * one they install or sign in to: whoever stood in an empty chat gets one with it when that is through, others may add an agent then.
 */
export function useNoAgent(): { isNone: boolean; onPick: (provider: ProviderId) => void } {
  const views = useProviderViews();
  const draft = useAgentUi((ui) => ui.draft);
  /** A chat, or the page of a new agent. */
  const hasOther = useAgentUi((ui) => ui.visibleThreadId !== null || ui.newAgentIn !== null);
  const hasText = useContents(() => draft !== null && !isEmptyContent(draftKey(draft)));
  const isWindowOpen = useStore((st) => st.ui.modal !== null || st.ui.install !== null);
  const [picked, setPicked] = useState<ProviderId | null>(null);
  const isInFront = useIsChatInFront();
  const isIdle = !hasOther && !hasText;
  // The chat that is open may run on a provider that is in no list, as one the user turned off.
  const own = draft && (draft.provider ?? providerOfRef(draft.agentRef)?.provider);
  // As long as one is still looked for nobody knows.
  const isNone = isIdle && !!views?.length && chatProviders(views).every((view) => view.status !== 'connecting' && whyNotReady(view) !== null)
    && !views.some((view) => view.id === own && canWork(view));
  const isReady = !!picked && !!views?.some((view) => view.id === picked && canWork(view));

  useEffect(() => {
    if (!picked || isWindowOpen) return;
    // Whoever went on to something else, or closed the window without an end, is not brought back later.
    if (!isInFront || !isIdle) return setPicked(null);
    if (!isReady) {
      const timer = window.setTimeout(() => setPicked(null), READY_WAIT_MS);
      return () => window.clearTimeout(timer);
    }
    setPicked(null);
    if (!useAgentUi.getState().draft) return;
    openDraft(BUILTIN + picked, getS().activeProjectId ?? undefined);
    requestAnimationFrame(focusComposer);
  }, [picked, isReady, isWindowOpen, isIdle, isInFront]);

  return { isNone, onPick: setPicked };
}

function AgentRow({ view, onPick }: { view: ProviderView; onPick: (provider: ProviderId) => void }) {
  const { tr } = useI18n();
  const id = useId();
  const settings = useStore((st) => st.s.settings);
  const provider = view.id as CliId;
  const target = { type: 'main' } as const;
  const steps = {
    notInstalled: { label: tr('Zainstaluj'), run: () => offerInstall(provider, { provider, target }) },
    versionTooOld: { label: tr('Zaktualizuj'), run: () => void startProviderUpdate(provider) },
    signedOut: { label: tr('Zaloguj się'), run: () => setUi({ modal: { kind: 'auth', provider, target } }) },
  };
  const why = whyNotReady(view);
  return (
    <li className="no-agent__row">
      <ProviderIcon provider={provider} size={24} />
      <span id={`${id}-name`} className="no-agent__name">{providerDisplayName(provider, settings)}</span>
      {why && <Button id={`${id}-step`} aria-labelledby={`${id}-step ${id}-name`} testId={`no-agent-${provider}`} onClick={() => { onPick(provider); steps[why].run(); }}>{steps[why].label}</Button>}
    </li>
  );
}

export function NoAgentReady({ onPick }: { onPick: (provider: ProviderId) => void }) {
  const { tr } = useI18n();
  const id = useId();
  const views = useProviderViews() ?? [];
  // One that is not installed counts as turned off as long as nobody turned it on.
  const offered = OFFERED.flatMap((provider) => views.find((view) => view.id === provider && (view.enabled || view.status === 'notInstalled')) ?? []);
  return (
    <section className="no-agent" data-testid="no-agent-ready" aria-labelledby="no-agent-title">
      <h2 id="no-agent-title" className="no-agent__title">{tr('Wybierz, na czym mają działać agenci')}</h2>
      <ul className="no-agent__rows">
        {offered.map((view) => <AgentRow key={view.id} view={view} onPick={onPick} />)}
        <li className="no-agent__row">
          <span className="no-agent__other"><Icon name="agent" size={20} /></span>
          <span id={`${id}-name`} className="no-agent__name">{tr('Inne')}</span>
          <Button id={`${id}-step`} aria-labelledby={`${id}-step ${id}-name`} testId="no-agent-other" onClick={() => openSettings('providers')}>{tr('Otwórz')}</Button>
        </li>
      </ul>
    </section>
  );
}
