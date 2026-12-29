// What the install window and the sign-in windows show instead of a terminal (1.3.0): the provider's mark, what happens in plain
// words, a moving line, and "Pokaż szczegóły" with the exact command and the live terminal. The terminal runs all the time out
// of sight; its text is read (shared/commandScreen.ts), so a command that waits for the user opens the details by itself.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { Ask, ScreenText } from '../../../shared/commandScreen';
import type { MessageKey } from '../../../shared/i18n';
import type { ProviderId } from '../../../shared/providers';
import { useI18n } from '../i18n';
import { terminals } from '../terminals/TerminalManager';
import { Button, Callout, CodeBox } from '../ui';
import { ProviderIcon } from './ProviderIcons';
import './authDialog.css';

const READ_MS = 400;

/** What a reader finds on the terminal, looked at while `active`; null before the first look. Every terminal gets its own reader. */
export function useScreen<T>(ptyId: string | null | undefined, active: boolean, newReader: () => (screen: ScreenText) => T): T | null {
  const [seen, setSeen] = useState<T | null>(null);
  useEffect(() => {
    setSeen(null);
    if (!ptyId || !active) return;
    const read = newReader();
    let last = '';
    const look = () => {
      const screen = terminals.readScreen(ptyId);
      if (!screen) return;
      const next = read(screen);
      const text = JSON.stringify(next);
      if (text !== last) { last = text; setSeen(next); }
    };
    look();
    const timer = setInterval(look, READ_MS);
    return () => clearInterval(timer);
  }, [ptyId, active, newReader]);
  return seen;
}

/** True once `ms` have passed since `since` changed (while `active`). */
export function useAfter(ms: number, active: boolean, since: unknown): boolean {
  const [passed, setPassed] = useState(false);
  useEffect(() => {
    setPassed(false);
    if (!active) return;
    const timer = setTimeout(() => setPassed(true), ms);
    return () => clearTimeout(timer);
  }, [ms, active, since]);
  return passed;
}

/**
 * The provider's mark beside what happens now. The line is announced (an alert announces itself); `status`: its test hooks.
 * `moment` changes with the step: the control that had the keyboard may go away with the old one, so it stays in the window.
 */
export function ScreenHead({ provider, children, moment, isAlert = false, status }: { provider: ProviderId; children: ReactNode; moment: string; isAlert?: boolean; status?: Record<`data-${string}`, string> }) {
  const head = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!document.activeElement || document.activeElement === document.body) head.current?.closest<HTMLElement>('.ui-dialog')?.focus({ preventScroll: true });
  }, [moment]);
  return (
    <div ref={head} className="command-head">
      <ProviderIcon provider={provider} size={28} />
      <div {...status} className="command-head-text" role={isAlert ? undefined : 'status'}>{children}</div>
    </div>
  );
}

/** Work that says nothing about how much is left: a band that moves, and never a percentage. */
export function WorkingBar({ label }: { label: string }) {
  return <div className="command-bar" role="progressbar" aria-label={label} data-testid="command-bar" />;
}

const ASK_TEXTS: Record<Ask, MessageKey> = {
  password: 'Program prosi o hasło. Wpisz je w terminalu poniżej i naciśnij Enter.',
  question: 'Program czeka na Twoją odpowiedź. Wpisz ją w terminalu poniżej.',
  key: 'Program czeka na naciśnięcie klawisza. Zrób to w terminalu poniżej.',
  choice: 'Program czeka na wybór w terminalu poniżej. Strzałki zmieniają wybór, Enter go zatwierdza.',
  maybe: 'Program może czekać na Twoją odpowiedź. Zobacz w terminalu poniżej.',
};

/** Says that the command waits for the user, who alone answers it. */
export function AskNote({ ask }: { ask: Ask }) {
  const { tr } = useI18n();
  return <div role="status" data-testid="command-ask" data-ask={ask}><Callout tone="warning">{tr(ASK_TEXTS[ask])}</Callout></div>;
}

/**
 * Whether the details are open: closed at first, opened by the user or by every new `need` of the terminal (a question the
 * command asks). One that comes back does not open what the user closed.
 */
export function useDetails(ptyId: string | null | undefined, need: string | null): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);
  const opened = useRef(new Set<string>());
  useEffect(() => {
    const id = `${ptyId} ${need}`;
    if (!need || opened.current.has(id)) return;
    opened.current.add(id);
    setOpen(true);
  }, [ptyId, need]);
  return [open, setOpen];
}

/** In a small window the dialog scrolls: the end of the terminal, where the command asks, must not stay under the footer. */
const showWhole = (terminal: HTMLElement | null) => terminal?.scrollIntoView?.({ block: 'nearest' });

/**
 * "Pokaż szczegóły": the command and its terminal, at any moment and also after the end. `need` (what useDetails got) puts the
 * keyboard into the terminal each time it changes. Shift+Tab leaves the terminal, and once the command ended Tab does too.
 */
export function TerminalDetails({ ptyId, command, open, setOpen, need, isRunning, testId }: {
  ptyId: string;
  command?: string;
  open: boolean;
  setOpen: (open: boolean) => void;
  need: string | null;
  isRunning: boolean;
  testId: string;
}) {
  const { tr } = useI18n();
  const id = useId();
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = container.current;
    if (!open || !el) return;
    terminals.attach(ptyId, el);
    showWhole(el);
    return () => terminals.detach(ptyId, el);
  }, [ptyId, open]);
  useEffect(() => {
    if (!open || !need) return;
    terminals.focus(ptyId);
    showWhole(container.current); // the note above it may have moved it
  }, [ptyId, open, need]);
  return (
    <div className={open ? 'command-details is-open' : 'command-details'}>
      <Button className="command-details-toggle" variant="link" size="sm" icon={open ? 'chevron-down' : 'chevron-right'} aria-expanded={open} aria-controls={open ? id : undefined} testId="command-details" onClick={() => setOpen(!open)}>
        {open ? tr('Ukryj szczegóły') : tr('Pokaż szczegóły')}
      </Button>
      {open && (
        <div id={id} className="command-details-body">
          {command && <CodeBox label={tr('Polecenie')}>{command}</CodeBox>}
          {/* While it runs, Esc belongs to the program in the terminal. */}
          <div
            ref={container} className="auth-terminal" data-testid={testId} data-ui-own-escape={isRunning ? '' : undefined}
            onKeyDownCapture={(e) => { if (e.key === 'Tab' && (e.shiftKey || !isRunning)) e.stopPropagation(); }}
          />
          {isRunning && <p className="command-small">{tr('Shift+Tab wychodzi z terminala.')}</p>}
        </div>
      )}
    </div>
  );
}
