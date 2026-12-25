/** A usage limit ended the turn: when it is over, and the one timer the user may set for it. Nothing goes on without their click. */
import { useState } from 'react';
import { manualCandidates } from '../../../../shared/autoSwitch';
import type { MessageKey } from '../../../../shared/i18n';
import { providerDisplayName, type ProviderId } from '../../../../shared/providers';
import { claudeLoginActions, type ProviderUsage, type UsageProvider } from '../../../../shared/usage';
import { useI18n } from '../../i18n';
import { StatusMark } from '../../components/StatusMark';
import { useLimitsHeardAt, useProviderLimits } from '../../shell/extraLimits';
import { useAccountActions } from '../../shell/usageActions';
import { useStore } from '../../store';
import { Problem, type ProblemProps } from '../../ui/Problem';
import type { Action } from '../../ui/types';
import { useUsage } from '../../usage';
import { useWaitClock } from '../../waiting';
import { chatFailure } from '../chatCall';
import { limitResetAt, limitTimeParts, windowsNow } from '../nextStep';
import { changeContent } from '../composerContent';
import { useThread } from '../threadIndex';

type Timer = ReturnType<typeof window.mc.chat.resumeAtReset>;

/** A backend that has no such timer yet answers so; the row then stays as it is. */
const quietNotYet = (error: unknown): Awaited<Timer> => {
  if ((error as { code?: string } | null)?.code === 'MC_NOT_YET') return { ok: true };
  throw error;
};

const isUsageProvider = (provider: ProviderId): provider is UsageProvider => provider === 'claude' || provider === 'codex';

/** The other account the user can switch to, the one with the most room; `null` without one. */
function useSwitchTo(provider: ProviderId, now: number): ProviderUsage | null {
  const { providers } = useUsage();
  const settings = useStore((st) => st.s.settings.accountSwitch);
  if (!isUsageProvider(provider) || provider === 'claude' && !claudeLoginActions(window.mc.platform, true).managedAccounts) return null;
  return manualCandidates(providers, provider, settings, now)[0] ?? null;
}

type Common = Omit<ProblemProps, 'children' | 'action' | 'second' | 'mark'>;

/** With the question of the account switcher behind its second button. */
function WithSwitch({ to, children, ...props }: Omit<ProblemProps, 'second'> & { to: ProviderUsage }) {
  const { tr } = useI18n();
  const { makeMain, swapping } = useAccountActions();
  return <Problem {...props} second={{ label: tr('Przełącz konto'), loading: swapping !== null, testId: 'chat-limit-switch', onClick: () => void makeMain(to) }}>{children}</Problem>;
}

interface LimitRowProps extends Common {
  threadId: string;
  provider: ProviderId;
  model: string | null;
  /** The next try, while the turn is the last one. */
  again?: Action;
}

export function LimitRow({ threadId, provider, model, again, ...common }: LimitRowProps) {
  const { tr, language } = useI18n();
  const now = useWaitClock(again !== undefined);
  const resumeAt = useThread(threadId)?.resumeAt;
  const settings = useStore((st) => st.s.settings);
  const [isBusy, setBusy] = useState(false);
  const usage = useUsage();
  const limits = useProviderLimits()[provider];
  const heardAt = useLimitsHeardAt(provider);
  const switchTo = useSwitchTo(provider, now);
  const at = limitResetAt(windowsNow(usage, provider, limits, heardAt), now, model);
  const mark = <StatusMark kind="limit" />;
  const name = providerDisplayName(provider, settings);

  async function change(call: () => Timer): Promise<void> {
    setBusy(true);
    const failure = await chatFailure(() => call().catch(quietNotYet));
    if (failure) changeContent(threadId, { failure });
    setBusy(false);
  }

  /** `later`: the words around another day. */
  const whenText = (today: MessageKey, later: MessageKey, ms: number): string => {
    const when = limitTimeParts(ms, now, language);
    return tr(when.day === undefined ? today : later, { provider: name, ...when });
  };

  if (again && resumeAt !== undefined) {
    const cancel: Action = { label: tr('Anuluj'), loading: isBusy, testId: 'chat-limit-cancel', onClick: () => void change(() => window.mc.chat.cancelResume(threadId)) };
    return <Problem {...common} mark={mark} action={cancel}>{whenText('Ruszy sam o {time}.', 'Ruszy sam {day} o {time}.', resumeAt)}</Problem>;
  }
  // Without a time, and once it is over, only another try tells.
  if (at === null || !again) return <Problem {...common} mark={mark} action={again}>{tr('Osiągnięto limit użycia')}</Problem>;
  const resume: Action = { label: whenText('Wznów o {time}', 'Wznów {day} o {time}', at), loading: isBusy, testId: 'chat-limit-resume', onClick: () => void change(() => window.mc.chat.resumeAtReset(threadId)) };
  const text = whenText('Limit {provider} do {time}.', 'Limit {provider} do {day}, {time}.', at);
  return switchTo
    ? <WithSwitch {...common} to={switchTo} mark={mark} action={resume}>{text}</WithSwitch>
    : <Problem {...common} mark={mark} action={resume}>{text}</Problem>;
}
