// The login questions of a database session: the SSH tunnel's host key and password / passphrase (the same cards as SSH cells
// and the SFTP view) and the database password. Shown in the panel, in a tab waiting for its session and in the connection form.
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { DbPrompt } from '../../../../shared/db';
import { enterSubmitsPrompt } from '../../../../shared/ssh';
import { useDbStore } from '../../db/dbClient';
import { useI18n } from '../../i18n';
import { AuthPrompt } from '../ssh/AuthPrompt';
import { HostKeyPrompt } from '../ssh/HostKeyPrompt';
import type { PromptReply } from '../ssh/promptReply';
import { Button, Checkbox, Input } from '../../ui';
import '../ssh/ssh.css';
import './db.css';

const reply = (sessionId: string) => (r: PromptReply): void => {
  const { promptId } = r;
  if ('cancel' in r && r.cancel) void window.mc.db.answer({ sessionId, promptId, cancel: true });
  else if ('hostKey' in r && r.hostKey) void window.mc.db.answer({ sessionId, promptId, hostKey: r.hostKey });
  else if ('values' in r) void window.mc.db.answer({ sessionId, promptId, values: r.values, ...(r.remember !== undefined ? { remember: r.remember } : {}) });
};

/**
 * In a DB session (`sessionId`) or, with `respond`, anywhere else that asks for it (1.2.8: an agent's action, McpAppDialog,
 * with `safeFocus`: Cancel has the focus, so text typed for something else never goes to the server as a password).
 */
export function DbPasswordPrompt({ sessionId, prompt, respond, safeFocus = false }: { sessionId: string; prompt: Extract<DbPrompt, { kind: 'dbPassword' }>; respond?: (reply: PromptReply) => void; safeFocus?: boolean }) {
  const { tr } = useI18n();
  const [value, setValue] = useState('');
  const [remember, setRemember] = useState(false);
  const storage = useDbStore((st) => st.vault?.storage ?? 'unavailable');
  const ref = useRef(value);
  ref.current = value;
  useEffect(() => () => { ref.current = ''; }, []);
  // The question of an agent stands in a dialog, all others in a cell, a tab or a panel.
  const size = safeFocus ? 'md' : 'sm';
  const send = respond ?? reply(sessionId);
  const submit = () => { send({ promptId: prompt.id, values: [value], remember }); setValue(''); };
  const cancel = () => { send({ promptId: prompt.id, cancel: true }); setValue(''); };
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    const target = e.target as HTMLInputElement;
    if (e.key === 'Enter' && enterSubmitsPrompt(target)) { e.preventDefault(); submit(); }
    else if (e.key === 'Enter' && target.tagName === 'INPUT') e.preventDefault();
    if (e.key === 'Escape') { e.preventDefault(); cancel(); }
  };
  return (
    <form className="ssh-prompt" onSubmit={(e) => { e.preventDefault(); submit(); }} onKeyDown={onKey}>
      <div className="ssh-card-title">{tr('Hasło do bazy {name}', { name: prompt.connectionName })}</div>
      <div className="ssh-card-text">{`${prompt.user}@${prompt.endpoint}`}</div>
      {prompt.retry && <div className="ssh-error" role="alert">{tr('Nieprawidłowe hasło')}</div>}
      <Input type="password" autoComplete="off" aria-label={tr('Hasło')} autoFocus={!safeFocus} value={value} maxLength={4096} onChange={setValue} />
      {prompt.canSave && (
        <Checkbox checked={remember} onChange={setRemember} label={<>{tr('Zapisz hasło')}{storage === 'unavailable' && <span className="ssh-dim"> ({tr('do zakończenia unimux')})</span>}</>} />
      )}
      <div className="ssh-actions">
        <Button size={size} autoFocus={safeFocus} onClick={cancel}>{tr('Anuluj')}</Button>
        <Button type="submit" variant="primary" size={size}>{tr('Połącz')}</Button>
      </div>
    </form>
  );
}

/** The open question of a session, or nothing. Esc in it cancels the question, not a dialog around it (ui/layers.ts). */
export function DbLogin({ sessionId }: { sessionId: string | null | undefined }) {
  const { tr } = useI18n();
  const prompt = useDbStore((st) => (sessionId ? st.prompts[sessionId] ?? null : null));
  const storage = useDbStore((st) => (st.vault?.storage === 'unavailable' ? 'unavailable' : st.vault?.storage === 'keychain' ? 'keychain' : 'dpapi'));
  if (!sessionId || !prompt) return null;
  const respond = reply(sessionId);
  return (
    <div data-testid="db-login" data-kind={prompt.kind} data-ui-own-escape="" className={`db-login${prompt.kind === 'hostKey' && prompt.reason === 'changed' ? ' danger' : ''}`} role="group" aria-label={tr('Logowanie')}>
      {prompt.kind === 'dbPassword' ? <DbPasswordPrompt key={prompt.id} sessionId={sessionId} prompt={prompt} />
        : prompt.kind === 'hostKey' ? <HostKeyPrompt key={prompt.id} cellId={sessionId} prompt={prompt} respond={respond} />
          : <AuthPrompt key={prompt.id} cellId={sessionId} prompt={prompt} storage={storage} respond={respond} />}
    </div>
  );
}
