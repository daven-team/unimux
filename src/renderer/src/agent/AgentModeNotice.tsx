/** The one-time note above the first Claude chat on a subscription; it blocks nothing. */
import { useEffect, useState, type JSX } from 'react';
import type { ChatThread } from '../../../shared/chat';
import { updateSettings } from '../../../shared/state';
import { useI18n } from '../i18n';
import { update, useStore } from '../store';
import { Button } from '../ui/Button';
import { Callout } from '../ui/Callout';
import { claudeUsesApiKey, shouldShowClaudeNotice } from './headerLogic';
import { useThreadValue } from './threadStore';

const TERMS_URL = 'https://www.anthropic.com/legal/consumer-terms';

export function AgentModeNotice({ thread }: { thread: ChatThread }): JSX.Element | null {
  const { tr } = useI18n();
  const seen = useStore((st) => st.s.settings.agentModeNoticeSeen);
  const env = useStore((st) => st.s.settings.providers?.claude?.env);
  // Keys are added in Settings, and the chat stays mounted under it.
  const isInSettings = useStore((st) => st.ui.settingsActive);
  const sessionReady = useThreadValue(thread.id, (m) => m.caps !== null);
  /** `null` until they were read. */
  const [secretNames, setSecretNames] = useState<readonly string[] | null>(null);

  const isDue = shouldShowClaudeNotice({ seen, provider: thread.provider, sessionReady, usesApiKey: false });
  useEffect(() => {
    if (!isDue || isInSettings) return;
    let isCurrent = true;
    window.mc.providers.secretNames('claude').catch(() => []).then((names) => { if (isCurrent) setSecretNames(names); });
    return () => { isCurrent = false; };
  }, [isDue, isInSettings]);

  if (!isDue || secretNames === null || claudeUsesApiKey(secretNames, env)) return null;
  return (
    <Callout
      tone="info"
      className="chat-notice"
      testId="agent-notice"
      actions={(
        <>
          <Button size="sm" testId="agent-notice-ok" onClick={() => update((st) => updateSettings(st, { agentModeNoticeSeen: true }))}>{tr('Rozumiem')}</Button>
          <Button size="sm" variant="ghost" iconRight="external" testId="agent-notice-more" onClick={() => window.mc.openExternal(TERMS_URL)}>{tr('Więcej')}</Button>
        </>
      )}
    >
      {tr('Tryb Agent uruchamia zainstalowany Claude Code w trybie bez okna, na Twoim koncie. Warunki Anthropic dla takiego użycia subskrypcji nie są w pełni jasne; klucz API tej kwestii nie dotyczy.')}
    </Callout>
  );
}
