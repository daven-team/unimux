// Host key decision inside an SSH cell (spec 9 step 4): neutral card for a new host, red card with a confirmation for a changed key.
import { useState } from 'react';
import type { SshPrompt } from '../../../../shared/ssh';
import { useI18n } from '../../i18n';
import { Button, Checkbox } from '../../ui';
import { promptReply, type PromptReply } from './promptReply';

/**
 * In a cell (`cellId`) or, with `respond`, anywhere else that shows a login prompt (the SFTP view, 0.9.8). `safeFocus`
 * (1.2.8, an agent's question that pops up on its own): Cancel has the focus, so a key typed for something else never trusts.
 */
export function HostKeyPrompt({ cellId, prompt, respond, safeFocus = false }: { cellId: string; prompt: Extract<SshPrompt, { kind: 'hostKey' }>; respond?: (reply: PromptReply) => void; safeFocus?: boolean }) {
  const { tr } = useI18n();
  const [checked, setChecked] = useState(false);
  // The question of an agent stands in a dialog, all others in a cell, a tab or a panel.
  const size = safeFocus ? 'md' : 'sm';
  const send = respond ?? promptReply(cellId);
  const answer = (hostKey: 'once' | 'save' | 'replace') => send({ promptId: prompt.id, hostKey });
  const cancel = () => send({ promptId: prompt.id, cancel: true });
  const fingerprint = <code data-testid="ssh-fingerprint" className="ssh-fingerprint">{prompt.keyType} {prompt.fingerprint}</code>;
  if (prompt.reason === 'changed') {
    return (
      <div className="ssh-prompt" onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') cancel(); }}>
        <div data-testid="ssh-card-title" className="ssh-card-title danger">{tr('UWAGA: klucz hosta się zmienił')}</div>
        <p className="ssh-card-text">{tr('Ktoś może podszywać się pod ten serwer (atak man-in-the-middle) albo serwer został przeinstalowany.')}</p>
        <div className="ssh-kv"><span>{tr('Poprzedni odcisk')}</span>{prompt.knownFingerprints.map((f) => <code key={f} data-testid="ssh-fingerprint" className="ssh-fingerprint">{f}</code>)}</div>
        <div className="ssh-kv"><span>{tr('Nowy odcisk')}</span>{fingerprint}</div>
        <Checkbox testId="ssh-prompt-confirm" checked={checked} onChange={setChecked} label={tr('Sprawdziłem nowy odcisk z administratorem serwera')} />
        <div className="ssh-actions">
          <Button variant="primary" size={size} autoFocus onClick={cancel}>{tr('Rozłącz')}</Button>
          <Button testId="ssh-hostkey-replace" variant="danger" size={size} disabled={!checked} onClick={() => answer('replace')}>{tr('Zastąp zapisany klucz')}</Button>
        </div>
      </div>
    );
  }
  return (
    <div className="ssh-prompt" onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') cancel(); }}>
      <div data-testid="ssh-card-title" className="ssh-card-title">{tr('Nowy host: {endpoint}', { endpoint: prompt.endpoint })}</div>
      {prompt.reason === 'newType' && <p className="ssh-card-text">{tr('Ten host ma już zapisany klucz innego typu ({types})', { types: prompt.knownTypes.join(', ') })}</p>}
      {fingerprint}
      <div className="ssh-actions">
        <Button size={size} autoFocus={safeFocus} onClick={cancel}>{tr('Anuluj')}</Button>
        <Button testId="ssh-hostkey-once" size={size} onClick={() => answer('once')}>{tr('Tylko tym razem')}</Button>
        <Button testId="ssh-hostkey-save" variant="primary" size={size} autoFocus={!safeFocus} onClick={() => answer('save')}>{tr('Zaufaj i zapisz')}</Button>
      </div>
    </div>
  );
}
