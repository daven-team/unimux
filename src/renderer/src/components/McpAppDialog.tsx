// 1.2.8: the main window's dialog for the unimux tools for agents. A confirmation names the asking agent (its name and
// colour), the action and its target, with Zezwól / Odmów (Escape and closing deny; no answer in 2 minutes denies in the core).
// A password, passphrase or host key question uses the same cards as an SSH cell, the SFTP view and a DB tab; what the user
// types goes to the core as the prompt's reply and never to the agent. One dialog at a time, the oldest first.
import type { CSSProperties, KeyboardEvent } from 'react';
import type { PromptReply } from './ssh/promptReply';
import { answerConfirm, answerSecret, useMcpDialogs, type McpDialog } from '../mcpDialogs';
import { useI18n } from '../i18n';
import { useSshStore } from '../sshStore';
import { AuthPrompt } from './ssh/AuthPrompt';
import { HostKeyPrompt } from './ssh/HostKeyPrompt';
import { DbPasswordPrompt } from './db/DbLogin';
import './ssh/ssh.css';
import './mcpAppDialog.css';

function Asker({ dialog }: { dialog: McpDialog }) {
  return <div className="mcp-app-who">
    <span className="mcp-app-dot" style={dialog.cellColor ? { '--mcp-app-color': dialog.cellColor } as CSSProperties : undefined} />
    <span className="mcp-app-name">{dialog.cellName}</span>
  </div>;
}

function ConfirmBody({ dialog }: { dialog: Extract<McpDialog, { kind: 'confirm' }> }) {
  const { tr } = useI18n();
  const action = tr(dialog.actionKey, { ...dialog.params, target: dialog.target });
  const deny = () => answerConfirm(dialog.id, false);
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); deny(); }
  };
  return <div className="mcp-app-body" onKeyDown={onKey}>
    <Asker dialog={dialog} />
    <p className="mcp-app-text">{tr('Agent {name} chce: {action}', { name: dialog.cellName, action })}</p>
    <p className="mcp-app-hint">{tr('Bez odpowiedzi w ciągu 2 minut agent dostanie odmowę.')}</p>
    <div className="mcp-app-actions">
      {/* Deny has the focus: an Enter typed for something else never allows. */}
      <button type="button" className="btn small" autoFocus onClick={deny}>{tr('Odmów')}</button>
      <button type="button" className="btn small primary" onClick={() => answerConfirm(dialog.id, true)}>{tr('Zezwól')}</button>
    </div>
  </div>;
}

function SecretBody({ dialog }: { dialog: Extract<McpDialog, { kind: 'secret' }> }) {
  const { tr } = useI18n();
  const storage = useSshStore((st) => st.vault?.storage ?? 'unavailable');
  const respond = (reply: PromptReply) => answerSecret(dialog.id, reply);
  const { prompt } = dialog;
  return <div className="mcp-app-body">
    <Asker dialog={dialog} />
    <p className="mcp-app-text">{tr('unimux potrzebuje hasła dla {target} (prosi agent {name})', { target: dialog.target, name: dialog.cellName })}</p>
    <div className={`mcp-app-prompt${prompt.kind === 'hostKey' && prompt.reason === 'changed' ? ' danger' : ''}`}>
      {prompt.kind === 'hostKey' ? <HostKeyPrompt key={prompt.id} cellId={dialog.cell} prompt={prompt} respond={respond} />
        : prompt.kind === 'dbPassword' ? <DbPasswordPrompt key={prompt.id} sessionId={dialog.cell} prompt={prompt} respond={respond} />
          : <AuthPrompt key={prompt.id} cellId={dialog.cell} prompt={prompt} storage={storage} respond={respond} />}
    </div>
    <p className="mcp-app-hint">{tr('unimux nie przekazuje haseł agentowi.')}</p>
  </div>;
}

export function McpAppDialog() {
  const { tr } = useI18n();
  const queue = useMcpDialogs();
  const dialog = queue[0];
  if (!dialog) return null;
  const close = () => (dialog.kind === 'confirm' ? answerConfirm(dialog.id, false) : answerSecret(dialog.id, null));
  return <div className="overlay mcp-app-overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
    <div className="modal mcp-app-dialog" role="dialog" aria-modal="true" aria-label={tr('Pytanie agenta')}>
      {dialog.kind === 'confirm' ? <ConfirmBody key={dialog.id} dialog={dialog} /> : <SecretBody key={dialog.id} dialog={dialog} />}
      {queue.length > 1 && <div className="mcp-app-more">{tr('Jeszcze {count} w kolejce', { count: queue.length - 1 })}</div>}
    </div>
  </div>;
}
