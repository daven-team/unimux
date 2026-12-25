/** A usage limit ended the turn: when it is over, and the one timer the user may set for it. Nothing goes on without their click. */
import { useState } from 'react';
import { manualCandidates } from '../../../../shared/autoSwitch';
import { providerDisplayName, type ProviderId } from '../../../../shared/providers';
import { claudeLoginActions, type ProviderUsage, type UsageProvider } from '../../../../shared/usage';
import { useI18n } from '../../i18n';
import { StatusMark } from '../../components/StatusMark';
import { useProviderLimits } from '../../shell/extraLimits';
import { useAccountActions } from '../../shell/usageActions';
import { useStore } from '../../store';
import { Problem, type ProblemProps } from '../../ui/Problem';
import type { Action } from '../../ui/types';
import { useUsage } from '../../usage';
import { useWaitClock } from '../../waiting';
import { chatFailure } from '../chatCall';
import { accountWindows, limitResetAt, limitTimeText } from '../nextStep';
import { changeContent } from '../composerContent';
import { useThread } from '../threadIndex';

type Timer = ReturnType<typeof window.mc.chat.resumeAtReset>;

/** A backend that has no such timer yet answers so; the row then stays as it is. */
const quietNotYet = (error: unknown): Awaited<Timer> => {
  if ((error as { code?: string } | null)?.code === 'MC_NOT_YET') return { ok: true };
  throw error;
};

/** The account a turn met its limit with, as this window first saw it: with another one the limit does not count any more. */
const accountOfTurn = new Map<string, string>();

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
  turnId: string;
  provider: ProviderId;
  model: string | null;
  /** The next try, while the turn is the last one. */
  again?: Action;
}

export function LimitRow({ threadId, turnId, provider, model, again, ...common }: LimitRowProps) {
  const { tr, language } = useI18n();
  const now = useWaitClock(again !== undefined);
  const resumeAt = useThread(threadId)?.resumeAt;
  const settings = useStore((st) => st.s.settings);
  const [isBusy, setBusy] = useState(false);
  const usage = useUsage();
  const limits = useProviderLimits()[provider] ?? [];
  const switchTo = useSwitchTo(provider, now);
  const account = usage.providers.find((card) => card.provider === provider && card.active)?.accountId;
  if (again && account && !accountOfTurn.has(turnId)) accountOfTurn.set(turnId, account);
  const hasSwitched = account !== undefined && (accountOfTurn.get(turnId) ?? account) !== account;
  // From what the chats of this run reported and from the account: a session knows only the windows it heard of.
  const at = limitResetAt([...(hasSwitched ? [] : limits), ...accountWindows(usage, provider)], now, model);
  const mark = <StatusMark kind="limit" />;
  const name = providerDisplayName(provider, settings);

  async function change(call: () => Timer): Promise<void> {
    setBusy(true);
    const failure = await chatFailure(() => call().catch(quietNotYet));
    if (failure) changeContent(threadId, { failure });
    setBusy(false);
  }

  if (again && resumeAt !== undefined) {
    const cancel: Action = { label: tr('Anuluj'), loading: isBusy, testId: 'chat-limit-cancel', onClick: () => void change(() => window.mc.chat.cancelResume(threadId)) };
    return <Problem {...common} mark={mark} action={cancel}>{tr('Ruszy sam o {time}.', { time: limitTimeText(resumeAt, now, language) })}</Problem>;
  }
  // Without a time, and once it is over, only another try tells.
  if (at === null || !again) return <Problem {...common} mark={mark} action={again}>{tr('Osiągnięto limit użycia')}</Problem>;
  const time = limitTimeText(at, now, language);
  const resume: Action = { label: tr('Wznów o {time}', { time }), loading: isBusy, testId: 'chat-limit-resume', onClick: () => void change(() => window.mc.chat.resumeAtReset(threadId)) };
  const text = tr('Limit {provider} do {time}.', { provider: name, time });
  return switchTo
    ? <WithSwitch {...common} to={switchTo} mark={mark} action={resume}>{text}</WithSwitch>
    : <Problem {...common} mark={mark} action={resume}>{text}</Problem>;
}
