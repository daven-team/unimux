/** A usage limit ended the turn: when it is over, and the one timer the user may set for it. Nothing goes on without their click. */
import { useEffect, useRef, useState } from 'react';
import { groupCandidates, groupOfWork } from '../../../../shared/accountGroupState';
import { manualCandidates } from '../../../../shared/autoSwitch';
import type { MessageKey } from '../../../../shared/i18n';
import { providerDisplayName, type ProviderId } from '../../../../shared/providers';
import { claudeLoginActions, type ProviderUsage, type UsageProvider } from '../../../../shared/usage';
import { useI18n } from '../../i18n';
import { StatusMark } from '../../components/StatusMark';
import { useLimitsHeardAt, useProviderLimits } from '../../shell/extraLimits';
import { useStore } from '../../store';
import { Problem, type ProblemProps } from '../../ui/Problem';
import type { Action } from '../../ui/types';
import { useUsage } from '../../usage';
import { useWaitClock } from '../../waitClock';
import { chatFailure } from '../chatCall';
import { chatHost } from '../chatHost';
import { limitResetAt, limitTimeParts, RESUME_RESERVE_MS, windowsNow } from '../nextStep';
import { changeContent } from '../composerContent';
import { useThread } from '../threadIndex';

type Timer = ReturnType<typeof window.mc.chat.resumeAtReset>;

const isUsageProvider = (provider: ProviderId): provider is UsageProvider => provider === 'claude' || provider === 'codex';

/** The other account the user can switch to, the one with the most room; `null` without one. */
function useSwitchTo(provider: ProviderId, now: number, threadId: string): ProviderUsage | null {
  const { providers } = useUsage(chatHost().useAccountSwitch !== undefined);
  const settings = useStore((st) => st.s.settings);
  const thread = useThread(threadId);
  if (!isUsageProvider(provider) || provider === 'claude' && !claudeLoginActions(window.mc.platform, true).managedAccounts) return null;
  // Work with a group goes on with an account of the group.
  const group = groupOfWork(settings, provider, thread?.accountGroup, thread?.agentRef);
  if (group) return groupCandidates(providers, group, settings.accountSwitch, now)[0] ?? null;
  return manualCandidates(providers, provider, settings.accountSwitch, now)[0] ?? null;
}

type Common = Omit<ProblemProps, 'children' | 'action' | 'second' | 'mark'>;

interface LimitRowProps extends Common {
  threadId: string;
  provider: ProviderId;
  model: string | null;
  /** The next try, while the turn is the last one. */
  again?: Action;
  /** The limit is that of the model alone: another one may work. */
  other?: Action;
}

export function LimitRow({ threadId, provider, model, again, other, ...common }: LimitRowProps) {
  const { tr } = useI18n();
  if (again) return <LastLimit {...common} threadId={threadId} provider={provider} model={model} again={again} other={other} />;
  return <Problem {...common} mark={<StatusMark kind="limit" />}>{tr('Osiągnięto limit użycia')}</Problem>;
}

/** The longest wait a timer of the browser takes. */
const MAX_WAIT_MS = 2 ** 31 - 1;

/** The clock of the row, which also ticks the moment the limit is over: from then on another offer stands there. */
function useLimit(provider: ProviderId, model: string | null): { now: number; at: number | null; isFree: boolean } {
  const clock = useWaitClock(true);
  const [passed, setPassed] = useState(0);
  const now = Math.max(clock, passed);
  const usage = useUsage(chatHost().useAccountSwitch !== undefined);
  const limits = useProviderLimits()[provider];
  const heardAt = useLimitsHeardAt(provider);
  const windows = windowsNow(usage, provider, limits, heardAt);
  const at = limitResetAt(windows, now, model);
  useEffect(() => {
    if (at === null) return undefined;
    const timer = setTimeout(() => setPassed(Date.now()), Math.min(Math.max(at - Date.now(), 0), MAX_WAIT_MS));
    return () => clearTimeout(timer);
  }, [at]);
  return { now, at, isFree: at === null && windows.length > 0 };
}

/** The second click of a double click comes within this time, and must not press what took the place of the button. */
const SETTLE_MS = 500;

/** One element for every state: the button that was pressed keeps the focus while its words change. */
function LastLimit({ threadId, provider, model, again, other, ...common }: LimitRowProps & { again: Action }) {
  const { tr, language } = useI18n();
  const resumeAt = useThread(threadId)?.resumeAt;
  const isArmed = resumeAt !== undefined;
  const settings = useStore((st) => st.s.settings);
  const [isBusy, setBusy] = useState(false);
  const { now, at, isFree } = useLimit(provider, model);
  const switchTo = useSwitchTo(provider, now, threadId);
  // The host of a window never changes, so neither do the hooks of this row.
  const account = chatHost().useAccountSwitch?.();
  const turned = useRef({ isArmed, at: 0 });
  if (turned.current.isArmed !== isArmed) turned.current = { isArmed, at: Date.now() };
  const settled = (action: Action): Action => ({ ...action, onClick: (e) => { if (Date.now() - turned.current.at >= SETTLE_MS) action.onClick(e); } });

  /** Sets the timer or ends it. */
  const timer = (label: string, testId: string, call: () => Timer): Action => settled({
    label, testId, loading: isBusy, keepsFocus: true,
    onClick: () => void (async () => {
      setBusy(true);
      const failure = await chatFailure(call);
      if (failure) changeContent(threadId, { failure });
      setBusy(false);
    })(),
  });

  /** `later`: the words around another day. */
  const whenText = (today: MessageKey, later: MessageKey, ms: number): string => {
    const when = limitTimeParts(ms, now, language);
    return tr(when.day === undefined ? today : later, { provider: providerDisplayName(provider, settings), ...when });
  };

  const row = (text: string, action: Action, second?: Action) => <Problem {...common} mark={<StatusMark kind="limit" />} action={action} second={second}>{text}</Problem>;
  if (isArmed) {
    const cancel = timer(tr('Anuluj'), 'chat-limit-cancel', () => window.mc.chat.cancelResume(threadId));
    // Another account or model may have room now: nobody has to wait for the timer.
    return row(whenText('Ruszy sam o {time}.', 'Ruszy sam {day} o {time}.', resumeAt - RESUME_RESERVE_MS), cancel, isFree ? settled(again) : undefined);
  }
  // Without a time, and once it is over, only another try tells.
  if (at === null) return other ? row(tr('Osiągnięto limit użycia'), other, settled(again)) : row(tr('Osiągnięto limit użycia'), settled(again));
  const change: Action | undefined = account && switchTo ? { label: tr('Przełącz konto'), loading: account.isBusy, testId: 'chat-limit-switch', onClick: () => account.switchTo(switchTo) } : undefined;
  return row(
    whenText('Limit {provider} do {time}.', 'Limit {provider} do {day}, {time}.', at),
    timer(whenText('Wznów o {time}', 'Wznów {day} o {time}', at), 'chat-limit-resume', () => window.mc.chat.resumeAtReset(threadId)),
    change,
  );
}
