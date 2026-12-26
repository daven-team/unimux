// What the forms of a host and of an identity share: the password (write-only: a saved one is a mask, its value never comes back,
// D6), the key, and the user name with the identities that match it.
import { useContext, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { READ_ONLY_VAULT_HINT } from '../../../../shared/ssh';
import { identityCredential, identityCredentialText, matchIdentities, type SshIdentity } from '../../../../shared/sshIdentity';
import { useI18n } from '../../i18n';
import { NewFormContext } from '../../shell/formRegistry';
import { openNewForm } from '../../shell/formStore';
import { useSshStore } from '../../sshStore';
import { detachedId } from '../../windowRole';
import { Field, Icon, IconButton, Input, Select } from '../../ui';
import { keyName } from './keyType';
import type { NewKeyStart } from './NewKey';

/** What is typed is stored with the form. */
export function PasswordField({ value, onChange, isSaved, isLocked }: { value: string; onChange: (value: string) => void; isSaved: boolean; isLocked: boolean }) {
  const { tr } = useI18n();
  const readOnly = useSshStore((st) => !!st.vault?.readOnly);
  const isForNow = useSshStore((st) => st.vault?.storage === 'unavailable');
  return (
    <Field label={tr('Hasło')}
      error={isLocked && !value ? tr('Nie można odczytać tego sekretu na tym komputerze. Usuń go i dodaj ponownie.') : undefined}
      hint={readOnly ? tr(READ_ONLY_VAULT_HINT) : isForNow ? tr('Tylko do zamknięcia aplikacji') : undefined}>
      <Input type="password" autoComplete="off" testId="ssh-field-password" data-field="password" data-state={isSaved ? 'saved' : undefined} value={value} maxLength={1024} disabled={readOnly}
        placeholder={isSaved ? '••••••••••' : ''} title={isSaved ? tr('Hasło zapisane') : undefined} onChange={onChange} />
    </Field>
  );
}

const NEW_KEY = ':new';

/** The key of a host or an identity. A new one is made in its own tab, which only the main window has, and this field takes it when it is there. */
export function KeyField({ keyId, onChange }: { keyId?: string; onChange: (keyId: string | undefined) => void }) {
  const { tr } = useI18n();
  const keys = useSshStore((st) => st.vault?.keys) ?? [];
  const readOnly = useSshStore((st) => !!st.vault?.readOnly);
  const form = useContext(NewFormContext)?.kind;
  /** Takes the new key while this field is here. */
  const take = useRef<((keyId: string) => void) | null>(null);
  take.current = onChange;
  useEffect(() => () => { take.current = null; }, []);
  const makeKey = () => openNewForm('sshKey', { form, onMade: (made) => { take.current?.(made); return take.current !== null; } } satisfies NewKeyStart);
  return (
    <Field label={tr('Klucz')}>
      <Select testId="ssh-field-key" value={keyId ?? ''} onChange={(e) => { if (e.target.value === NEW_KEY) makeKey(); else onChange(e.target.value || undefined); }}>
        <option value="">{tr('Brak')}</option>
        {keys.map((key) => <option key={key.id} value={key.id}>{`${key.label} (${keyName(key.type)})`}</option>)}
        {keyId && !keys.some((key) => key.id === keyId) && <option value={keyId}>{tr('Klucz przypisany do hosta nie istnieje')}</option>}
        {!readOnly && detachedId === null && <option value={NEW_KEY}>{tr('Nowy klucz...')}</option>}
      </Select>
    </Field>
  );
}

/**
 * The user name with the identities that match it (focus or typing opens the list). Arrows move, Enter picks the highlighted
 * identity (with none highlighted Enter submits the form as usual), Esc closes the list and not the form.
 */
export function UsernameField({ value, onChange, onPick, identities, error }: {
  value: string; onChange: (value: string) => void; onPick: (identity: SshIdentity) => void; identities: readonly SshIdentity[]; error?: string;
}) {
  const { tr } = useI18n();
  const saved = useSshStore((st) => st.vault?.savedIdentityPasswords);
  const keys = useSshStore((st) => st.vault?.keys);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const listId = useId();
  const matches = matchIdentities(identities, value);
  const shown = open && matches.length > 0;
  const keyIds = (keys ?? []).map((k) => k.id);
  const close = () => { setOpen(false); setActive(-1); };
  const pick = (identity: SshIdentity) => { close(); onPick(identity); };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!matches.length) return;
      e.preventDefault();
      setOpen(true);
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive((n) => (n < 0 ? (step > 0 ? 0 : matches.length - 1) : (n + step + matches.length) % matches.length));
    } else if (e.key === 'Enter' && shown && matches[active]) {
      e.preventDefault();
      pick(matches[active]);
    } else if (e.key === 'Escape' && shown) {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };
  return (
    <Field label={tr('Użytkownik')} error={error} className="ssh-user">
      <Input testId="ssh-field-username" data-field="username" value={value} autoComplete="off" maxLength={64}
        role="combobox" aria-autocomplete="list" aria-expanded={shown} aria-controls={shown ? listId : undefined}
        aria-activedescendant={shown && active >= 0 ? `${listId}-${active}` : undefined}
        onChange={(next) => { onChange(next); setOpen(true); setActive(-1); }}
        onFocus={() => setOpen(true)} onBlur={close} onKeyDown={onKeyDown} />
      {shown && (
        <ul className="ssh-suggest" role="listbox" id={listId} aria-label={tr('Tożsamości')}>
          {matches.map((identity, n) => (
            <li key={identity.id} id={`${listId}-${n}`} role="option" aria-selected={n === active}
              // The input keeps the focus (a blur would close the list before the click lands).
              onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setActive(n)} onClick={() => pick(identity)}>
              <Icon name="identity" size={14} />
              <span className="ssh-suggest-text">
                <span className="ssh-suggest-name">{identity.label}</span>
                <span className="ssh-suggest-meta">{identity.username} · {tr(identityCredentialText(identityCredential(identity, saved ?? [], keyIds)))}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Field>
  );
}

/** A picked identity in the place of the user name, the password and the key; × gives the host its own fields back. */
export function IdentityChip({ identity, onDetach }: { identity: SshIdentity; onDetach: () => void }) {
  const { tr } = useI18n();
  return (
    <div className="ssh-chosen" role="group" aria-label={tr('Tożsamość')} title={`${identity.label} · ${identity.username}`}>
      <Icon name="identity" size={14} />
      <span className="ssh-chosen-name">{identity.label}</span>
      <span className="ssh-chosen-meta">{identity.username}</span>
      <IconButton icon="close" size="sm" label={tr('Odłącz tożsamość')} onClick={onDetach} />
    </div>
  );
}
