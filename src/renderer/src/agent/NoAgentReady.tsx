/** The middle of Agent mode while no agent can work: which one the user wants, with the one step it takes for each. */
import { useEffect, useState } from 'react';
import { providerDisplayName, type ProviderId, type ProviderView } from '../../../shared/providers';
import type { CliId } from '../../../shared/cliStatus';
import { offerInstall } from '../actions';
import { ProviderIcon } from '../components/ProviderIcons';
import { useI18n } from '../i18n';
import { startProviderUpdate } from '../providers/updates';
import { openSettings } from '../settings/openSettings';
import { setUi, useStore } from '../store';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { BUILTIN } from './agentDirectory';
import { openDraft, useAgentUi } from './agentUi';
import { draftKey, isEmptyContent, useContents } from './composerContent';
import { focusComposer } from './focusComposer';
import { chatProviders, useProviderViews, whyNotReady } from './providerReady';

const OFFERED: readonly ProviderId[] = ['claude', 'codex'];

/**
 * Whether the middle asks which agent to use: none can work, and the user has begun nothing yet. `onPick` remembers the one
 * they install or sign in to: its empty chat opens when that is through.
 */
export function useNoAgent(): { isNone: boolean; onPick: (provider: ProviderId) => void } {
  const views = useProviderViews();
  const draft = useAgentUi((ui) => ui.draft);
  const hasThread = useAgentUi((ui) => ui.visibleThreadId !== null);
  const hasText = useContents(() => draft !== null && !isEmptyContent(draftKey(draft)));
  const isWindowOpen = useStore((st) => st.ui.modal !== null || st.ui.install !== null);
  const [picked, setPicked] = useState<ProviderId | null>(null);
  const isIdle = !hasThread && !hasText;
  // As long as one is still looked for nobody knows.
  const isNone = isIdle && !!views?.length && chatProviders(views).every((view) => view.status !== 'connecting' && whyNotReady(view) !== null);
  const isReady = !!picked && !!views?.some((view) => view.id === picked && view.status !== 'connecting' && whyNotReady(view) === null);

  useEffect(() => {
    if (!picked || !isReady || isWindowOpen) return;
    setPicked(null);
    if (!isIdle) return;
    openDraft(BUILTIN + picked);
    requestAnimationFrame(focusComposer);
  }, [picked, isReady, isWindowOpen, isIdle]);

  return { isNone, onPick: setPicked };
}

function AgentRow({ view, onPick }: { view: ProviderView; onPick: (provider: ProviderId) => void }) {
  const { tr } = useI18n();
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
      <span className="no-agent__name">{providerDisplayName(provider, settings)}</span>
      {why && <Button testId={`no-agent-${provider}`} onClick={() => { onPick(provider); steps[why].run(); }}>{steps[why].label}</Button>}
    </li>
  );
}

export function NoAgentReady({ onPick }: { onPick: (provider: ProviderId) => void }) {
  const { tr } = useI18n();
  const views = useProviderViews() ?? [];
  return (
    <section className="no-agent" data-testid="no-agent-ready" aria-labelledby="no-agent-title">
      <h2 id="no-agent-title" className="no-agent__title">{tr('Którego agenta chcesz używać?')}</h2>
      <ul className="no-agent__rows">
        {chatProviders(views).filter((view) => OFFERED.includes(view.id)).map((view) => <AgentRow key={view.id} view={view} onPick={onPick} />)}
        <li className="no-agent__row">
          <span className="no-agent__other"><Icon name="agent" size={20} /></span>
          <span className="no-agent__name">{tr('Inne')}</span>
          <Button testId="no-agent-other" onClick={() => openSettings('providers')}>{tr('Otwórz')}</Button>
        </li>
      </ul>
    </section>
  );
}
