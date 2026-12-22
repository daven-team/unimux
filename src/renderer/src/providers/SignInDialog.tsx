// The sign-in window of a provider beyond Claude and Codex: its command in a terminal, a sign-in in the browser without a
// terminal (ACP), or an API key for the vault. The app decides when a sign-in is done; closing the window ends one that runs.
import { useEffect, useRef, useState } from 'react';
import type { MessageKey } from '../../../shared/i18n';
import { MAX_ENV_VALUE, providerDisplayName, providerSignInMethods, type ProviderId, type ProviderSignInState, type ProviderSignInStart } from '../../../shared/providers';
import type { ProviderSignInMethod } from '../../../shared/providers.gen';
import { useI18n } from '../i18n';
import { closeModal, useStore } from '../store';
import { terminals } from '../terminals/TerminalManager';
import { Button, Callout, Dialog, Field, Input, Spinner, toast } from '../ui';
import { signInMethodLabel } from './signIn';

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
        {methods.map((m, index) => (
          <Button key={index} testId={`provider-signin-choose-${index}`} onClick={() => setChosen(index)}>
            {tr(signInMethodLabel(m))}{m.command ? <> <code>{m.command}</code></> : null}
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
  const container = useRef<HTMLDivElement>(null);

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
        if (pty) terminals.ensure(pty, { fontSize: 13, agent: false });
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

  const ptyId = start?.ok ? start.ptyId : undefined;
  useEffect(() => {
    const el = container.current;
    if (!ptyId || !el) return;
    terminals.attach(ptyId, el);
    terminals.focus(ptyId);
    // Back from the browser: a code may have to be pasted into this terminal.
    const refocus = () => terminals.focus(ptyId);
    window.addEventListener('focus', refocus);
    return () => { window.removeEventListener('focus', refocus); terminals.detach(ptyId, el); };
  }, [ptyId]);

  const current = start?.ok && state?.sessionId === start.sessionId ? state : null;
  const phase = start && !start.ok ? 'failed' : current?.phase ?? 'running';
  const waiting = phase === 'running' || phase === 'browserOpened';

  useEffect(() => {
    if (phase !== 'done') return;
    const timer = setTimeout(closeModal, CLOSE_AFTER_SUCCESS_MS);
    return () => clearTimeout(timer);
  }, [phase]);

  let line: string;
  if (phase === 'done') line = tr('Zalogowano do {name}', { name });
  else if (phase === 'timeout') line = tr('Logowanie przerwane po 10 minutach');
  else if (phase === 'failed') line = start && !start.ok ? tr(START_ERRORS[start.error] ?? 'Logowanie nie powiodło się', { name }) : tr('Logowanie nie powiodło się');
  else if (phase === 'browserOpened') line = tr('Dokończ logowanie w przeglądarce. Okno zamknie się samo, gdy logowanie się powiedzie.');
  else line = tr('Czekam na logowanie…');

  return (
    <Dialog
      open
      onClose={closeModal}
      // A stray press or Esc must not end a sign-in that runs; "Anuluj" does.
      dismissable={!waiting}
      title={tr('Zaloguj się do {name}', { name })}
      size="lg"
      testId="dialog-provider-signin"
      footer={<>
        {phase === 'failed' || phase === 'timeout' ? <Button variant="primary" testId="provider-signin-retry" onClick={() => setAttempt((n) => n + 1)}>{tr('Spróbuj ponownie')}</Button> : null}
        <Button testId="provider-signin-cancel" onClick={closeModal}>{waiting ? tr('Anuluj') : tr('Zamknij')}</Button>
      </>}
    >
      {waiting && method.hint && <p className="providers-note">{tr('Wpisz {command} w terminalu, dokończ logowanie i zamknij program.', { command: method.hint })}</p>}
      {/* Esc belongs to the program in the terminal. */}
      {ptyId && <div data-testid="provider-signin-terminal" data-ui-own-escape="" className="providers-signin-terminal" ref={container} />}
      <div role="status" data-testid="provider-signin-status" data-phase={phase}>
        {waiting ? <span className="providers-signin-wait"><Spinner />{line}</span>
          : <Callout tone={phase === 'done' ? 'ok' : 'danger'}>{line}{phase === 'failed' && current?.message && current.message !== 'cancelled' ? `: ${current.message}` : ''}</Callout>}
      </div>
    </Dialog>
  );
}
