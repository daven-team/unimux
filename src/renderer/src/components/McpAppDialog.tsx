// 1.2.8: the main window's dialog for the unimux tools of a terminal cell's agent (a chat has a card for its questions,
// agent/cards/AppQuestion.tsx) and for every password question. A confirmation names the asking agent (its name and
// colour), the action and its target (and the diff of a file it changes, or the prompt an agent will get), with Zezwól /
// Odmów (Escape and closing deny; after 2 minutes the core tells the agent that nobody answered).
// A password, passphrase or host key question uses the same cards as an SSH cell, the SFTP view and a DB tab; what the user
// types goes to the core as the prompt's reply and never to the agent. The question pops up on its own while the user may
// be typing elsewhere, so its cards keep the focus on Cancel (safeFocus). One dialog at a time, the oldest first.
import { lazy, Suspense, useId, useLayoutEffect, useRef, type CSSProperties } from 'react';
import type { PromptReply } from './ssh/promptReply';
import type { DbPrompt } from '../../../shared/db';
import type { MessageKey } from '../../../shared/i18n';
import { toldHeading } from '../../../shared/mcpApp';
import { useAgentFileNames } from '../cellNames';
import { actionText, answerConfirm, answerSecret, askerLabel, askerName, useMcpDialogs, type McpDialog } from '../mcpDialogs';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { visibleText } from '../dashboard/scriptText';
import { InputFields } from './InputFields';
import { TeamAgents } from './TeamAgents';
import { useSshStore } from '../sshStore';
import { AuthPrompt } from './ssh/AuthPrompt';
import { HostKeyPrompt } from './ssh/HostKeyPrompt';
import { DbPasswordPrompt } from './db/DbLogin';
import { TWICE_MS } from '../twice';
import { Button, CodeBox, Dialog } from '../ui';
import './ssh/ssh.css';
import './mcpAppDialog.css';

// Few questions have a diff: its view is not in the main bundle.
const McpAppDiff = lazy(() => import('./McpAppDiff'));

export { askerLabel, askerName };

/** The heading of a secret question: a host key decision is no password. */
export function secretHeading(kind: DbPrompt['kind']): 'unimux pyta o klucz hosta {target} (prosi agent {name})' | 'unimux potrzebuje hasła dla {target} (prosi agent {name})' {
  return kind === 'hostKey' ? 'unimux pyta o klucz hosta {target} (prosi agent {name})' : 'unimux potrzebuje hasła dla {target} (prosi agent {name})';
}

/** The cell that asks, as its header names it. Nothing else says whose words this is, so it stands alone and in no sentence. */
function Asker({ dialog }: { dialog: McpDialog }) {
  const { tr } = useI18n();
  useAgentFileNames();
  const name = visibleText(useStore((st) => askerLabel(st.s, st.ui.sessionTitles, dialog, tr)));
  return <div className="mcp-app-who">
    <span className="mcp-app-dot" data-user-color="" style={dialog.cellColor ? { '--mcp-app-color': dialog.cellColor } as CSSProperties : undefined} />
    <span className="mcp-app-name">{name}</span>
  </div>;
}

/** What an agent will be told: all of it, as all of it is what runs. */
function PromptText({ text, heading }: { text: string; heading: string }) {
  return <section className="mcp-app-part" aria-label={heading} data-testid="mcp-app-prompt">
    <h3 className="ui-field__label">{heading}</h3>
    <CodeBox className="mcp-app-told" label={heading}>{visibleText(text)}</CodeBox>
  </section>;
}

/** Every argument, but the action (the question names it) and the prompt shown whole. */
const fieldsOf = ({ input, prompt }: Extract<McpDialog, { kind: 'confirm' }>) =>
  Object.entries(input ?? {}).filter(([name, value]) => name !== 'action' && !(value === prompt && prompt));

/** What the agent called the tool with. */
function CallInput({ dialog, id }: { dialog: Extract<McpDialog, { kind: 'confirm' }>; id?: string }) {
  const { tr } = useI18n();
  const fields = fieldsOf(dialog);
  if (fields.length === 0) return null;
  return <section id={id} className="mcp-app-part" aria-label={tr('Dane od agenta')}>
    <h3 className="ui-field__label">{tr('Dane od agenta')}</h3>
    <InputFields fields={fields} />
  </section>;
}

/** Exported for the test. */
export function ConfirmBody({ dialog, partId }: { dialog: Extract<McpDialog, { kind: 'confirm' }>; partId?: (part: string) => string }) {
  const { tr } = useI18n();
  const name = visibleText(useStore((st) => askerName(st.s, dialog)));
  // A use of a program is asked about in a whole sentence, which the core gives the name for too.
  const isSentence = dialog.actionKey.startsWith('{name} ');
  const action = actionText(isSentence ? { ...dialog, params: { name, ...dialog.params } } : dialog, tr);
  return <>
    <Asker dialog={dialog} />
    <p id={partId?.('text')} className="mcp-app-text">{isSentence || dialog.buttons ? action : tr('Agent {name} chce: {action}', { name, action })}</p>
    {dialog.notes?.map((note, i) => <p key={i} id={partId?.(`note${i}`)} className="mcp-app-text" data-testid="mcp-app-note">{visibleText(tr(note.key as MessageKey, note.params))}</p>)}
    {dialog.diff && <Suspense fallback={<p className="mcp-app-hint">{tr('Wczytywanie…')}</p>}><McpAppDiff text={dialog.diff} /></Suspense>}
    {dialog.agents && <TeamAgents agents={dialog.agents} />}
    {dialog.prompt && <PromptText text={dialog.prompt} heading={tr(toldHeading(dialog.actionKey))} />}
    <CallInput dialog={dialog} id={partId?.('input')} />
  </>;
}

function SecretBody({ dialog }: { dialog: Extract<McpDialog, { kind: 'secret' }> }) {
  const { tr } = useI18n();
  const storage = useSshStore((st) => st.vault?.storage ?? 'unavailable');
  const name = visibleText(useStore((st) => askerName(st.s, dialog)));
  const respond = (reply: PromptReply) => answerSecret(dialog.id, reply);
  const { prompt } = dialog;
  return <>
    <Asker dialog={dialog} />
    <p className="mcp-app-text">{tr(secretHeading(prompt.kind), { target: visibleText(dialog.target), name })}</p>
    <p className="mcp-app-hint">{tr('unimux nie przekazuje haseł agentowi.')}</p>
    {prompt.kind === 'hostKey' ? <HostKeyPrompt key={prompt.id} cellId={dialog.cell} prompt={prompt} respond={respond} safeFocus />
      : prompt.kind === 'dbPassword' ? <DbPasswordPrompt key={prompt.id} sessionId={dialog.cell} prompt={prompt} respond={respond} safeFocus />
        : <AuthPrompt key={prompt.id} cellId={dialog.cell} prompt={prompt} storage={storage} respond={respond} safeFocus />}
  </>;
}

export function McpAppDialog() {
  const { tr } = useI18n();
  const queue = useMcpDialogs();
  const dialog = queue[0];
  const id = useId();
  /** When the dialog on screen came up. */
  const since = useRef(Infinity);
  useLayoutEffect(() => { since.current = performance.now(); }, [dialog?.id]);
  if (!dialog) return null;
  const partId = (part: string): string => `${id}-${part}`;
  // The question, what is said to it and what would be typed: read out when the dialog opens.
  const described = dialog.kind === 'confirm' ? ['text', ...(dialog.notes ?? []).map((_, i) => `note${i}`), ...(fieldsOf(dialog).length > 0 ? ['input'] : [])].map(partId).join(' ') : undefined;
  // The second click of two is about the dialog before, which stood in the same place.
  const allow = () => { if (performance.now() - since.current >= TWICE_MS) answerConfirm(dialog.id, true); };
  const close = () => (dialog.kind === 'confirm' ? answerConfirm(dialog.id, false) : answerSecret(dialog.id, null));
  // One Dialog for the whole queue (only its content is keyed), so closing the last question gives the keyboard back to where
  // the user was typing.
  return (
    <Dialog
      open
      onClose={close}
      title={tr('Pytanie agenta')}
      testId="dialog-mcp-app"
      size={dialog.kind === 'confirm' && (dialog.diff || dialog.prompt || dialog.agents) ? 'lg' : 'md'}
      className="mcp-app-dialog"
      describedBy={described}
      onKeyDown={(e) => e.stopPropagation()}
      footer={dialog.kind === 'confirm' && <>
        {/* Deny has the focus: an Enter typed for something else never allows. */}
        <Button key={dialog.id} testId="dialog-mcp-app-deny" autoFocus onClick={close}>{tr(dialog.buttons?.deny ?? 'Odmów')}</Button>
        <Button key={`${dialog.id}-allow`} testId="dialog-mcp-app-allow" variant="primary" onClick={allow}>{tr(dialog.buttons?.allow ?? 'Zezwól')}</Button>
      </>}
    >
      <div key={dialog.id} className="mcp-app-body">
        {dialog.kind === 'confirm' ? <ConfirmBody dialog={dialog} partId={partId} /> : <SecretBody dialog={dialog} />}
      </div>
      {queue.length > 1 && <div className="mcp-app-more">{tr('Jeszcze {count} w kolejce', { count: queue.length - 1 })}</div>}
    </Dialog>
  );
}
