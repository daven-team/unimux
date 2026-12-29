// Passphrase, password and keyboard-interactive prompts inside an SSH cell (spec 10.3). Fields are cleared on submit and unmount.
import { Fragment, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { enterSubmitsPrompt, type SshPrompt, type SshVaultInfo } from '../../../../shared/ssh';
import { useI18n } from '../../i18n';
import { Button, Checkbox, Field, Input } from '../../ui';
import { promptReply, type PromptReply } from './promptReply';

type AuthKind = Extract<SshPrompt, { kind: 'passphrase' | 'password' | 'keyboard' | 'sudo' }>;

/**
 * In a cell (`cellId`) or, with `respond`, anywhere else that shows a login prompt (the SFTP view, 0.9.8). `safeFocus`
 * (1.2.8, an agent's question that pops up on its own): Cancel has the focus, not the field, so text typed for a terminal
 * and its Enter never go to the server as a password.
 */
export function AuthPrompt({ cellId, prompt, storage, respond, safeFocus = false }: { cellId: string; prompt: AuthKind; storage: SshVaultInfo['storage']; respond?: (reply: PromptReply) => void; safeFocus?: boolean }) {
  const { tr } = useI18n();
  // The question of an agent stands in a dialog, all others in a cell, a tab or a panel.
  const size = safeFocus ? 'md' : 'sm';
  const send = respond ?? promptReply(cellId);
  const fields = prompt.kind === 'keyboard' ? prompt.fields : [{ text: '', echo: false }];
  const [values, setValues] = useState<string[]>(() => fields.map(() => ''));
  const [remember, setRemember] = useState(prompt.kind === 'passphrase');
  const valuesRef = useRef(values);
  valuesRef.current = values;
  useEffect(() => () => { valuesRef.current.fill(''); }, []);

  const submit = () => {
    send({ promptId: prompt.id, values, ...(prompt.kind !== 'keyboard' && prompt.kind !== 'sudo' ? { remember } : {}) });
    setValues(fields.map(() => ''));
  };
  // The user's consent to use the host's saved login password for sudo this once (main fills it in, it never reaches the view).
  const useSaved = () => { send({ promptId: prompt.id, values: [''], useSaved: true }); setValues(fields.map(() => '')); };
  const cancel = () => { send({ promptId: prompt.id, cancel: true }); setValues(fields.map(() => '')); };
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    const target = e.target as HTMLInputElement;
    if (e.key === 'Enter' && enterSubmitsPrompt(target)) { e.preventDefault(); submit(); }
    // A button keeps its own Enter (Anuluj cancels, Połącz submits, the checkbox flips).
    else if (e.key === 'Enter' && target.tagName === 'INPUT') e.preventDefault();
    if (e.key === 'Escape') { e.preventDefault(); cancel(); }
  };
  const title = prompt.kind === 'passphrase' ? tr('Hasło do klucza {name}', { name: prompt.keyLabel })
    : prompt.kind === 'password' ? tr('Hasło dla {user}@{endpoint}', { user: prompt.user, endpoint: prompt.endpoint })
      : prompt.kind === 'sudo' ? tr('Hasło sudo dla {user}@{endpoint}', { user: prompt.user, endpoint: prompt.endpoint })
      : prompt.name || tr('Serwer prosi o dodatkowe dane');
  // No safe storage on this computer: "Zapisz hasło" still works, but only in memory until the app quits (D8, L21).
  const memoryOnly = storage === 'unavailable';

  return (
    <form className="ssh-prompt" onSubmit={(e) => { e.preventDefault(); submit(); }} onKeyDown={onKey}>
      <div data-testid="ssh-card-title" className="ssh-card-title">{title}</div>
      {prompt.kind === 'keyboard' && prompt.instructions && <p className="ssh-card-text">{prompt.instructions}</p>}
      {prompt.kind !== 'keyboard' && prompt.retry && <div data-testid="ssh-error" className="ssh-error" role="alert">{tr(prompt.kind === 'passphrase' ? 'Nieprawidłowe hasło klucza' : prompt.kind === 'sudo' ? 'Nieprawidłowe hasło sudo' : 'Nieprawidłowe hasło')}</div>}
      {fields.map((field, i) => {
        const input = (
          <Input type={prompt.kind === 'keyboard' && field.echo ? 'text' : 'password'} autoComplete="off" aria-label={field.text ? undefined : title} autoFocus={!safeFocus && i === 0}
            value={values[i] ?? ''} maxLength={1024} onChange={(value) => setValues((v) => v.map((x, j) => (j === i ? value : x)))} />
        );
        return field.text ? <Field key={i} label={field.text}>{input}</Field> : <Fragment key={i}>{input}</Fragment>;
      })}
      {prompt.kind === 'passphrase' && (
        <Checkbox testId="ssh-prompt-remember" checked={remember} onChange={setRemember} label={tr('Pamiętaj do zakończenia unimux')} />
      )}
      {prompt.kind === 'password' && (
        <span className="ssh-prompt-check" title={memoryOnly ? tr('Bezpieczne przechowywanie haseł jest niedostępne na tym komputerze - hasło zostanie zapamiętane tylko do zakończenia unimux') : undefined}>
          <Checkbox testId="ssh-prompt-remember" disabled={!prompt.canSave} checked={remember} onChange={setRemember}
            label={<>{tr('Zapisz hasło')}{memoryOnly && <span className="ssh-dim"> ({tr('do zakończenia unimux')})</span>}</>} />
        </span>
      )}
      {prompt.kind === 'sudo' && <p className="ssh-card-hint">{tr('Hasło sudo nie jest zapisywane.')}</p>}
      {/* Instead of typing: under the field, so the answers fit one row in every language. */}
      {prompt.kind === 'sudo' && prompt.canUseSaved && <Button size="sm" className="ssh-prompt-saved" onClick={useSaved}>{tr('Użyj zapisanego hasła logowania')}</Button>}
      <div className="ssh-actions">
        <Button size={size} autoFocus={safeFocus} onClick={cancel}>{tr('Anuluj')}</Button>
        <Button type="submit" variant="primary" size={size}>{tr('Połącz')}</Button>
      </div>
    </form>
  );
}
