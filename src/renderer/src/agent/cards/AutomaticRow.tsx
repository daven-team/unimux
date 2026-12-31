/** What unimux, an automation or another agent wrote to the agent: one quiet line that says what it means, the full text folded. */
import { taskReason } from '../../../../shared/conductor';
import { machineTextOf, type MachineText, type MemberAnswer } from '../../../../shared/machineText';
import { useI18n } from '../../i18n';
import { useStore } from '../../store';
import { Button } from '../../ui/Button';
import { AssistantMarkdown } from '../AssistantMarkdown';
import { namedWords, useAnswerName, useMachineLine } from '../machineLine';
import { useThread } from '../threadIndex';
import type { Entry } from '../threadModel';
import { useExpanded } from './entries';
import { useRowThread } from './threadContext';
import { AttachedFiles } from './UserMessageRow';

/** What an agent made for its answer, and where. */
function Made({ files = [], more, branch }: Pick<MemberAnswer, 'files' | 'more' | 'branch'>) {
  const { tr } = useI18n();
  if (files.length === 0 && !branch) return null;
  return (
    <div className="chat-automatic__made">
      {branch && <p>{tr('Gałąź: {branch}', { branch })}</p>}
      {files.length > 0 && <ul aria-label={tr('Pliki')}>
        {files.map(({ path, isDeleted }, i) => <li key={i}>{isDeleted ? `${path} (${tr('usunięty')})` : path}</li>)}
        {!!more && <li>{tr('i jeszcze {n}', { n: more })}</li>}
      </ul>}
    </div>
  );
}

function Answers({ members, nameOf }: { members: readonly MemberAnswer[]; nameOf: (name: string) => string }) {
  const { tr } = useI18n();
  return members.map(({ name, text, isAnswer, ...made }, i) => (
    <section key={i} className="chat-automatic__answer">
      <h3 className="chat-automatic__name">{nameOf(name)}</h3>
      {isAnswer ? <AssistantMarkdown text={text} streaming={false} /> : <p className="chat-automatic__none">{taskReason(text, tr)}</p>}
      <Made {...made} />
    </section>
  ));
}

/** What other agents wrote; the line above names the one that is alone. */
function Talk({ members }: { members: readonly MemberAnswer[] }) {
  const [{ text, isAnswer, ...made }, ...more] = members;
  if (more.length > 0) return <Answers members={members} nameOf={(name) => name} />;
  return isAnswer ? <><AssistantMarkdown text={text} streaming={false} /><Made {...made} /></> : <p className="chat-automatic__none">{text}</p>;
}

/** The words of the tasks and messages a notice tells about, while unimux still has them; else the notice itself. */
function useFullText(text: string, told: MachineText | null): { text: string; isRaw: boolean } {
  const automation = useStore((st) => st.s.automation);
  if (!told) return { text, isRaw: false };
  if (told.kind === 'answers' || told.kind === 'talk') return { text: '', isRaw: false };
  if (told.body) return { text: told.body, isRaw: false };
  const words = told.kind !== 'inbox' ? [] : told.items.flatMap(({ what, id }) => (
    what === 'task' ? automation.tasks.find((t) => t.id === id)?.prompt : automation.messages.find((m) => m.id === id)?.text) ?? []);
  return words.length > 0 ? { text: words.join('\n\n---\n\n'), isRaw: false } : { text, isRaw: true };
}

export function AutomaticRow({ entry: { id, text, attachments } }: { entry: Extract<Entry, { kind: 'user' }> }) {
  const threadId = useRowThread();
  const thread = useThread(threadId);
  const nameOf = useAnswerName(thread?.channelId);
  const lineOf = useMachineLine(thread);
  const [isOpen, toggle] = useExpanded(`automatic:${threadId}/${id}`);
  const told = machineTextOf(text);
  const full = useFullText(text, told);
  const line = lineOf(text);
  return (
    <div className="chat-automatic">
      {/* The list keeps the row in its place by the class (`onClickCapture`). */}
      <Button className="chat-work__toggle" variant="ghost" size="sm" inline iconRight={isOpen ? 'chevron-down' : 'chevron-right'} aria-expanded={isOpen} title={line} testId="chat-automatic-toggle" onClick={toggle}>
        {line}
      </Button>
      {isOpen && (
        <div className="chat-automatic__text">
          {told?.kind === 'answers' ? <Answers members={told.members} nameOf={nameOf} />
            : told?.kind === 'talk' ? <Talk members={told.members.map(namedWords)} />
            : full.isRaw ? <p className="chat-automatic__none">{full.text}</p> : <AssistantMarkdown text={full.text} streaming={false} />}
          <AttachedFiles attachments={attachments} />
        </div>
      )}
    </div>
  );
}
