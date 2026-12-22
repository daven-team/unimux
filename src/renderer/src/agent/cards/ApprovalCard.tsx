/** What an agent wants to do and waits to be allowed: a command, a change of files, a tool, a plan or a permission. */
import { useMemo, useState } from 'react';
import type { ApprovalOption, ApprovalOutcome, ApprovalRequest, FileChangeEntry } from '../../../../shared/chatEvents';
import type { MessageKey, MessageParams } from '../../../../shared/i18n';
import { useI18n } from '../../i18n';
import { Card } from '../../ui/Card';
import { Textarea } from '../../ui/Textarea';
import { defaultDeny, planApproval, planDecision } from '../approvalKeys';
import { AssistantMarkdown } from '../AssistantMarkdown';
import type { Entry } from '../threadModel';
import { ChangedFiles } from './FileChangeCard';
import { shownPath } from './paths';
import { OptionButton, RequestCard, useRespond, type RequestProps } from './RequestCard';

/** The most characters of a tool's input that are drawn. */
const INPUT_CHARS = 4000;

type Details = Record<string, unknown>;

/** The details of a request; their shape depends on its kind and its provider. */
const detailsOf = (v: unknown): Details => (typeof v === 'object' && v !== null ? (v as Details) : {});

const textOf = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** The arguments of a tool call as JSON; empty when it has none. */
function inputText(details: Details): string {
  const input = 'input' in details ? details.input : details;
  if (input === null || input === undefined || (typeof input === 'object' && Object.keys(input).length === 0)) return '';
  const json = JSON.stringify(input, null, 2);
  return json.length > INPUT_CHARS ? `${json.slice(0, INPUT_CHARS)}…` : json;
}

function Command({ request, cwd }: RequestProps) {
  const details = detailsOf(request.details);
  const folder = shownPath(textOf(details.cwd), cwd);
  return (
    <div className="chat-request__code" tabIndex={0}>
      {folder && folder !== '.' && <div className="chat-command__cwd">{folder}</div>}
      {/* The summary may be cut. */}
      <div>{textOf(details.command) || request.summary}</div>
    </div>
  );
}

function Files({ request, cwd }: RequestProps) {
  const { changes, paths } = detailsOf(request.details);
  if (Array.isArray(changes) && changes.length > 0) {
    return <Card padding="none" className="chat-card chat-request__files"><ChangedFiles changes={changes as FileChangeEntry[]} id={request.requestId} cwd={cwd} proposed /></Card>;
  }
  const names = Array.isArray(paths) ? paths.filter((p) => typeof p === 'string') : [];
  return <div className="chat-request__code" tabIndex={0}>{names.length > 0 ? names.join('\n') : request.summary}</div>;
}

function ToolInput({ request }: RequestProps) {
  const details = detailsOf(request.details);
  const input = useMemo(() => inputText(detailsOf(request.details)), [request]);
  return (
    <>
      <div className="chat-request__name">{request.summary || textOf(details.tool)}</div>
      {input && <pre className="chat-request__code" tabIndex={0}>{input}</pre>}
    </>
  );
}

function Plan({ request, cwd }: RequestProps) {
  return <div className="chat-request__plan" tabIndex={0}><AssistantMarkdown text={textOf(request.details) || request.summary} streaming={false} cwd={cwd} /></div>;
}

/** What a request for more permissions wants, one line per kind of access; empty when its details do not say. */
function accessLines({ kind, details }: ApprovalRequest, tr: (key: MessageKey, params?: MessageParams) => string): string[] {
  if (kind !== 'permissions') return [];
  const { network, read, write } = detailsOf(detailsOf(details).access);
  const paths = (v: unknown): string => (Array.isArray(v) ? v.join(', ') : '');
  const lines: string[] = [];
  if (network === true) lines.push(tr('Dostęp do sieci'));
  if (paths(read)) lines.push(tr('Odczyt: {paths}', { paths: paths(read) }));
  if (paths(write)) lines.push(tr('Zapis: {paths}', { paths: paths(write) }));
  return lines;
}

function Permissions({ request }: RequestProps) {
  const { tr } = useI18n();
  return <div className="chat-request__code" tabIndex={0}>{accessLines(request, tr).join('\n') || request.summary}</div>;
}

function Body(props: RequestProps) {
  switch (props.request.kind) {
    case 'command': return <Command {...props} />;
    case 'fileChange': return <Files {...props} />;
    case 'tool': return <ToolInput {...props} />;
    case 'plan': return <Plan {...props} />;
    case 'permissions': return <Permissions {...props} />;
    default: return <div className="chat-request__text">{props.request.summary}</div>;
  }
}

/** Why the agent asks, in its own words. */
function reasonOf({ kind, summary, details }: RequestProps['request']): string {
  const { reason, description, text } = detailsOf(details);
  const why = textOf(reason) || (kind === 'command' ? textOf(description) : '') || (kind === 'tool' ? textOf(text) : '');
  return summary.includes(why) ? '' : why;
}

export function ApprovalCard({ request, cwd }: RequestProps) {
  const { tr } = useI18n();
  const { sending, respond } = useRespond(request.requestId);
  const [note, setNote] = useState('');
  const { options } = request;
  const isPlan = request.kind === 'plan';
  const approval = planApproval(options);
  const shown = isPlan ? [approval, defaultDeny(options)].filter((o) => o !== null) : options;
  const reason = reasonOf(request);

  const pick = (optionId: string) => void respond(isPlan ? planDecision(request, optionId === approval?.id, note) : { optionId });
  const label = (option: ApprovalOption): MessageKey | undefined => (!isPlan ? undefined : option === approval ? 'Zatwierdź' : 'Odrzuć');

  return (
    <RequestCard request={request} title="Agent prosi o zgodę" onPick={pick}>
      <Body request={request} cwd={cwd} />
      {reason && <div className="chat-request__text">{reason}</div>}
      {isPlan && (
        <Textarea
          value={note} onChange={setNote} rows={1} autoGrow aria-label={tr('Notatka dla agenta (opcjonalnie)')}
          placeholder={tr('Notatka dla agenta (opcjonalnie)')} testId={`approval-note-${request.requestId}`}
        />
      )}
      <div className="chat-request__options">
        {shown.map((o) => <OptionButton key={o.id} option={o} options={options} label={label(o)} disabled={sending} onPick={pick} />)}
      </div>
    </RequestCard>
  );
}

const OUTCOMES: Record<ApprovalOutcome['kind'], MessageKey> = {
  allowOnce: 'Zezwolono', allowSession: 'Zezwolono', allowAlways: 'Zezwolono', deny: 'Odmówiono', cancel: 'Odmówiono', answer: 'Odpowiedziano',
};
const SETTLED_BY: Record<ApprovalOutcome['by'], MessageKey | null> = { user: null, timeout: '(limit czasu)', closed: '(wątek zamknięty)' };

/** What is left of a request in the list. One that still waits is drawn above the composer (`PendingApprovals`). */
export function OutcomeRow({ entry: { request, outcome } }: { entry: Extract<Entry, { kind: 'approval' }> }) {
  const { tr } = useI18n();
  if (!outcome) return null;
  const by = SETTLED_BY[outcome.by];
  const what = accessLines(request, tr).join(', ') || request.summary;
  return (
    <div className="chat-outcome">
      <span className="chat-outcome__state">{tr(OUTCOMES[outcome.kind] ?? 'Odmówiono')}{by && ` ${tr(by)}`}</span>
      <span className="chat-outcome__what" title={what}>{what}</span>
    </div>
  );
}
