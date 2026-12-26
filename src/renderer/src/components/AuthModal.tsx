import { useEffect, useState } from 'react';
import type { LoginState, LoginTarget } from '../../../shared/accounts';
import { CODEX_PROFILE_LOGIN } from '../../../shared/codexAccounts';
import { AUX_TERMINAL } from '../../../shared/commandScreen';
import { CLI_NAMES } from '../../../shared/cliStatus';
import { swapErrorKey, swapErrorText } from '../../../shared/swapMessages';
import { offerInstall } from '../actions';
import { useI18n } from '../i18n';
import { useUsage } from '../usage';
import { closeModal, setUi, toast } from '../store';
import { terminals } from '../terminals/TerminalManager';
import { Button, Callout, Dialog } from '../ui';
import { SignInScreen } from './SignInScreen';

const CLOSE_AFTER_SUCCESS_MS = 1200;

/** The login commands as the details show them (login/mod.rs runs them). */
const loginCommand = (provider: 'claude' | 'codex', target: LoginTarget): string =>
  provider === 'claude' ? 'claude auth login --claudeai' : target.type === 'main' ? 'codex login' : CODEX_PROFILE_LOGIN;

/** Sign-in window: the provider's login command runs in a terminal out of sight (SignInScreen.tsx) and main tells how it ends. */
export function AuthModal({ provider, target }: { provider: 'claude' | 'codex'; target: LoginTarget }) {
  const { tr } = useI18n();
  const [ptyId, setPtyId] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [startFailed, setStartFailed] = useState(false);
  /** Why the main process refused to start the login (a swap runs or is unresolved), if it did. */
  const [refusal, setRefusal] = useState<'busy' | 'pending' | 'backup' | 'restore' | 'readOnly' | 'cliMissing' | null>(null);
  /** "Set as main" of the new account is running. */
  const [makingMain, setMakingMain] = useState(false);
  /** `backup` refusal: the outgoing main account whose sign-in could not be backed up. */
  const [refusalEmail, setRefusalEmail] = useState('');
  /** "Spróbuj ponownie" starts the next one. */
  const [attempt, setAttempt] = useState(0);
  // The latest state may arrive before startLogin resolves, so it is matched to the session at render time.
  const [state, setState] = useState<LoginState | null>(null);
  // A first main Claude login (nothing detected when the window opened) gets "sign in" instead of "sign in again".
  const { providers, setAside = [] } = useUsage();
  const [hadMain] = useState(() => providers.some((usage) => usage.provider === 'claude' && usage.active && usage.status !== 'signedOut'));

  useEffect(() => {
    // Per-effect locals: a StrictMode re-run must not share them with the cleaned-up run.
    let cancelled = false;
    let session: string | null = null;
    let pty: string | null = null;
    setPtyId(null);
    setSessionId(null);
    setStartFailed(false);
    setRefusal(null);
    setState(null);
    const off = window.mc.on('auth:state', (s) => setState(s));
    void window.mc.startLogin({ provider, target }).then((res) => {
      if (!res.ok) {
        if (!cancelled) {
          setStartFailed(true);
          if (res.error === 'busy' || res.error === 'pending' || res.error === 'backup' || res.error === 'restore' || res.error === 'readOnly' || res.error === 'cliMissing') setRefusal(res.error);
          setRefusalEmail(res.email ?? '');
        }
        return;
      }
      if (cancelled) {
        // Closed before the session was created: cancel it as soon as it exists.
        window.mc.cancelLogin(res.sessionId);
        return;
      }
      session = res.sessionId;
      pty = res.ptyId;
      terminals.ensure(res.ptyId, AUX_TERMINAL);
      setSessionId(res.sessionId);
      setPtyId(res.ptyId);
    }).catch(() => {
      if (!cancelled) setStartFailed(true);
    });
    return () => {
      cancelled = true;
      off();
      if (session) window.mc.cancelLogin(session); // harmless after success
      if (pty) terminals.dispose(pty);
    };
  }, [provider, target, attempt]);

  const current = state && state.sessionId === sessionId ? state : null;
  const status = startFailed ? 'failed' : current?.status ?? 'waiting';
  /** A new account while Claude Code has no main login: the window stays open and offers to make it main. */
  const offerMain = status === 'success' && current?.offerMain === true && !!current.recordId;

  useEffect(() => {
    if (status !== 'success' || offerMain) return;
    const timer = setTimeout(closeModal, CLOSE_AFTER_SUCCESS_MS);
    return () => clearTimeout(timer);
  }, [status, offerMain]);

  const cliName = CLI_NAMES[provider];
  /** The CLI is not installed: the install window opens and starts this very login once it succeeds. */
  const install = () => { closeModal(); offerInstall(provider, { provider, target }); };
  /** This window speaks of the account that Claude Code uses, never of a "main" one: the shared texts do. */
  const swapFailure = (error: unknown, email?: string): string => {
    if (error === 'sameAccount' && email) return tr('Claude Code już używa tego konta ({email}).', { email });
    // Without the name of the account it is only about Claude Code.
    const text = error === 'locked' ? { key: swapErrorKey(error) } : swapErrorText({ error, email });
    return text.key === swapErrorKey('invalid') ? tr('Nie udało się zmienić konta w Claude Code.') : tr(text.key, 'params' in text ? text.params : undefined);
  };
  const makeMain = async () => {
    const id = current?.recordId;
    if (!id || makingMain) return;
    setMakingMain(true);
    try {
      const result = await window.mc.makeMainAccount(id);
      if (result.ok) { toast(result.email ? tr('Claude Code używa teraz konta {email}', { email: result.email }) : tr('Claude Code używa teraz tego konta')); closeModal(); }
      else toast(swapFailure(result.error, result.email ?? current?.email), 'error');
    } catch {
      toast(tr('Nie udało się zmienić konta w Claude Code.'), 'error');
    } finally {
      setMakingMain(false);
    }
  };

  const title = provider === 'codex'
    ? target.type === 'new' ? tr('Dodaj konto Codex') : tr('Zaloguj się do Codex')
    : target.type === 'new' ? tr('Dodaj konto Claude') : target.type === 'main' && !hadMain ? tr('Zaloguj się do Claude') : tr('Zaloguj ponownie do Claude');
  const email = current?.email ?? '';
  const waiting = status === 'waiting';
  /** `restore` refusal: the set-aside card the login was for, named when its e-mail is known. */
  const parkedEmail = target.type === 'account' ? setAside.find((card) => card.recordId === target.id)?.email : undefined;

  const isFirstStep = refusal === 'cliMissing';
  let line = '';
  if (offerMain) line = email
    ? tr('Dodano konto {email}. Używać go w Claude Code?', { email })
    : tr('Dodano konto. Używać go w Claude Code?');
  else if (status === 'success') line = email ? tr('Zalogowano jako {email}', { email }) : tr('Zalogowano.');
  else if (status === 'duplicate' && email && current?.duplicateOf === 'main') line = tr('Claude Code już używa tego konta ({email}).', { email });
  else if (status === 'duplicate' && email) line = tr('To konto jest już dodane ({email}).', { email });
  else if (startFailed && refusal === 'cliMissing') line = tr('Najpierw zainstaluj {name}.', { name: cliName });
  else if (status === 'mismatch' && email && current?.expected) line = tr('Zalogowano jako {email}, a ta karta należy do {expected}. Nic nie zmieniono.', { email, expected: current.expected });
  else if (status === 'mismatch' && current?.expected) line = tr('Zalogowano na inne konto niż {expected}. Nic nie zmieniono.', { expected: current.expected });
  else if (startFailed && refusal === 'readOnly') line = tr('Nie można zapisać nowego logowania: pliku kont aplikacji nie da się bezpiecznie odczytać. Napraw albo usuń ten plik (szczegóły na stronie Użycie) i uruchom aplikację ponownie.');
  else if (startFailed && refusal === 'backup') line = refusalEmail
    ? tr('Nie udało się zapisać kopii obecnego logowania ({email}), więc logowanie nie zostało rozpoczęte. Spróbuj za chwilę.', { email: refusalEmail })
    : tr('Nie udało się zapisać kopii obecnego logowania, więc logowanie nie zostało rozpoczęte. Spróbuj za chwilę.');
  else if (startFailed && refusal === 'restore') line = parkedEmail
    ? tr('Nie udało się przywrócić poprzedniego logowania karty {expected}. Karta została odłożona i nie będzie odnawiana, a aplikacja ponowi przywracanie.', { expected: parkedEmail })
    : tr('Nie udało się przywrócić poprzedniego logowania tej karty. Karta została odłożona i nie będzie odnawiana, a aplikacja ponowi przywracanie.');
  else if (startFailed && refusal) line = tr(swapErrorKey(refusal));
  else if (status === 'failed' && current?.error === 'restore') line = current.expected
    ? tr('Nie udało się przywrócić poprzedniego logowania karty {expected}. Karta została odłożona i nie będzie odnawiana, a aplikacja ponowi przywracanie.', { expected: current.expected })
    : tr('Nie udało się przywrócić poprzedniego logowania tej karty. Karta została odłożona i nie będzie odnawiana, a aplikacja ponowi przywracanie.');
  else if (status === 'failed' || status === 'duplicate' || status === 'mismatch') {
    line = current?.error === 'timeout' ? tr('Upłynął czas na logowanie.')
      : current?.error === 'exited' ? tr('Program zakończył logowanie bez powodzenia. Spróbuj ponownie albo sprawdź w szczegółach, co napisał.')
      : current?.error === 'identity' && current.expected ? tr('Nie udało się potwierdzić, na jakie konto zalogowano kartę {expected}. Poprzednie logowanie karty zostało przywrócone.', { expected: current.expected })
        : current?.error === 'identity' ? tr('Nie udało się odczytać konta po zalogowaniu.')
        : tr('Logowanie nie powiodło się.');
  }

  return (
    <Dialog
      open
      onClose={closeModal}
      // A stray press or Esc must not end a sign-in that runs; "Anuluj" and the X do.
      dismissable={!waiting}
      onCloseButton={closeModal}
      title={title}
      initialFocus="dialog"
      testId="dialog-auth"
      className="auth-dialog"
      footer={<>
        <Button testId="dialog-auth-cancel" onClick={closeModal}>{waiting ? tr('Anuluj') : offerMain ? tr('Nie teraz') : tr('Zamknij')}</Button>
        {status === 'failed' && refusal !== 'cliMissing' && refusal !== 'readOnly' && <Button testId="dialog-auth-retry" variant="primary" onClick={() => setAttempt((n) => n + 1)}>{tr('Spróbuj ponownie')}</Button>}
        {refusal === 'cliMissing' && <Button testId="dialog-auth-install" variant="primary" onClick={install}>{tr('Zainstaluj {name}', { name: cliName })}</Button>}
        {offerMain && <Button testId="dialog-auth-make-main" variant="primary" loading={makingMain} onClick={() => void makeMain()}>{tr('Używaj tego konta')}</Button>}
        {status === 'mismatch' && !!current?.expected && <Button testId="dialog-auth-add-new" variant="primary" onClick={() => setUi({ modal: { kind: 'auth', provider, target: { type: 'new' } } })}>{tr('Dodaj jako nowe konto')}</Button>}
      </>}
    >
      {/* Refused up front: nothing runs, so the reason is all there is. */}
      <SignInScreen
        provider={provider} ptyId={ptyId} command={loginCommand(provider, target)} isWaiting={waiting} takesCode={provider === 'claude'}
        // A program that is not there yet is a step to make, not a failure.
        result={isFirstStep ? <strong>{line}</strong> : <Callout tone={status === 'success' ? 'ok' : 'danger'}>{line}</Callout>} isFailure={status !== 'success' && !isFirstStep}
        status={{ 'data-testid': 'dialog-auth-status', 'data-state': waiting ? 'wait' : status === 'success' ? 'ok' : 'bad' }} terminalTestId="auth-terminal"
      />
    </Dialog>
  );
}
