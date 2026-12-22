import { useEffect, useRef, useState, type ReactNode } from 'react';
import { nodeMajor, NPM_NODE_MIN, type InstallOptions, type InstallReason, type InstallState } from '../../../shared/cliInstall';
import { isCliId, type InstallMethod } from '../../../shared/cliStatus';
import { providerProgram, providerSignInMethods, type ProviderId } from '../../../shared/providers';
import { recheckCli, showCliInstructions } from '../actions';
import { openProviderSignIn } from '../providers/signIn';
import { useI18n } from '../i18n';
import { askChoice, getUi, setUi, toast, useStore } from '../store';
import { terminals } from '../terminals/TerminalManager';
import { useUsage } from '../usage';
import { Badge, Button, Callout, Dialog, Spinner } from '../ui';
import './authDialog.css';

/** Closes the install window (and drops the terminal with it). */
export const closeInstall = (): void => setUi({ install: null });

type Session = { sessionId: string; ptyId: string };

/** After a successful install opened for a login: how long the result stays on screen before that login starts. */
const CONTINUE_AFTER_MS = 1500;

const METHOD_NAMES: Partial<Record<InstallMethod, string>> = { winget: 'WinGet', brew: 'Homebrew', npm: 'npm', scoop: 'Scoop' };

/**
 * Guided install of a missing agent CLI. Step 1 lists only the methods that can work on this computer, each with its
 * exact command; nothing runs before "Zainstaluj". A manual method has no command: it shows the vendor's page. Step 2 runs
 * the command in a visible embedded terminal and follows the main process' progress. The renderer only ever names
 * {cli, method}; main owns the command text. An update of an installed CLI starts on the provider's page: the window opens at
 * step 2 with its running session and has nothing to choose.
 */
export function InstallModal({ cli }: { cli: ProviderId }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const { name, command } = providerProgram(cli, settings);
  const [options, setOptions] = useState<InstallOptions | null | undefined>(undefined);
  const [method, setMethod] = useState<InstallMethod | null>(null);
  const [starting, setStarting] = useState(false);
  /** The running update this window was opened for. */
  const [updating] = useState(() => { const { install } = getUi(); return install?.cli === cli ? install.update : undefined; });
  const [session, setSession] = useState<Session | null>(updating ?? null);
  const [state, setState] = useState<InstallState | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<Session | null>(null);
  /** This instance is on screen; a start that resolves after it was closed is cancelled instead of adopted. */
  const mounted = useRef(false);
  const { providers } = useUsage();
  /** The login this window was opened for (the CLI was missing); it starts by itself once the install succeeded. */
  const then = useStore((st) => st.ui.install?.then);

  const loadOptions = () => {
    setOptions(undefined);
    void window.mc.installOptions(cli).then((answer) => {
      const result = answer && 'options' in answer ? answer : null; // turned off meanwhile: nothing to choose from
      setOptions(result);
      setMethod((current) => (current && result?.options.some((o) => o.method === current) ? current : result?.options[0]?.method ?? null));
    }).catch(() => setOptions(null));
  };

  useEffect(() => {
    // The latest state may arrive before startInstall resolves, so it is matched to the session at render time.
    mounted.current = true;
    const off = window.mc.on('install:state', (next) => setState(next));
    if (updating) {
      terminals.ensure(updating.ptyId, { fontSize: 13, agent: false });
      sessionRef.current = updating;
    } else loadOptions();
    // An install that is already running (window reopened, or opened while one started) is shown, not refused as "busy".
    void window.mc.installCurrent().then((active) => {
      if (!active || active.cli !== cli || !mounted.current || sessionRef.current) return;
      terminals.ensure(active.ptyId, { fontSize: 13, agent: false });
      sessionRef.current = { sessionId: active.sessionId, ptyId: active.ptyId };
      setSession(sessionRef.current);
      setMethod(active.method);
      setOptions((current) => current ?? { cli, options: [{ method: active.method, command: active.command }] });
    }).catch(() => undefined);
    return () => {
      mounted.current = false;
      off();
      const active = sessionRef.current;
      if (active) { window.mc.cancelInstall(active.sessionId); terminals.dispose(active.ptyId); } // harmless after the end
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cli]);

  const live = session && state && state.sessionId === session.sessionId ? state : null;
  const status: 'choose' | 'running' | 'succeeded' | 'failed' = !session ? 'choose' : live?.status ?? 'running';
  const locked = starting || status === 'running';

  useEffect(() => {
    // The pending login (`then`) and the update stay with the window.
    setUi((ui) => ({ install: { ...(ui.install?.cli === cli ? ui.install : {}), cli, locked } }));
  }, [cli, locked]);

  const succeeded = live?.status === 'succeeded';
  useEffect(() => {
    if (!succeeded || !then) return;
    const timer = setTimeout(() => setUi({ install: null, modal: { kind: 'auth', provider: then.provider, target: then.target } }), CONTINUE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [succeeded, then]);

  /** Another provider than Claude and Codex: whether its sign-in comes next (not after an update, nor when a key is stored). */
  const signInMethods = isCliId(cli) || updating ? 0 : providerSignInMethods(cli, settings.customProviders).length;
  const [needsSignIn, setNeedsSignIn] = useState(false);
  useEffect(() => {
    if (!succeeded || !signInMethods) return;
    let alive = true;
    const signedIn = async () => (await window.mc.providers.list()).some((view) => view.id === cli && view.signedIn);
    void signedIn().catch(() => false).then((yes) => { if (alive) setNeedsSignIn(!yes); });
    return () => { alive = false; };
  }, [succeeded, signInMethods, cli]);
  const signIn = () => { closeInstall(); openProviderSignIn(cli); };

  useEffect(() => {
    const el = container.current;
    if (!session || !el) return;
    terminals.attach(session.ptyId, el);
    terminals.focus(session.ptyId);
    return () => terminals.detach(session.ptyId, el);
  }, [session, status === 'choose']);

  const dropSession = () => {
    const active = sessionRef.current;
    if (active) terminals.dispose(active.ptyId);
    sessionRef.current = null;
    setSession(null);
    setState(null);
  };

  const begin = async (chosen: InstallMethod) => {
    if (starting) return;
    setRefusal(null);
    setStarting(true);
    dropSession();
    let result: Awaited<ReturnType<typeof window.mc.startInstall>>;
    try { result = await window.mc.startInstall({ cli, method: chosen }); } catch { result = { ok: false, error: 'spawn' }; }
    setStarting(false);
    if (!result.ok) { setRefusal(result.error); return; }
    // The window may have been closed while the request was in flight.
    if (!mounted.current) { window.mc.cancelInstall(result.sessionId); return; }
    const next = { sessionId: result.sessionId, ptyId: result.ptyId };
    terminals.ensure(next.ptyId, { fontSize: 13, agent: false });
    sessionRef.current = next;
    setSession(next);
  };

  // A running install is never dismissed by accident: Esc and a press beside the window do nothing until it ends, and the X
  // asks first.
  const dismiss = () => { if (!getUi().install?.locked) closeInstall(); };

  const stop = async () => {
    const choice = await askChoice(tr('Przerwać instalację?'), tr('Instalacja {name} zostanie przerwana, a uruchomione procesy zatrzymane.', { name }), [
      { label: tr('Kontynuuj'), value: 'continue' },
      { label: tr('Przerwij instalację'), value: 'stop', danger: true },
    ]);
    if (choice !== 'stop') return;
    if (sessionRef.current) window.mc.cancelInstall(sessionRef.current.sessionId);
    closeInstall();
  };

  const chooseAnother = () => { dropSession(); loadOptions(); };

  /** The login windows are for Claude and Codex accounts. */
  const loginOf = then?.provider ?? (isCliId(cli) ? cli : null);
  const needsLogin = !!loginOf && !providers.some((usage) => usage.provider === cli && usage.status !== 'signedOut');
  const login = () => { if (loginOf) setUi({ install: null, modal: { kind: 'auth', provider: loginOf, target: then?.target ?? { type: 'main' } } }); };
  const recheck = async () => {
    await recheckCli(cli);
    if (getUi().cliStatus[cli]?.state === 'found') { toast(tr('Wykryto: {name}', { name })); closeInstall(); }
    else toast(tr('Nadal nie znaleziono: {name}', { name }));
  };
  const copyDir = (dir: string) => {
    window.mc.clipboardWrite(dir);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const methodLabel = (m: InstallMethod) => {
    if (m === 'native' || m === 'script') return tr('Oficjalny instalator');
    return m === 'manual' ? tr('Instalacja ręczna') : METHOD_NAMES[m] ?? m;
  };
  const methodText = (m: InstallMethod) => {
    if (m === 'native' || m === 'script') return tr('Skrypt instalacyjny producenta. Instaluje w katalogu użytkownika, bez uprawnień administratora.');
    if (m === 'npm') return tr('Instalacja globalna przez npm.');
    if (m === 'manual') return tr('Producent nie podaje polecenia instalacji. Zainstaluj program według jego strony, potem wróć do unimux.');
    return tr('Menedżer pakietów systemu. Aktualizacje wykonujesz ręcznie.');
  };
  const hasInstaller = !!options?.options.some((option) => option.method === 'native' || option.method === 'script');
  const manual = method === 'manual';
  const reasonText = (reason: InstallReason, dir?: string): string => {
    switch (reason) {
      case 'network': return tr('Nie udało się pobrać instalatora. Sprawdź połączenie z internetem i spróbuj ponownie.');
      case 'proxy': return tr('Pobieranie zostało odrzucone (błąd 403 albo strona HTML zamiast instalatora). Zwykle blokuje je sieć firmowa lub proxy.');
      case 'permission': return hasInstaller ? tr('Brak uprawnień do zapisu w katalogu docelowym. Wybierz oficjalny instalator, który instaluje w katalogu użytkownika (nie używaj sudo).')
        : tr('Brak uprawnień do zapisu w katalogu docelowym. Szczegóły są w terminalu.');
      case 'npmMissing': return tr('Nie znaleziono npm. Zainstaluj Node.js albo wybierz inny sposób instalacji.');
      case 'policy': return tr('Zasady wykonywania skryptów blokują uruchomienie. Wybierz inny sposób instalacji albo skorzystaj z instrukcji.');
      case 'notOnPath': return dir
        ? tr('Instalator zakończył się bez błędu, ale polecenie „{command}” nadal nie jest widoczne. Sprawdź katalog {dir} i dodaj go do PATH.', { command, dir })
        : tr('Instalator zakończył się bez błędu, ale polecenie „{command}” nadal nie jest widoczne. Dodaj katalog instalacji do PATH i sprawdź ponownie.', { command });
      case 'timeout': return tr('Instalacja trwała zbyt długo i została przerwana.');
      case 'aborted': return tr('Instalacja została przerwana w terminalu (Ctrl+C).');
      default: return tr('Polecenie zakończyło się błędem. Szczegóły są w terminalu.');
    }
  };
  const refusalText = (code: string) => (code === 'busy' ? tr('Inna instalacja jest w toku. Poczekaj, aż się zakończy.')
    : code === 'unavailable' ? tr('Ten sposób instalacji nie jest dostępny na tym komputerze.') : tr('Nie udało się uruchomić instalacji.'));

  const title = updating ? tr('Aktualizacja: {name}', { name }) : tr('Zainstaluj {name}', { name });
  const doneText = (version: string | undefined) => {
    if (!version) return tr('Zainstalowano {name}.', { name });
    return updating ? tr('Zaktualizowano {name} do {version}', { name, version }) : tr('Zainstalowano {name} {version}', { name, version });
  };
  const ranCommand = updating?.command ?? options?.options.find((option) => option.method === method)?.command;
  const npmSelected = method === 'npm' && options?.options.some((option) => option.method === 'npm');
  const major = nodeMajor(options?.nodeVersion);

  const pathNote = (dir: string, text: ReactNode) => (
    <div className="auth-row">
      {text}
      <Button size="sm" onClick={() => copyDir(dir)}>{copied ? tr('Skopiowano') : tr('Kopiuj katalog')}</Button>
    </div>
  );

  return (
    <Dialog
      open
      onClose={dismiss}
      dismissable={!locked}
      onCloseButton={locked ? () => void stop() : undefined}
      title={title}
      size="lg"
      initialFocus="dialog"
      testId="dialog-install"
      className="auth-dialog"
      footer={<>
        {status === 'choose' && (
          <>
            {!manual && <Button testId="dialog-install-instructions" variant="ghost" className="auth-foot-left" onClick={() => showCliInstructions(cli)}>{tr('Pokaż instrukcję')}</Button>}
            <Button testId="dialog-install-cancel" onClick={closeInstall}>{tr('Anuluj')}</Button>
            {manual
              ? <Button variant="primary" icon="external" testId="dialog-install-open-page" onClick={() => showCliInstructions(cli)}>{tr('Otwórz stronę instalacji')}</Button>
              : <Button variant="primary" testId="dialog-install-install" disabled={!method || !options} loading={starting} onClick={() => method && void begin(method)}>{starting ? tr('Sprawdzam…') : tr('Zainstaluj')}</Button>}
          </>
        )}
        {status === 'running' && <Button testId="dialog-install-stop" onClick={() => void stop()}>{tr('Przerwij instalację')}</Button>}
        {live?.status === 'succeeded' && (
          <>
            <Button testId="dialog-install-cancel" onClick={closeInstall}>{tr('Zamknij')}</Button>
            {(needsLogin || !!then) && <Button variant="primary" testId="dialog-install-login" onClick={login}>{tr('Zaloguj się do {name}', { name })}</Button>}
            {needsSignIn && <Button variant="primary" testId="dialog-install-login" onClick={signIn}>{tr('Zaloguj się do {name}', { name })}</Button>}
          </>
        )}
        {live?.status === 'failed' && (
          <>
            <Button testId="dialog-install-instructions" variant="ghost" className="auth-foot-left" onClick={() => showCliInstructions(cli)}>{tr('Pokaż instrukcję')}</Button>
            {live.reason === 'notOnPath' && <Button testId="dialog-install-recheck" onClick={() => void recheck()}>{tr('Sprawdź ponownie')}</Button>}
            {!updating && <Button testId="dialog-install-choose-another" onClick={chooseAnother}>{tr('Wybierz inny sposób')}</Button>}
            <Button testId="dialog-install-cancel" onClick={closeInstall}>{tr('Zamknij')}</Button>
            {method && !updating && <Button variant="primary" testId="dialog-install-retry" onClick={() => void begin(method)}>{tr('Spróbuj ponownie')}</Button>}
          </>
        )}
      </>}
    >
      {status === 'choose' && (
        <>
          {options === undefined && <div className="auth-wait"><Spinner />{tr('Sprawdzam, co jest dostępne…')}</div>}
          {options === null && <p className="auth-note">{tr('Nie udało się sprawdzić, co jest dostępne. Skorzystaj z oficjalnej instrukcji.')}</p>}
          {options && options.options.length === 0 && <p className="auth-note">{tr('Na tym komputerze nie ma sposobu na automatyczną instalację. Skorzystaj z oficjalnej instrukcji.')}</p>}
          {options && options.options.length > 0 && (
            <>
              {options.options.some((option) => option.method !== 'manual') && <p className="auth-note">{tr('Wybierz sposób instalacji. Polecenie uruchomi się w widocznym terminalu, bez uprawnień administratora.')}</p>}
              <div className="install-options" role="radiogroup" aria-label={tr('Wybierz sposób')}>
                {options.options.map((option) => (
                  <label key={option.method} className="install-option" data-method={option.method}>
                    <input type="radio" name="install-method" checked={option.method === method} onChange={() => setMethod(option.method)} />
                    <span className="install-option-main">
                      <span className="install-option-name">{methodLabel(option.method)}{option.method === 'native' && <Badge tone="accent">{tr('zalecany')}</Badge>}</span>
                      <span className="install-option-text">{methodText(option.method)}</span>
                      <code className="install-cmd">{option.command}</code>
                    </span>
                  </label>
                ))}
              </div>
              {npmSelected && cli === 'claude' && (
                <p className="auth-note">
                  {tr('Claude Code przez npm wymaga Node.js 22 lub nowszego.')}{' '}
                  {options.nodeVersion && (major !== undefined && major < NPM_NODE_MIN
                    ? <span className="install-warn">{tr('Wykryty Node.js {version} jest starszy niż 22, instalacja może się nie udać.', { version: options.nodeVersion })}</span>
                    : tr('Wykryto Node.js {version}.', { version: options.nodeVersion }))}
                </p>
              )}
            </>
          )}
          {refusal && <Callout tone="danger">{refusalText(refusal)}</Callout>}
        </>
      )}

      {status !== 'choose' && (
        <>
          {status === 'running' && <p className="auth-note">{tr('Postęp widać w terminalu poniżej. Nie zamykaj okna, dopóki instalacja trwa.')}</p>}
          {ranCommand && <code className="install-cmd">{ranCommand}</code>}
          <div data-testid="auth-terminal" className="auth-terminal" ref={container} />
          <div className="auth-status" role="status">
            {status === 'running' && <span className="auth-wait"><Spinner />{updating ? tr('Aktualizuję {name}…', { name }) : tr('Instaluję {name}…', { name })}</span>}
            {live?.status === 'succeeded' && <Callout tone="ok">{doneText(live.version)}</Callout>}
            {live?.status === 'succeeded' && then && <span className="auth-wait"><Spinner />{tr('Za chwilę uruchomi się logowanie…')}</span>}
            {live?.status === 'failed' && <Callout tone="danger" title={updating ? tr('Aktualizacja nie powiodła się') : tr('Instalacja nie powiodła się')}>{reasonText(live.reason, live.dir)}</Callout>}
          </div>
          {live?.status === 'succeeded' && cli === 'claude' && method === 'native' && live.dir
            && pathNote(live.dir, <span>{tr('Aby używać „{command}” także w innych terminalach, dodaj katalog {dir} do PATH.', { command, dir: live.dir })}</span>)}
          {live?.status === 'failed' && live.reason === 'notOnPath' && live.dir && pathNote(live.dir, <code className="install-cmd">{live.dir}</code>)}
        </>
      )}
    </Dialog>
  );
}
