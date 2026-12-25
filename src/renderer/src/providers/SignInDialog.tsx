// The sign-in window of a provider beyond Claude and Codex: its command (SignInScreen.tsx shows the terminal only when it has
// to), a sign-in in the browser without a terminal (ACP), or an API key for the vault. The app decides when a sign-in is done; closing the window ends one that runs.
import { useEffect, useState } from 'react';
import { AUX_TERMINAL, needsTerminal, withoutLinkSecrets } from '../../../shared/commandScreen';
import type { MessageKey } from '../../../shared/i18n';
import { MAX_ENV_VALUE, providerDisplayName, providerSignInMethods, type ProviderId, type ProviderSignInState, type ProviderSignInStart } from '../../../shared/providers';
import type { ProviderSignInMethod } from '../../../shared/providers.gen';
import { maskSecrets } from '../../../shared/secretMask';
import { SignInScreen } from '../components/SignInScreen';
import { useI18n } from '../i18n';
import { closeModal, useStore } from '../store';
import { terminals } from '../terminals/TerminalManager';
import { Button, Callout, Dialog, Field, Input, toast } from '../ui';
import { signInChoices, tellKeySaved } from './signIn';

const CLOSE_AFTER_SUCCESS_MS = 1200;

interface FormProps { id: ProviderId; name: string; method: ProviderSignInMethod }

/** `method`: the index of the way to sign in; without it the window asks when there are several. */
export function SignInDialog({ provider, method }: { provider: ProviderId; method?: number }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const methods = providerSignInMethods(provider, settings.customProviders);
  const [chosen, setChosen] = useState(method ?? (methods.length === 1 ? 0 : null));
  const name = providerDisplayName(provider, settings);
  const picked = chosen === null ? undefined : methods[chosen];
  if (chosen !== null && picked) {
    return picked.kind === 'apiKey' ? <ApiKeyForm id={provider} name={name} method={picked} /> : <SignInSession id={provider} name={name} method={picked} index={chosen} />;
  }
  return (
    <Dialog open onClose={closeModal} title={tr('Zaloguj się do {name}', { name })} testId="dialog-provider-signin" footer={<Button onClick={closeModal}>{tr('Anuluj')}</Button>}>
      <div className="providers-signin-methods">
        {signInChoices(methods).map(({ index, label, command }) => (
          <Button key={index} testId={`provider-signin-choose-${index}`} onClick={() => setChosen(index)}>
            {tr(label)}{command ? <> <code>{command}</code></> : null}
          </Button>
        ))}
      </div>
    </Dialog>
  );
}

function ApiKeyForm({ id, name, method }: FormProps) {
  const { tr } = useI18n();
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const key = value.trim();
  const save = async () => {
    if (!key || saving || !method.keyEnv) return;
    setSaving(true);
    // An error is never shown as it came: it could quote its arguments.
    const ok = await window.mc.providers.setSecret(id, method.keyEnv, key).then((answer) => answer.ok, () => false);
    setSaving(false);
    setFailed(!ok);
    if (!ok) return;
    toast({ tone: 'ok', text: tr('Zapisano klucz API') });
    tellKeySaved(id);
    closeModal();
  };
  return (
    <Dialog
      open
      onClose={closeModal}
      title={tr('Zaloguj się do {name}', { name })}
      testId="dialog-provider-signin"
      footer={<>
        <Button onClick={closeModal}>{tr('Anuluj')}</Button>
        <Button variant="primary" type="submit" form="provider-key-form" disabled={!key} loading={saving} testId="provider-key-save">{tr('Zapisz klucz')}</Button>
      </>}
    >
      <form id="provider-key-form" className="providers-form" noValidate onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field
          label={tr('Klucz API')}
          hint={tr('Trafia do sejfu unimux. Program dostaje go w zmiennej {name}.', { name: method.keyEnv ?? '' })}
          error={failed ? tr('Nie udało się zapisać sekretu. Spróbuj ponownie.') : null}
        >
          <Input type="password" value={value} maxLength={MAX_ENV_VALUE} autoComplete="off" autoFocus readOnly={saving} testId="provider-key" onChange={setValue} />
        </Field>
      </form>
    </Dialog>
  );
}

const START_ERRORS: Readonly<Partial<Record<string, MessageKey>>> = {
  notInstalled: '{name} nie jest zainstalowany',
  unavailable: 'Ten sposób logowania nie jest teraz dostępny.',
  unsupported: 'Ten sposób logowania nie jest teraz dostępny.',
};

function SignInSession({ id, name, method, index }: FormProps & { index: number }) {
  const { tr } = useI18n();
  /** The answer of the start; undefined while the app starts the sign-in. */
  const [start, setStart] = useState<ProviderSignInStart | undefined>(undefined);
  // The latest state may arrive before the start is answered, so it is matched to the session at render time.
  const [state, setState] = useState<ProviderSignInState | null>(null);
  /** "Spróbuj ponownie" starts the next one. */
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let session: string | null = null;
    let pty: string | undefined;
    setStart(undefined);
    const off = window.mc.on('providers:signin', (next) => { if (next.provider === id) setState(next); });
    window.mc.providers.signIn(id, index).catch((): ProviderSignInStart => ({ ok: false, error: 'spawn' })).then((answer) => {
      if (cancelled) {
        // Closed before the session was created: it ends as soon as it exists.
        if (answer.ok) window.mc.providers.cancelSignIn(answer.sessionId);
        return;
      }
      if (answer.ok) {
        session = answer.sessionId;
        pty = answer.ptyId;
        if (pty) terminals.ensure(pty, AUX_TERMINAL);
      }
      setStart(answer);
    });
    return () => {
      cancelled = true;
      off();
      if (session) window.mc.providers.cancelSignIn(session); // harmless after the end
      if (pty) terminals.dispose(pty);
    };
  }, [id, index, attempt]);

  const ptyId = start?.ok ? start.ptyId ?? null : null;
  const current = start?.ok && state?.sessionId === start.sessionId ? state : null;
  const phase = start && !start.ok ? 'failed' : current?.phase ?? 'running';
  const waiting = phase === 'running' || phase === 'browserOpened';

  useEffect(() => {
    if (phase !== 'done') return;
    const timer = setTimeout(closeModal, CLOSE_AFTER_SUCCESS_MS);
    return () => clearTimeout(timer);
  }, [phase]);

  let line = '';
  if (phase === 'done') line = tr('Zalogowano do {name}', { name });
  else if (phase === 'timeout') line = tr('Logowanie przerwane po 10 minutach');
  else if (phase === 'failed') line = start && !start.ok ? tr(START_ERRORS[start.error] ?? 'Logowanie nie powiodło się', { name })
    : ptyId && !current?.message ? tr('Program zakończył logowanie bez powodzenia. Spróbuj ponownie albo sprawdź w szczegółach, co napisał.') : tr('Logowanie nie powiodło się');
  // What the program said may quote an address with a code in it.
  const detail = phase === 'failed' && current?.message && current.message !== 'cancelled' ? `: ${maskSecrets(withoutLinkSecrets(current.message))}` : '';

  return (
    <Dialog
      open
      onClose={closeModal}
      // A stray press or Esc must not end a sign-in that runs; "Anuluj" and the X do.
      dismissable={!waiting}
      onCloseButton={closeModal}
      title={tr('Zaloguj się do {name}', { name })}
      initialFocus="dialog"
      className="auth-dialog"
      testId="dialog-provider-signin"
      footer={<>
        <Button testId="provider-signin-cancel" onClick={closeModal}>{waiting ? tr('Anuluj') : tr('Zamknij')}</Button>
        {phase === 'failed' || phase === 'timeout' ? <Button variant="primary" testId="provider-signin-retry" onClick={() => setAttempt((n) => n + 1)}>{tr('Spróbuj ponownie')}</Button> : null}
      </>}
    >
      <SignInScreen
        provider={id} ptyId={ptyId} command={method.command ?? undefined} isWaiting={waiting} browserOpened={phase === 'browserOpened'}
        inTerminal={needsTerminal(method)} hint={method.hint}
        result={<Callout tone={phase === 'done' ? 'ok' : 'danger'}>{line}{detail}</Callout>} isFailure={phase !== 'done'}
        status={{ 'data-testid': 'provider-signin-status', 'data-phase': phase }} terminalTestId="provider-signin-terminal"
      />
    </Dialog>
  );
}
