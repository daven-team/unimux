// The browser beside a chat, in its tab of the right panel (shared/rightPanel.ts). Behind the switch `agentBrowser`: without it no
// chat has this tab, so none of this is loaded. For now it has no page and says only what comes here.
import { useI18n } from '../i18n';
import { EmptyState } from '../ui/EmptyState';

export default function BrowserPanel() {
  const { tr } = useI18n();
  return <EmptyState icon="globe" title={tr('Przeglądarka')} description={tr('Możesz też poprosić agenta, żeby coś tu otworzył.')} />;
}
