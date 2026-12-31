/** Rows that an agent and a group have in common, or that read what they say. */
import { useEffect, useState } from 'react';
import { formatTokens } from '../../../../shared/usageView';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/Icon';
import type { IconName } from '../../ui/icons/registry';
import { Item, ItemButton } from '../../ui/Item';
import { Switch } from '../../ui/Switch';
import { openUsagePage } from '../../usage/openUsagePage';
import { readAgain } from '../../usage/readAgain';
import { setAgentPrefs, useAgentPrefs } from './agentPrefs';

const icon = (name: IconName) => <Icon name={name} size={16} />;

interface OpenRowProps { name: IconName; title: string; value?: string | number; testId: string; onOpen: (row: HTMLElement) => void }

/** A row that opens a page. */
export function OpenRow({ name, title, value, testId, onOpen }: OpenRowProps) {
  return <ItemButton density="row" media={icon(name)} title={title} value={value} testId={testId} onClick={(e) => onOpen(e.currentTarget)} />;
}

/** `of`: the agent, or the key of a group. */
export function BellRow({ of }: { of: string }) {
  const { tr } = useI18n();
  const { isQuiet } = useAgentPrefs(of);
  const title = tr('Powiadomienia');
  return <Item density="row" keepsActions media={icon('bell')} title={title} actions={<Switch checked={!isQuiet} label={title} testId="agent-panel-bell" onChange={(isOn) => setAgentPrefs(of, { isQuiet: isOn ? undefined : true })} />} />;
}

/** Whether the main chat says what the threads ended with. */
export function ResultsSwitch({ agentRef }: { agentRef: string }) {
  const { tr } = useI18n();
  const { hidesResults } = useAgentPrefs(agentRef);
  const title = tr('Pokazuj wyniki wątków');
  return <Item density="row" keepsActions media={icon('chat')} title={title} actions={<Switch checked={!hidesResults} label={title} testId="agent-panel-results" onChange={(isOn) => setAgentPrefs(agentRef, { hidesResults: isOn ? undefined : true })} />} />;
}

/** The tokens of the last 30 days in one number; the page behind it says the rest. */
export function UsageRow({ agentRef }: { agentRef: string }) {
  const { tr, language } = useI18n();
  const [read, setRead] = useState<{ agentRef: string; tokens: number } | null>(null);
  useEffect(() => {
    const reader = readAgain(() => window.mc.ledger.report({ days: 30, agentRef }), ({ totals }) => setRead({ agentRef, tokens: totals.tokens }));
    const off = window.mc.on('ledger:changed', () => reader.again());
    return () => { reader.stop(); off(); };
  }, [agentRef]);
  const tokens = read?.agentRef === agentRef ? read.tokens : null;
  return <OpenRow name="usage" title={tr('Użycie, 30 dni')} value={tokens === null ? undefined : formatTokens(tokens, language)} testId="agent-panel-usage" onOpen={() => openUsagePage({ agentRef })} />;
}
