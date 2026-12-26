// The API key of a provider: it goes to the encrypted vault and is never shown again.
import { useEffect, useRef, useState } from 'react';
import { MAX_ENV_VALUE } from '../../../shared/providers';
import { useI18n } from '../i18n';
import { Button, Input, toast, useConfirm } from '../ui';
import { DetailRow } from './DetailRow';

type Tr = ReturnType<typeof useI18n>['tr'];
export const removalQuestion = (tr: Tr) => ({ title: tr('Usunąć klucz API?'), message: tr('Zapisany klucz API zostanie usunięty.'), confirmLabel: tr('Usuń klucz'), tone: 'danger' as const });

/** `hasGateway`: the key goes to the gateway of the environment. `onStore` saves the key, or removes it (null), and answers whether it went well. `hasAccount`: the program can also run with an account, which the key replaces. `isSaved`: null until the vault answered. */
export function ApiKeyRow({ isSaved, hasAccount, hasGateway, onStore }: { isSaved: boolean | 'unread' | null; hasAccount: boolean; hasGateway: boolean; onStore: (value: string | null) => Promise<boolean> }) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  /** What is typed; null while nobody types. */
  const [typed, setTyped] = useState<string | null>(null);
  const [isBusy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const isTyping = typed !== null;
  const wasTyping = useRef(false);
  useEffect(() => {
    if (wasTyping.current && !isTyping) button.current?.focus();
    wasTyping.current = isTyping;
  }, [isTyping]);

  const cancel = () => { setTyped(null); setError(null); };
  const store = async (value: string | null): Promise<boolean> => {
    setBusy(true);
    const ok = await onStore(value);
    setBusy(false);
    return ok;
  };
  const save = async () => {
    const key = typed?.trim();
    if (!key || isBusy) return;
    if (!(await store(key))) return setError(tr('Nie udało się zapisać klucza. Spróbuj ponownie.'));
    cancel();
    toast({ tone: 'ok', text: tr('Zapisano klucz API') });
  };
  const remove = async () => {
    if (!(await confirm(removalQuestion(tr)))) return;
    setError((await store(null)) ? null : tr('Nie udało się usunąć klucza. Spróbuj ponownie.'));
  };
  const isThere = isSaved === true;
  const toGateway = tr('Klucz trafia do bramki ustawionej w „Zaawansowane”.');
  const saved = hasGateway ? toGateway : hasAccount ? tr('Klucz działa zamiast konta. Płacisz według cennika API.') : tr('Klucz zapisany');
  return (
    <form noValidate onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <DetailRow
        title={tr('Klucz API')}
        testId="provider-key-row"
        note={error ?? (isTyping && hasGateway ? toGateway : null)}
        action={isTyping
          ? <>
            <Button size="sm" variant="ghost" onClick={cancel}>{tr('Anuluj')}</Button>
            <Button size="sm" type="submit" disabled={!typed.trim()} loading={isBusy} testId="provider-api-key-save">{tr('Zapisz')}</Button>
          </>
          : isSaved !== null && <Button ref={button} size="sm" loading={isBusy} keepsFocus testId={isThere ? 'provider-api-key-remove' : 'provider-api-key-add'} onClick={() => { if (isThere) void remove(); else setTyped(''); }}>{isThere ? tr('Usuń klucz') : tr('Dodaj klucz')}</Button>}
      >
        {isTyping
          ? <Input type="password" value={typed} maxLength={MAX_ENV_VALUE} autoComplete="off" autoFocus readOnly={isBusy} aria-label={tr('Klucz API')} testId="provider-api-key" onChange={(next) => { setTyped(next); setError(null); }}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); cancel(); } }} />
          : <span>{isThere ? saved : isSaved === 'unread' ? tr('Nie udało się odczytać listy sekretów.') : isSaved === false && tr('Brak klucza')}</span>}
      </DetailRow>
    </form>
  );
}
