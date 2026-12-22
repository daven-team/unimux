// 1.2.8: the main window's dialog for the unimux tools for agents. A confirmation names the asking agent (its name and
// colour), the action and its target (and the diff of a file it changes, or the prompt an agent will get), with Zezwól /
// Odmów (Escape and closing deny; no answer in 2 minutes denies in the core).
// A password, passphrase or host key question uses the same cards as an SSH cell, the SFTP view and a DB tab; what the user
// types goes to the core as the prompt's reply and never to the agent. The question pops up on its own while the user may
// be typing elsewhere, so its cards keep the focus on Cancel (safeFocus). One dialog at a time, the oldest first.
import { lazy, Suspense, useState, type CSSProperties } from 'react';
import type { PromptReply } from './ssh/promptReply';
import { cellLabel } from '../../../shared/agentWork';
import type { DbPrompt } from '../../../shared/db';
import { cellShell, shownProfileName } from '../../../shared/profiles';
import { findCell, getProfile } from '../../../shared/state';
import type { AppState } from '../../../shared/types';
import { answerConfirm, answerSecret, useMcpDialogs, type McpDialog } from '../mcpDialogs';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { visibleText } from '../dashboard/scriptText';
import { InputFields } from './InputFields';
import { useSshStore } from '../sshStore';
import { AuthPrompt } from './ssh/AuthPrompt';
import { HostKeyPrompt } from './ssh/HostKeyPrompt';
import { DbPasswordPrompt } from './db/DbLogin';
import { Button, Dialog } from '../ui';
import './ssh/ssh.css';
import './mcpAppDialog.css';

// Few questions have a diff: its view is not in the main bundle.
const McpAppDiff = lazy(() => import('./McpAppDiff'));

/**
 * The asking cell as its header and the Agents panel name it (its name, its conversation's title, its profile); what the
 * core sent (the cell's name or profile) for a cell that is gone.
 */
export function askerLabel(s: AppState, sessionTitles: Readonly<Record<string, string>>, dialog: Pick<McpDialog, 'cell' | 'cellName'>, tr?: (key: 'Wiersz polecenia') => string): string {
  const found = findCell(s, dialog.cell);
  if (!found) return dialog.cellName;
  const { cell } = found;
  return cellLabel(cell, sessionTitles, shownProfileName(getProfile(s, cell.profileId), cellShell(cell, s.settings.shell), tr));
}

/** The heading of a secret question: a host key decision is no password. */
export function secretHeading(kind: DbPrompt['kind']): 'unimux pyta o klucz hosta {target} (prosi agent {name})' | 'unimux potrzebuje hasła dla {target} (prosi agent {name})' {
  return kind === 'hostKey' ? 'unimux pyta o klucz hosta {target} (prosi agent {name})' : 'unimux potrzebuje hasła dla {target} (prosi agent {name})';
}

function useAskerName(dialog: McpDialog): string {
  const { tr } = useI18n();
  return visibleText(useStore((st) => askerLabel(st.s, st.ui.sessionTitles, dialog, tr)));
}

function Asker({ dialog, name }: { dialog: McpDialog; name: string }) {
  return <div className="mcp-app-who">
    <span className="mcp-app-dot" data-user-color="" style={dialog.cellColor ? { '--mcp-app-color': dialog.cellColor } as CSSProperties : undefined} />
    <span className="mcp-app-name">{name}</span>
  </div>;
}

/** Characters of a prompt drawn before "Pokaż całe polecenie". */
const PROMPT_SHOWN = 8000;

/** What an agent will be told: all of it is what runs, so a part says that it is one. */
function PromptText({ text }: { text: string }) {
  const { tr, language } = useI18n();
  const [all, setAll] = useState(false);
  const chars = [...text];
  const cut = !all && chars.length > PROMPT_SHOWN;
  const count = (n: number): string => n.toLocaleString(language);
  return <section className="mcp-app-task" aria-label={tr('Polecenie dla agenta')} data-testid="mcp-app-prompt">
    <h3>{tr('Polecenie dla agenta')}</h3>
    {/* Focusable, so the keyboard can scroll it. */}
    <pre tabIndex={0}>{visibleText(cut ? chars.slice(0, PROMPT_SHOWN).join('') : text)}</pre>
    {cut && <div className="mcp-app-diff-note" data-testid="mcp-app-prompt-cut">
      {tr('Widać {shown} z {total} znaków polecenia.', { shown: count(PROMPT_SHOWN), total: count(chars.length) })}{' '}
      <Button variant="ghost" size="sm" icon="chevron-down" testId="mcp-app-prompt-all" onClick={() => setAll(true)}>{tr('Pokaż całe polecenie')}</Button>
    </div>}
  </section>;
}

/** What the agent called the tool with: every argument, but the action (the question names it) and the prompt shown whole. */
function CallInput({ dialog: { input, prompt } }: { dialog: Extract<McpDialog, { kind: 'confirm' }> }) {
  const { tr } = useI18n();
  const fields = Object.entries(input ?? {}).filter(([name, value]) => name !== 'action' && !(value === prompt && prompt));
  if (fields.length === 0) return null;
  return <section className="mcp-app-input" aria-label={tr('Dane od agenta')}>
    <h3>{tr('Dane od agenta')}</h3>
    <InputFields fields={fields} />
  </section>;
}

/** Exported for the test. */
export function ConfirmBody({ dialog }: { dialog: Extract<McpDialog, { kind: 'confirm' }> }) {
  const { tr } = useI18n();
  const name = useAskerName(dialog);
  const params = Object.fromEntries(Object.entries({ ...dialog.params, target: dialog.target }).map(([key, value]) => [key, visibleText(value)]));
  const action = tr(dialog.actionKey, params);
  return <>
    <Asker dialog={dialog} name={name} />
    <p className="mcp-app-text">{tr('Agent {name} chce: {action}', { name, action })}</p>
    {dialog.diff && <Suspense fallback={<p className="mcp-app-hint">{tr('Wczytywanie…')}</p>}><McpAppDiff text={dialog.diff} /></Suspense>}
    {dialog.prompt && <PromptText text={dialog.prompt} />}
    <CallInput dialog={dialog} />
    <p className="mcp-app-hint">{tr('Bez odpowiedzi w ciągu 2 minut agent dostanie odmowę.')}</p>
  </>;
}

function SecretBody({ dialog }: { dialog: Extract<McpDialog, { kind: 'secret' }> }) {
  const { tr } = useI18n();
  const storage = useSshStore((st) => st.vault?.storage ?? 'unavailable');
  const name = useAskerName(dialog);
  const respond = (reply: PromptReply) => answerSecret(dialog.id, reply);
  const { prompt } = dialog;
  return <>
    <Asker dialog={dialog} name={name} />
    <p className="mcp-app-text">{tr(secretHeading(prompt.kind), { target: visibleText(dialog.target), name })}</p>
    <div className={`mcp-app-prompt${prompt.kind === 'hostKey' && prompt.reason === 'changed' ? ' danger' : ''}`}>
      {prompt.kind === 'hostKey' ? <HostKeyPrompt key={prompt.id} cellId={dialog.cell} prompt={prompt} respond={respond} safeFocus />
        : prompt.kind === 'dbPassword' ? <DbPasswordPrompt key={prompt.id} sessionId={dialog.cell} prompt={prompt} respond={respond} safeFocus />
          : <AuthPrompt key={prompt.id} cellId={dialog.cell} prompt={prompt} storage={storage} respond={respond} safeFocus />}
    </div>
    <p className="mcp-app-hint">{tr('unimux nie przekazuje haseł agentowi.')}</p>
  </>;
}

export function McpAppDialog() {
  const { tr } = useI18n();
  const queue = useMcpDialogs();
  const dialog = queue[0];
  if (!dialog) return null;
  const close = () => (dialog.kind === 'confirm' ? answerConfirm(dialog.id, false) : answerSecret(dialog.id, null));
  // One Dialog for the whole queue (only its content is keyed), so closing the last question gives the keyboard back to where
  // the user was typing.
  return (
    <Dialog
      open
      onClose={close}
      title={tr('Pytanie agenta')}
      testId="dialog-mcp-app"
      size={dialog.kind === 'confirm' && (dialog.diff || dialog.prompt) ? 'lg' : 'md'}
      className="mcp-app-dialog"
      onKeyDown={(e) => e.stopPropagation()}
      footer={dialog.kind === 'confirm' && <>
        {/* Deny has the focus: an Enter typed for something else never allows. */}
        <Button key={dialog.id} testId="dialog-mcp-app-deny" autoFocus onClick={close}>{tr('Odmów')}</Button>
        <Button testId="dialog-mcp-app-allow" variant="primary" onClick={() => answerConfirm(dialog.id, true)}>{tr('Zezwól')}</Button>
      </>}
    >
      <div key={dialog.id} className="mcp-app-body">
        {dialog.kind === 'confirm' ? <ConfirmBody dialog={dialog} /> : <SecretBody dialog={dialog} />}
      </div>
      {queue.length > 1 && <div className="mcp-app-more">{tr('Jeszcze {count} w kolejce', { count: queue.length - 1 })}</div>}
    </Dialog>
  );
}
