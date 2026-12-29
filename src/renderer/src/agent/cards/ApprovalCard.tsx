/** What an agent wants to do and waits to be allowed: a command, a change of files, a tool, a plan or a permission. */
import { useId, useMemo, type ReactNode } from 'react';
import type { ApprovalOption, ApprovalOutcome, ApprovalRequest, FileChangeEntry } from '../../../../shared/chatEvents';
import type { MessageKey, MessageParams } from '../../../../shared/i18n';
import { wordOf } from '../../../../shared/stateMarks';
import { InputFields, type InputField } from '../../components/InputFields';
import { visibleText } from '../../dashboard/scriptText';
import { useI18n } from '../../i18n';
import { ActionButton } from '../../ui/ActionButton';
import { Card } from '../../ui/Card';
import { CodeBox } from '../../ui/CodeBox';
import { decisionOf, defaultAllow, defaultDeny, planApproval, refusal } from '../approvalKeys';
import { AssistantMarkdown } from '../AssistantMarkdown';
import { chatHost } from '../chatHost';
import { dropConsent, useFieldCard } from '../questionAnswer';
import type { Entry } from '../threadModel';
import type { OpenQuestion } from '../threadStore';
import { AnsweredQuestions, answersTo } from './AnsweredQuestions';
import { AppQuestion, appOutcome, appTitle, describedIds } from './AppQuestion';
import { ChangedFiles } from './FileChangeCard';
import { InputLines, linesOf } from './InputLines';
import { shownPath } from './paths';
import { OptionButton, RequestCard, useOptionLabel, useRespond, type RequestProps } from './RequestCard';
import { useRowThread } from './threadContext';

type Details = Record<string, unknown>;

/** The details of a request; their shape depends on its kind and its provider. */
const detailsOf = (v: unknown): Details => (typeof v === 'object' && v !== null ? (v as Details) : {});

const textOf = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** The arguments of a tool call; undefined when it has none. */
function inputOf(details: Details): unknown {
  const input = 'input' in details ? details.input : details;
  return input === null || (typeof input === 'object' && Object.keys(input).length === 0) ? undefined : input;
}

const inputText = (input: unknown): string => JSON.stringify(input, null, 2);

/** What the details say and the card has no other place for: their own fields but the `shown` ones, and those of their `input`. */
function otherFields({ input, ...own }: Details, shown: readonly string[]): InputField[] {
  const named = Object.entries(own).filter(([name, value]) => value !== null && value !== undefined && !shown.includes(name));
  if (input === null || input === undefined) return named;
  return [...named, ...(typeof input === 'object' && !Array.isArray(input) ? Object.entries(input) : [['input', input] as const])];
}

function Command({ request, cwd }: RequestProps) {
  const { tr } = useI18n();
  const details = detailsOf(request.details);
  const folder = shownPath(textOf(details.cwd), cwd);
  const said = reasonOf(request);
  // A reason that the card shows, or that says nothing more than the command, needs no line of its own.
  const told = ['reason', 'description'].filter((name) => typeof details[name] === 'string' && (textOf(details[name]) === said || request.summary.includes(textOf(details[name]))));
  return (
    <>
      <CodeBox className="chat-request__code" label={tr('Polecenie')}>
        {folder && folder !== '.' && <span className="chat-command__cwd chat-command__cwd--whole">{visibleText(folder)}</span>}
        {/* The summary may be cut. */}
        {visibleText(textOf(details.command) || request.summary)}
      </CodeBox>
      <InputFields fields={otherFields(details, ['command', 'cwd', ...told])} />
    </>
  );
}

function Files({ request, cwd }: RequestProps) {
  const { tr } = useI18n();
  const details = detailsOf(request.details);
  const { changes, paths } = details;
  const fields = otherFields(details, ['changes', 'paths', 'reason']);
  let files: ReactNode;
  let part = false;
  if (Array.isArray(changes) && changes.length > 0) {
    part = (changes as FileChangeEntry[]).some((c) => c.truncated || !c.unifiedDiff);
    files = <Card padding="none" className="chat-card chat-request__files"><ChangedFiles changes={changes as FileChangeEntry[]} id={request.requestId} cwd={cwd} expanded proposed /></Card>;
  } else {
    const names = Array.isArray(paths) ? paths.filter((p) => typeof p === 'string') : [];
    files = <CodeBox className="chat-request__code" label={tr('Pliki')}>{visibleText(names.length > 0 ? names.join('\n') : request.summary)}</CodeBox>;
  }
  return (
    <>
      {files}
      {part && details.input !== undefined && <div className="input-cut">{tr('Diff nie pokazuje całej zmiany. Pełne dane są poniżej.')}</div>}
      <InputFields fields={fields} />
    </>
  );
}

/** The tool that is asked for; some agents give a sentence instead of a name. */
const toolOf = ({ summary, details }: ApprovalRequest): string => summary || textOf(detailsOf(details).tool);

/** The name of the tool as the title says it, whole: the tool of a server by its own name and that of the server. */
function shortTool(request: ApprovalRequest): string | null {
  const name = toolOf(request);
  const [, server, tool] = /^([\w.-]{1,60}): ([\w./-]{1,60})$/.exec(name) ?? /^mcp__([\w.-]{1,60}?)__([\w./-]{1,60})$/.exec(name) ?? [];
  if (!tool && !/^[\w./-]{1,60}$/.test(name)) return null;
  return tool ? `${tool} (${server})` : name;
}

function ToolInput({ request }: RequestProps) {
  const { tr } = useI18n();
  const input = useMemo(() => inputOf(detailsOf(request.details)), [request]);
  const lines = useMemo(() => linesOf(input), [input]);
  const text = useMemo(() => (input === undefined || lines ? '' : inputText(input)), [input, lines]);
  return (
    <>
      {!shortTool(request) && <div className="chat-request__name">{visibleText(toolOf(request))}</div>}
      {lines && <InputLines lines={lines} />}
      {text && <CodeBox className="chat-request__code" label={tr('Dane od agenta')}>{visibleText(text)}</CodeBox>}
    </>
  );
}

/** Markdown that draws nothing: HTML, comments and the targets and titles of links and images. */
const UNDRAWN = /<[!/a-z]|\][(:]/i;

function Plan({ request, cwd }: RequestProps) {
  const { tr } = useI18n();
  const plan = textOf(request.details) || request.summary;
  return (
    <>
      <div className="chat-request__plan" role="group" aria-label={tr('Plan')} tabIndex={0}><AssistantMarkdown text={visibleText(plan)} streaming={false} /></div>
      {UNDRAWN.test(plan) && <>
        <div className="input-cut">{tr('Część tekstu planu nie jest widoczna powyżej. Pełny tekst:')}</div>
        <CodeBox className="chat-request__code" label={tr('Plan')}>{visibleText(plan)}</CodeBox>
      </>}
    </>
  );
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

function Permissions({ request, cwd }: RequestProps) {
  const { tr } = useI18n();
  const details = detailsOf(request.details);
  const here = shownPath(textOf(details.cwd), cwd) === '.';
  return (
    <>
      <CodeBox className="chat-request__code" label={tr('Uprawnienia')}>{visibleText(accessLines(request, tr).join('\n') || request.summary)}</CodeBox>
      <InputFields fields={otherFields(details, ['access', 'reason', ...(here ? ['cwd'] : [])])} />
    </>
  );
}

function Body(props: RequestProps) {
  switch (props.request.kind) {
    case 'command': return <Command {...props} />;
    case 'fileChange': return <Files {...props} />;
    case 'tool': return <ToolInput {...props} />;
    case 'plan': return <Plan {...props} />;
    case 'permissions': return <Permissions {...props} />;
    default: return <div className="chat-request__text">{visibleText(props.request.summary)}</div>;
  }
}

/** Why the agent asks, in its own words. */
function reasonOf({ kind, summary, details }: RequestProps['request']): string {
  const { reason, description, text } = detailsOf(details);
  const why = textOf(reason) || (kind === 'command' ? textOf(description) : '') || (kind === 'tool' ? textOf(text) : '');
  return summary.includes(why) ? '' : why;
}

/** What the agent wants, as a question. */
function titleOf(request: ApprovalRequest, tr: (key: MessageKey, params?: MessageParams) => string): string {
  if (request.app) return appTitle(request.app, tr);
  switch (request.kind) {
    case 'command': return tr('Uruchomić polecenie?');
    case 'fileChange': {
      const { changes, paths } = detailsOf(request.details);
      const count = [changes, paths].map((all) => (Array.isArray(all) ? all.length : 0)).find((n) => n > 0);
      return count ? tr('Zmienić pliki? ({count})', { count }) : tr('Zmienić pliki?');
    }
    case 'tool': {
      const name = shortTool(request);
      return name ? tr('Użyć narzędzia {name}?', { name }) : tr('Agent prosi o zgodę');
    }
    case 'plan': return tr('Zatwierdzić plan?');
    case 'permissions': return tr('Dać dostęp?');
    default: return tr('Agent prosi o zgodę');
  }
}

/** Shorter words for an answer, where they still name all that it allows. */
const SHORT_LABELS: Partial<Record<string, MessageKey>> = {
  'Zezwól raz': 'Zezwól', 'Zatwierdź plan': 'Zatwierdź',
};

interface ApprovalCardProps extends RequestProps {
  /** It is the card on screen: what the user writes in the composer refuses it. */
  isShown: boolean;
  /** The provider passes the user's words of a refusal on to the agent. */
  takesReason: boolean;
}

export function ApprovalCard({ request, cwd, isShown, takesReason }: ApprovalCardProps) {
  const { sending, respond } = useRespond(request.requestId);
  const { tr } = useI18n();
  const threadId = useRowThread();
  const { options, app } = request;
  const isPlan = request.kind === 'plan';
  const moreId = useId();
  const allow = isPlan ? planApproval(options) : defaultAllow(options);
  const deny = defaultDeny(options);
  // The two that answer stand last and together, what reaches further before them. To cancel is to refuse here: the stop button ends the turn.
  const others = isPlan ? [] : options.filter((o) => o !== allow && o !== deny && !(o.kind === 'cancel' && deny));
  const reason = reasonOf(request);
  // Next to a yes that is remembered the small one says that it is not.
  const hasOneYes = options.filter((o) => o.kind.startsWith('allow')).length === 1;
  const label = (option: ApprovalOption): MessageKey | undefined => (!isPlan ? (hasOneYes ? SHORT_LABELS[option.label] : undefined) : option === allow ? 'Zatwierdź' : 'Odmów');

  // A plan needs room to be judged: the small chat shows it, and the main window approves it.
  const toMain = isPlan ? chatHost().toMain?.(threadId) : undefined;
  const isCareful = app?.cancelFirst || toMain !== undefined;

  const labelOf = useOptionLabel();
  /** Any button that says yes, the smallest one first. */
  const yes = allow ?? options.find((o) => o.kind === 'allowAlways');
  useFieldCard(threadId, isShown ? { id: request.requestId, kind: 'permission', allow: toMain?.label ?? (yes ? labelOf(yes, label(yes)) : null) } : null, async (text) => {
    const isHeard = takesReason || app !== undefined;
    const { optionId, note } = refusal(request, text);
    // Words that follow as a message are said there, and not twice.
    if (!await respond(isHeard ? { optionId, note } : { optionId })) return 'failed';
    return isHeard ? 'sent' : 'next';
  });

  const pick = (optionId: string) => {
    if (options.find((o) => o.id === optionId)?.kind.startsWith('allow')) dropConsent(threadId, request.requestId);
    void respond(decisionOf(request, optionId));
  };
  const button = (o: ApprovalOption) => <OptionButton key={o.id} option={o} options={options} label={label(o)} isCareful={isCareful} disabled={sending} onPick={pick} />;
  return (
    <RequestCard request={request} title={titleOf(request, tr)} describedBy={app && describedIds(app, moreId, tr)} isCareful={isCareful} onPick={pick}>
      <div className="chat-request__body ui-scroll-edges">
        {app ? <AppQuestion app={app} moreId={moreId} /> : <Body request={request} cwd={cwd} />}
        {!app && reason && <div className="chat-request__text">{visibleText(reason)}</div>}
      </div>
      <div className="chat-request__options">
        {others.map(button)}
        <span className="chat-request__main">
          {deny && button(deny)}
          {toMain ? <ActionButton action={{ ...toMain, testId: 'approval-to-main' }} variant="primary" /> : allow && button(allow)}
        </span>
      </div>
    </RequestCard>
  );
}

const OUTCOMES: Record<ApprovalOutcome['kind'], MessageKey> = {
  allowOnce: 'Zezwolono', allowSession: 'Zezwolono', allowAlways: 'Zezwolono', deny: 'Odmówiono', cancel: 'Odmówiono', answer: 'Odpowiedziano',
};
const SETTLED_BY: Record<ApprovalOutcome['by'], MessageKey | null> = { user: null, timeout: '(limit czasu)', closed: '(przerwano)' };

/** What is left of a request in the list. One that still waits is drawn above the composer (`PendingApprovals`). */
export function OutcomeRow({ entry: { request, outcome } }: { entry: Extract<Entry, { kind: 'approval' }> }) {
  const { tr } = useI18n();
  if (!outcome) return null;
  const by = SETTLED_BY[outcome.by];
  const isLate = request.kind === 'question' && outcome.by !== 'user';
  // A question without any choice or field is a yes or no: its no is one.
  const isUnanswered = isLate || request.kind === 'question' && (request.questions?.length ?? 0) > 0 && (outcome.kind === 'deny' || outcome.kind === 'cancel');
  const isNo = outcome.kind === 'deny' || outcome.kind === 'cancel';
  // A question with buttons of its own ended with one of them.
  const own = outcome.kind === 'answer' ? undefined : isNo ? request.app?.denyKey : request.app?.allowKey;
  const what = request.app ? appOutcome(request.app, tr) : visibleText(accessLines(request, tr).join(', ') || request.summary);
  // The user's own word is no question that ran out.
  const none: MessageKey = isLate ? 'Bez odpowiedzi' : 'Pominięto';
  if (outcome.by === 'timeout' && !isUnanswered) {
    // The words of its row in the list.
    const word = wordOf('missed', { what })!;
    const missed = tr(word.key, word.params);
    return <div className="chat-outcome"><span className="chat-outcome__what" title={missed}>{missed}</span></div>;
  }
  return (
    <div className="chat-outcome">
      {outcome.note
        ? <span className="chat-outcome__said">{tr('Odmówiono: {text}', { text: visibleText(outcome.note) })}</span>
        : <span className="chat-outcome__state">{tr(isUnanswered ? none : own as MessageKey | undefined ?? OUTCOMES[outcome.kind] ?? 'Odmówiono')}{by && ` ${tr(by)}`}</span>}
      {outcome.answers && request.questions
        ? <AnsweredQuestions questions={answersTo(request.questions, outcome.answers)} />
        : <span className="chat-outcome__what" title={what}>{what}</span>}
      {isLate && request.questions?.some((q) => q.secret) && <span>{tr('Poproś agenta, żeby zapytał ponownie, jeśli nadal tego potrzebuje.')}</span>}
    </div>
  );
}

/** What is left in the list of a question the agent did not wait for. The answer is the message of the user below it. */
export function QuestionRow({ item }: { item: OpenQuestion }) {
  const { tr } = useI18n();
  if (item.state === 'open') return null;
  const what = visibleText(item.questions.map((q) => q.text).join(' '));
  return (
    <div className="chat-outcome">
      <span className="chat-outcome__state">{tr(item.state === 'answered' ? 'Odpowiedziano' : 'Bez odpowiedzi')}</span>
      {item.state === 'answered' && item.answers
        ? <AnsweredQuestions questions={answersTo(item.questions, item.answers)} />
        : <span className="chat-outcome__what" title={what}>{what}</span>}
    </div>
  );
}
