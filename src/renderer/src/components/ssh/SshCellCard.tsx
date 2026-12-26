// Overlay of an SSH cell (spec 6.3, R11): not connected, one card that says so with "Połącz" (the header above has the host); from the connect on, the
// connecting card (SshConnectCard: its steps, a login question, a failure). Only an open shell shows the terminal.
import { type SshHost, type SshPrompt, type SshSessionState } from '../../../../shared/ssh';
import { connectCardShown } from '../../../../shared/sshConnect';
import { useI18n } from '../../i18n';
import { connectCell } from '../../ssh';
import { Button } from '../../ui';
import { CellCard } from '../CellCard';
import { SshConnectCard } from './SshConnectCard';
import './ssh.css';

export function SshCellCard({ cellId, host, session, prompt }: { cellId: string; host: SshHost | undefined; session: SshSessionState | undefined; prompt: SshPrompt | undefined }) {
  const { tr } = useI18n();
  if (!host) return <CellCard testId="ssh-card" data-kind="idle" role="group" title={tr('Ten host został usunięty')} />;
  if (connectCardShown(session, prompt)) return <SshConnectCard cellId={cellId} host={host} session={session} prompt={prompt} />;
  if ((session?.phase ?? 'idle') !== 'idle') return null;
  return (
    <CellCard testId="ssh-card" data-kind="idle" role="group" aria-label={host.label} title={tr('Rozłączono')}
      actions={<Button testId="ssh-card-connect" variant="primary" size="sm" autoFocus onClick={() => void connectCell(cellId)}>{tr('Połącz')}</Button>} />
  );
}
