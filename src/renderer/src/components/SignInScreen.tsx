// The body of both sign-in windows (AuthModal.tsx for Claude and Codex accounts, SignInDialog.tsx for the other providers): the
// page to open, the code to type there or to paste here, and the terminal only when the sign-in cannot go on without it.
// The link and the codes are read from the command's output; they are shown here and nowhere else.
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { cleanCode, readSignIn } from '../../../shared/commandScreen';
import type { ProviderId } from '../../../shared/providers';
import { useI18n } from '../i18n';
import { confirmTerminalLink } from '../terminalLinks';
import { getUi } from '../store';
import { terminals } from '../terminals/TerminalManager';
import { Button, Callout, Field, Input } from '../ui';
import { AskNote, ScreenHead, TerminalDetails, useAfter, useDetails, useScreen, WorkingBar } from './CommandScreen';

/** Without a page, a code or a question for this long the user gets the terminal: from the start of the command, or of a shell that never ran it. */
const NOTHING_MS = 12_000;
const NO_START_MS = 30_000;

export interface SignInScreenProps {
  provider: ProviderId;
  /** The terminal of the sign-in; null while it starts, and for one that has none (ACP). */
  ptyId: string | null;
  /** The command as it is typed into the user's shell; null: the terminal runs nothing but the command. */
  typed: string | null;
  command?: string;
  isWaiting: boolean;
  /** The provider opened the browser itself (ACP). */
  browserOpened?: boolean;
  /** The user has to type or choose something in the terminal: `hint` names the command to type there. */
  inTerminal?: boolean;
  hint?: string | null;
  /** The browser may show a code for this window, whether the command asks for it in words we know or not. */
  takesCode?: boolean;
  /** How it ended. */
  result?: ReactNode;
  isFailure?: boolean;
  status: Record<`data-${string}`, string>;
  terminalTestId: string;
}

export function SignInScreen({ provider, ptyId, typed, command, isWaiting, browserOpened = false, inTerminal = false, hint = null, takesCode = false, result, isFailure = false, status, terminalTestId }: SignInScreenProps) {
  const { tr } = useI18n();
  const seen = useScreen(ptyId, isWaiting, (screen) => readSignIn(screen, typed));
  const began = seen?.began === true;
  const waited = useAfter(NOTHING_MS, isWaiting && began, ptyId);
  const neverBegan = useAfter(NO_START_MS, isWaiting && !!ptyId && !began, ptyId);
  const found = !!seen && (!!seen.link || !!seen.code || seen.wantsCode) && !seen.codeUnread;
  const isLost = isWaiting && !found && (waited || neverBegan);
  /** Why the terminal is needed, one string per reason: each new one opens it and takes the keyboard there. */
  const need = !isWaiting || !ptyId ? null : seen?.ask ? seen.ask.id : found ? null : inTerminal ? 'terminal' : isLost ? 'lost' : null;
  const [open, setOpen] = useDetails(need);
  const codeField = useRef<HTMLInputElement>(null);
  const hasField = isWaiting && !!ptyId && (seen?.wantsCode === true || (takesCode && (began || neverBegan)));

  // Back from the browser: the code is pasted here, or the terminal goes on. A question above the window keeps the keyboard.
  useEffect(() => {
    if (!isWaiting || !ptyId) return;
    const refocus = () => { if (getUi().dialog) return; if (need) terminals.focus(ptyId); else codeField.current?.focus(); };
    window.addEventListener('focus', refocus);
    return () => window.removeEventListener('focus', refocus);
  }, [isWaiting, ptyId, need]);

  let line = tr('Uruchamiam logowanie…');
  if (seen?.code) line = tr('Wpisz ten kod w przeglądarce');
  else if (found || browserOpened) line = tr('Dokończ logowanie w przeglądarce');
  else if (need) line = tr('Dokończ logowanie w terminalu');
  const isInBrowser = found || browserOpened;

  return (
    <>
      <ScreenHead provider={provider} moment={isWaiting ? 'waiting' : 'over'} isAlert={isFailure} status={status}>
        {isWaiting ? <strong>{line}</strong> : result}
      </ScreenHead>
      {isWaiting && (
        <>
          {!need && <WorkingBar label={line} />}
          {seen?.code && <DeviceCode code={seen.code} />}
          {seen?.link && (
            <div className="signin-open">
              <Button variant="primary" icon="external" testId="signin-open-page" onClick={() => void confirmTerminalLink(seen.link!)}>{tr('Otwórz stronę logowania')}</Button>
              <span className="command-small">{tr('Kliknij, jeśli przeglądarka nie otworzyła się sama.')}</span>
            </div>
          )}
          {hasField && <CodeField key={ptyId} ptyId={ptyId!} input={codeField} prompts={seen?.codePrompts ?? 0} />}
          {isInBrowser && <p className="auth-note">{tr('Okno zamknie się samo, gdy logowanie się powiedzie.')}</p>}
          {inTerminal && hint && !seen?.ask && <p className="auth-note">{tr('Wpisz {command} w terminalu, dokończ logowanie i zamknij program.', { command: hint })}</p>}
          {need === 'terminal' && !hint && <p className="auth-note">{tr('Wybierz sposób logowania w terminalu poniżej. Strzałki zmieniają wybór, Enter go zatwierdza.')}</p>}
          {seen?.ask && <AskNote ask={seen.ask.kind} />}
          {need === 'lost' && <Callout tone="info" testId="signin-lost">{tr('Nie widać tu strony logowania. Zobacz w terminalu poniżej, co zrobić dalej.')}</Callout>}
        </>
      )}
      {ptyId && <TerminalDetails ptyId={ptyId} command={command} open={open} setOpen={setOpen} need={need} isRunning={isWaiting} testId={terminalTestId} />}
    </>
  );
}

/** The code to type on the provider's page. */
function DeviceCode({ code }: { code: string }) {
  const { tr } = useI18n();
  const [copied, setCopied] = useState(false);
  return (
    <div className="signin-code-row">
      <code className="signin-code" data-testid="signin-device-code">{code}</code>
      <Button icon="copy" testId="signin-copy-code" onClick={() => { window.mc.clipboardWrite(code); setCopied(true); }}>{copied ? tr('Skopiowano') : tr('Kopiuj')}</Button>
    </div>
  );
}

/** The code the browser shows, for the command that waits for it in the terminal; gone from here once it was sent. */
function CodeField({ ptyId, prompts, input }: { ptyId: string; prompts: number; input: RefObject<HTMLInputElement | null> }) {
  const { tr } = useI18n();
  const [value, setValue] = useState('');
  /** How many times the command had asked when a code was sent. */
  const [sentAt, setSentAt] = useState<number | null>(null);
  useEffect(() => { input.current?.focus(); }, [input]);
  const code = cleanCode(value);
  const send = () => {
    if (!code) return;
    terminals.paste(ptyId, code, true, { focus: false });
    setSentAt(prompts);
    setValue('');
  };
  const isRefused = sentAt !== null && prompts > sentAt;
  return (
    <form noValidate onSubmit={(e) => { e.preventDefault(); send(); }}>
      <Field
        label={tr('Kod z przeglądarki')}
        hint={isRefused ? undefined : sentAt !== null ? tr('Kod wysłany. Czekam na odpowiedź programu.') : tr('Wklej go tutaj tylko wtedy, gdy przeglądarka pokazała kod.')}
        error={isRefused ? tr('Program poprosił o kod jeszcze raz. Skopiuj cały kod i wklej go ponownie.') : null}
      >
        <div className="signin-field-row">
          <Input ref={input} value={value} autoComplete="off" spellCheck={false} maxLength={4000} testId="signin-code" onChange={(next) => { setValue(next); if (isRefused) setSentAt(null); }} />
          <Button type="submit" disabled={!code} testId="signin-code-send">{tr('Wyślij kod')}</Button>
        </div>
      </Field>
    </form>
  );
}
